import { lexer, type Token, type Tokens } from "marked";
import type { SynthesizedAudio } from "@herta/app-server";
import { HARD_MAX_UNIT_CHARS, isSpeakableCode, segmentSpeechUnits, toSpeakableText } from "@herta/app-server/speech-text";
import type { HertaChatMessage } from "../shared/herta-chat.js";
import { nextSpeechCut, startsInFence } from "./chat-speech-plan.js";
import { CHAT_SPEECH_EFFECTS, CHAT_SPEECH_LIMITS as LIMITS, DEFAULT_CHAT_SPEECH_SETTINGS,
  type ChatSpeechAvailability, type ChatSpeechEffect, type ChatSpeechEvent, type ChatSpeechJob,
  type ChatSpeechReply, type ChatSpeechSettings, type ChatSpeechSettingsRecord,
  type ChatSpeechSnapshot, type ChatSpeechVoice } from "../shared/chat-speech.js";

export interface ChatSpeechSynthesisInput {
  readonly utteranceId: string; readonly seq: number; readonly text: string;
  readonly lang: "zh" | "en"; readonly voiceId: string; readonly rate: number;
  readonly effect: ChatSpeechEffect;
}
export interface ChatSpeechSource {
  readonly activeId: string | null;
  readonly revision: number;
  readonly messages: readonly Pick<HertaChatMessage, "id" | "role" | "status" | "text">[];
}
export interface ChatSpeechControllerOptions {
  readSource(): ChatSpeechSource;
  /** Main-owned workbench adapter excludes executor, system and thought records. */
  readWorkbenchSource?(): ChatSpeechSource;
  readSettings(): ChatSpeechSettingsRecord | Promise<ChatSpeechSettingsRecord>;
  writeSettings(expectedRevision: number, value: ChatSpeechSettings): Promise<ChatSpeechSettingsRecord>;
  voices(): readonly ChatSpeechVoice[];
  engine: {
    availability(): ChatSpeechAvailability;
    synthesize(input: ChatSpeechSynthesisInput, signal: AbortSignal): Promise<SynthesizedAudio | null>;
    /** Adapter stops only this manual job's owned synthesis work. */
    cancel(jobId: string): void;
    /** Loads the voice ahead of the first unit; never required for correctness. */
    warm?(voiceId?: string): void;
    /** Release the resident model when reading is disabled or muted. */
    suspend?(): void;
  };
  emit(event: ChatSpeechEvent): void;
}
/** R194: a unit failure whose message is meant for the user as is (an external service's refusal,
 *  say). Any other failure shows the generic message. */
export class ChatSpeechUnitError extends Error { override name = "ChatSpeechUnitError"; }
const FIXED_PREVIEW = "你好，这是朗读预览。The Herta 已准备好。";
const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const cleanString = (value: unknown, limit: number, empty = false): value is string => typeof value === "string" && value.length <= limit && (empty || value.length > 0) && !/[\x00-\x1f\x7f-\x9f]/.test(value);
function object(value: unknown): Record<string, unknown> | null {
  try {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value); if (proto !== Object.prototype && proto !== null) return null;
  const fields = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(value);
  if (keys.length > 8 || keys.some(key => typeof key !== "string" || !("value" in fields[key]!))) return null;
  return Object.fromEntries(keys.map(key => [key, fields[key as string]!.value]));
  } catch { return null; }
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
const FIELDS = ["enabled", "voiceId", "rate", "volume"] as const;
function validSpeakShape(value: Record<string, unknown>): boolean {
  const fields = ["type", "chatId", "messageId", "revision", "jobId"];
  const scope = Object.hasOwn(value, "scope"), live = Object.hasOwn(value, "live");
  // `live` follows a reply that is still arriving; only the chat has such a source.
  return exact(value, [...fields, ...(scope ? ["scope"] : []), ...(live ? ["live"] : [])])
    && (!scope || value.scope === "chat" || value.scope === "workbench")
    && (!live || value.live === true && value.scope !== "workbench");
}
/** A pre-R155 value has no `effect` and reads as the dry voice; any other shape is rejected. */
export function parseChatSpeechSettings(raw: unknown): ChatSpeechSettings | null {
  const value = object(raw);
  if (!value || !(exact(value, FIELDS) || exact(value, [...FIELDS, "effect"])) || typeof value.enabled !== "boolean"
    || !cleanString(value.voiceId, 120, true) || typeof value.rate !== "number" || !Number.isFinite(value.rate) || value.rate < 0.6 || value.rate > 1.5
    || typeof value.volume !== "number" || !Number.isFinite(value.volume) || value.volume < 0 || value.volume > 1) return null;
  const effect = Object.hasOwn(value, "effect") ? CHAT_SPEECH_EFFECTS.find(item => item.id === value.effect)?.id : "none";
  if (!effect) return null;
  return { enabled: value.enabled, voiceId: value.voiceId, rate: value.rate, volume: value.volume, effect };
}
/** Only visible prose: code blocks, raw HTML, images and link destinations are omitted. */
export function chatSpeechText(markdown: string): string {
  const text = speechProse(markdown, speechLang(markdown));
  if (!text || text.length > LIMITS.text) throw new Error("text-limit");
  return text;
}
const speechLang = (text: string): "zh" | "en" => /\p{Script=Han}/u.test(text) ? "zh" : "en";
/** The prose of one piece or a whole reply; empty when nothing in it is spoken. */
function speechProse(markdown: string, lang: "zh" | "en"): string {
  if (markdown.length > LIMITS.rawText) throw new Error("text-limit");
  const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&nbsp;": " " };
  const decode = (value: string) => value.replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, entity => entities[entity] ?? entity)
    .replace(/&#(x[0-9a-f]{1,6}|[0-9]{1,7});/gi, (raw, code: string) => { const n = code[0]?.toLowerCase() === "x" ? Number.parseInt(code.slice(1), 16) : Number(code); return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : raw; });
  const visit = (tokens: readonly Token[]): string => tokens.map(token => {
    if (["code", "html", "image", "def"].includes(token.type)) return " ";
    // Keep the marked token boundary: after flattening, an expression would
    // be indistinguishable from prose and its operators could be spoken.
    if (token.type === "codespan") return isSpeakableCode(token.text)
      ? ` ${toSpeakableText(`\`${token.text.trim()}\``, lang)} ` : " ";
    if (token.type === "list") return (token as Tokens.List).items.map(item => visit(item.tokens)).join("\n") + "\n";
    if (token.type === "table") { const table = token as Tokens.Table; return [table.header, ...table.rows].map(row => row.map(cell => visit(cell.tokens)).join("，")).join("\n") + "\n"; }
    if ("tokens" in token && Array.isArray(token.tokens)) return visit(token.tokens) + (["paragraph", "heading", "blockquote"].includes(token.type) ? "\n" : "");
    if (token.type === "br" || token.type === "space" || token.type === "hr") return "\n";
    // A Markdown soft wrap stays inside its paragraph. Passing it through as a
    // newline would force the speech segmenter to synthesize two short clips,
    // even when the provider merely wrapped a word in the middle. Explicit
    // `br` tokens and block boundaries above retain their deliberate pauses.
    return "text" in token && typeof token.text === "string" ? decode(token.text)
      .replace(/(\p{Script=Han})[ \t]*\r?\n[ \t]*(?=\p{Script=Han})/gu, "$1")
      .replace(/\r?\n/g, " ") : "";
  }).join("");
  return visit(lexer(markdown)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
/** One spoken unit and the span of the reply's own text it stands for. */
export interface ChatSpeechPart { readonly text: string; readonly start: number; readonly end: number }
/** The units of one piece `[offset, offset + piece.length)`; its span is shared out by spoken length. */
function pieceParts(piece: string, offset: number, lang: "zh" | "en"): ChatSpeechPart[] {
  const prose = speechProse(piece, lang);
  const chars = [...prose];
  const spoken: string[] = [];
  let previousEnd = -1, previousRaw = "";
  // R177: the user preferred complete context over the old 48-character soft
  // cuts. Join only material already available in this piece, within the
  // existing hard cap. Block/list/hard-break newlines remain pause boundaries;
  // an eager live piece has already been cut and never waits for more text.
  for (const unit of prose ? segmentSpeechUnits(chars, true, lang, { allowLatin: true }) : []) {
    const raw = chars.slice(unit.start, unit.end).join("");
    if (!unit.speak) { previousEnd = -1; previousRaw = ""; continue; }
    const gap = previousEnd < 0 ? "" : chars.slice(previousEnd, unit.start).join("");
    const separator = /\s$/u.test(previousRaw) || /^\s/u.test(raw) || /\s/u.test(gap) ? " " : "";
    const prior = spoken.at(-1);
    const canJoin = previousEnd >= 0 && prior !== undefined && !/[\r\n]/u.test(previousRaw + gap)
      && [...prior + separator + unit.speak].length <= HARD_MAX_UNIT_CHARS;
    if (canJoin) spoken[spoken.length - 1] = prior + separator + unit.speak;
    else spoken.push(unit.speak);
    previousEnd = unit.end; previousRaw = raw;
  }
  const total = spoken.reduce((sum, text) => sum + text.length, 0);
  const from = offset + piece.length - piece.trimStart().length, span = piece.trim().length;
  let done = 0;
  return spoken.map(text => {
    const start = from + Math.round(span * done / total);
    done += text.length;
    return { text, start, end: from + Math.round(span * done / total) };
  });
}
/** Every unit of a finished reply, block by block (see chat-speech-plan.ts). */
export function chatSpeechParts(markdown: string): ChatSpeechPart[] {
  if (markdown.length > LIMITS.rawText) throw new Error("text-limit");
  const lang = speechLang(markdown), parts: ChatSpeechPart[] = [];
  for (let from = 0, cut: number | null; (cut = nextSpeechCut(markdown, from, true, false)) !== null; from = cut)
    parts.push(...pieceParts(markdown.slice(from, cut), from, lang));
  if (!parts.length || parts.reduce((sum, part) => sum + part.text.length, 0) > LIMITS.text) throw new Error("text-limit");
  return parts;
}
type Active = { view: ChatSpeechJob; abort: AbortController; settings: ChatSpeechSettings; settingsRevision: number; timer?: ReturnType<typeof setTimeout>;
  /** The exact text being read. While `streaming`, only the part already cut into units. */
  text: string;
  /** The reply is still arriving (R172); cleared, with `text` and `pinned` set, once it is complete. */
  streaming: boolean;
  /** The source revision the finished text belongs to; a later change ends the job. */
  pinned: number | null;
  /** Synthesis time used so far, counted against the job budget. */
  spent: number };
/** Audio kept ahead of playback before a sentence is cut early from an unfinished paragraph. */
const EAGER_BELOW_MS = 4000;
const LIVE_POLL_MS = 120;
export function createChatSpeechController(deps: ChatSpeechControllerOptions) {
  let disposed = false, saving = false, readSequence = 0;
  let startSequence = 0, pendingStart: { jobId: string; sequence: number } | null = null;
  let settings: ChatSpeechSettingsRecord = { revision: 0, value: { ...DEFAULT_CHAT_SPEECH_SETTINGS } };
  let settingsError: string | undefined, active: Active | null = null, last: ChatSpeechJob | null = null;
  const used = new Set<string>();
  const readSource = (scope: unknown): ChatSpeechSource => scope === "workbench"
    ? deps.readWorkbenchSource?.() ?? { activeId: null, revision: 0, messages: [] } : deps.readSource();
  const voices = (): readonly ChatSpeechVoice[] => {
    try { return deps.voices().slice(0, 256).filter(voice => cleanString(voice.id, 120) && cleanString(voice.label, 120)).map(voice => ({ id: voice.id, label: voice.label, ...(cleanString(voice.language, 32) ? { language: voice.language } : {}), ...(voice.available === false ? { available: false } : {}), ...(typeof voice.installed === "boolean" ? { installed: voice.installed } : {}), ...(voice.remote === true ? { remote: true } : {}) })); } catch { return []; }
  };
  /** The saved voice when it can read, otherwise the first healthy voice. Only the reading
   *  changes: a saved voice that recovers (or whose model arrives) reads again. R194: a remote
   *  voice reads only when it is the saved choice; when it cannot, nothing reads in its place. */
  const readingVoice = (list = voices()): string | null => {
    const usable = list.filter(voice => voice.available !== false);
    if (usable.some(voice => voice.id === settings.value.voiceId)) return settings.value.voiceId;
    if (list.some(voice => voice.id === settings.value.voiceId && voice.remote)) return null;
    return usable.find(voice => !voice.remote)?.id ?? null;
  };
  const availability = (list?: readonly ChatSpeechVoice[]): ChatSpeechAvailability => {
    if (disposed) return { available: false, message: "朗读服务已关闭。" };
    if (settingsError) return { available: false, message: settingsError };
    try {
      const value = deps.engine.availability();
      // R194: a service that could read is no help while the saved choice has no voice to read
      // with (a service not picked, or a picked one that cannot read): automatic reading stays off.
      if (value.available === true && readingVoice(list) === null) return { available: false, message: "当前选择的音色暂不能朗读，请在语音设置中检查或改选音色。" };
      return { available: value.available === true, ...(cleanString(value.message, 240) ? { message: value.message } : {}) };
    }
    catch { return { available: false, message: "朗读服务暂时不可用。" }; }
  };
  const snapshot = (): ChatSpeechSnapshot => {
    const list = voices(), reading = readingVoice(list);
    return { settingsRevision: settings.revision, settings: { ...settings.value }, ...(settingsError ? { settingsError } : {}), voices: list,
      ...(reading !== null && reading !== settings.value.voiceId ? { fallbackVoiceId: reading } : {}),
      availability: availability(list), job: (active?.view ?? last) ? { ...(active?.view ?? last)! } : null };
  };
  const emit = (event: ChatSpeechEvent) => { try { deps.emit(event); } catch { /* A closed renderer must not affect chat history. */ } };
  const notify = () => emit({ type: "state", snapshot: snapshot() });
  const stop = (status: "stopped" | "failed", message?: string) => {
    const job = active; if (!job) return;
    active = null; clearTimeout(job.timer); job.abort.abort();
    try { deps.engine.cancel(job.view.jobId); } catch { /* Adapter owns its cleanup. */ }
    last = { ...job.view, status, ...(message ? { message } : {}) }; notify();
  };
  const suspend = () => { try { deps.engine.suspend?.(); } catch { /* Unloading is best effort; playback has already stopped. */ } };
  const sourceCurrent = (job: Active): boolean => {
    if (disposed || active !== job || job.abort.signal.aborted || settings.revision !== job.settingsRevision || settingsError) return false;
    if (job.view.kind === "preview") return true;
    try { const source = readSource(job.view.scope), message = source.messages.find(item => item.id === job.view.messageId);
      if (source.activeId !== job.view.chatId || message?.role !== "assistant") return false;
      if (!job.streaming) return source.revision === job.pinned && message.status === "complete" && message.text === job.text;
      // A reply that is still arriving only grows; what was already cut must still be its start.
      if (!message.text.startsWith(job.text)) return false;
      if (message.status === "complete") { job.streaming = false; job.text = message.text; job.pinned = source.revision; return true; }
      return message.status === "streaming";
    } catch { return false; }
  };
  /** The reply as it stands, or null when the job no longer belongs to it. */
  const liveText = (job: Active): string | null => {
    if (!sourceCurrent(job)) return null;
    if (!job.streaming) return job.text;
    try { return readSource(job.view.scope).messages.find(item => item.id === job.view.messageId)?.text ?? null; } catch { return null; }
  };
  async function refreshSettings() {
    const sequence = ++readSequence;
    const wasAudible = settings.value.enabled && settings.value.volume > 0 && !settingsError;
    try {
      const record = await deps.readSettings(), value = parseChatSpeechSettings(record.value);
      if (disposed || sequence !== readSequence) return;
      if (!isRevision(record.revision) || !value) throw new Error("settings");
      if (settings.revision !== record.revision || JSON.stringify(settings.value) !== JSON.stringify(value)) stop("stopped", "语音设置已更改。");
      settings = { revision: record.revision, value }; settingsError = undefined;
      if (record.error) { settingsError = "语音设置无法读取，请检查设置后重新保存。"; stop("failed", settingsError); }
      if (wasAudible && (!value.enabled || value.volume === 0 || settingsError)) suspend();
    } catch {
      if (disposed || sequence !== readSequence) return;
      settingsError = "语音设置无法读取，请检查设置后重新保存。"; stop("failed", settingsError);
      if (wasAudible) suspend();
    }
  }
  /** `planned` holds every unit of a finished reply; null follows a reply that is still arriving. */
  async function run(job: Active, planned: readonly ChatSpeechPart[] | null) {
    const changed = () => { if (active === job) stop("stopped", "聊天内容已更改，朗读已停止。"); };
    try {
      let seq = 0, bytes = 0, playMs = 0, firstAt = 0;
      const settle = (offset: number): boolean => {
        if (job.view.kind !== "message" || offset <= (job.view.textSettled ?? 0)) return false;
        job.view = { ...job.view, textSettled: offset }; return true;
      };
      const speak = async (part: ChatSpeechPart): Promise<boolean> => {
        if (!sourceCurrent(job)) { changed(); return false; }
        settle(part.start); job.view = { ...job.view, status: "synthesizing" }; notify();
        // Only synthesis counts against the budget: waiting for the model's next sentence does not.
        const began = Date.now();
        job.timer = setTimeout(() => { if (active === job) stop("failed", "朗读合成超时，已停止。"); }, Math.max(1, LIMITS.jobTimeoutMs - job.spent)); job.timer.unref?.();
        const audio = await deps.engine.synthesize({ utteranceId: job.view.jobId, seq, text: part.text, lang: speechLang(part.text), voiceId: job.settings.voiceId, rate: job.settings.rate, effect: job.settings.effect }, job.abort.signal);
        clearTimeout(job.timer); job.spent += Date.now() - began;
        if (!sourceCurrent(job)) { changed(); return false; }
        if (!audio || !(audio.samples instanceof Int16Array) || !audio.samples.length || audio.samples.byteLength > LIMITS.pcmUnitBytes
          || !Number.isInteger(audio.sampleRate) || audio.sampleRate < 8000 || audio.sampleRate > 48000
          || !Number.isFinite(audio.durationMs) || audio.durationMs < 0 || Math.abs(audio.durationMs - audio.samples.length / audio.sampleRate * 1000) > 2
          || (bytes += audio.samples.byteLength) > LIMITS.pcmTotalBytes) throw new Error("audio");
        emit({ type: "audio", kind: job.view.kind, chatId: job.view.chatId, messageId: job.view.messageId, sourceRevision: job.view.sourceRevision,
          scope: job.view.scope, ...(job.view.kind === "message" ? { textStart: part.start, textEnd: part.end } : {}),
          jobId: job.view.jobId, seq, samples: audio.samples.slice(), sampleRate: audio.sampleRate, volume: job.settings.volume });
        if (!firstAt) firstAt = Date.now();
        playMs += audio.durationMs; seq++;
        job.view = { ...job.view, units: Math.max(job.view.units, seq), completedUnits: seq }; notify();
        return true;
      };
      if (planned) { for (const part of planned) if (!await speak(part)) return; }
      else {
        let cut = 0, spoken = 0, full = false;
        while (!full) {
          const text = liveText(job);
          if (text === null) { changed(); return; }
          if (text.length > LIMITS.rawText) break;
          const next = nextSpeechCut(text, cut, !job.streaming, seq === 0 || playMs - (Date.now() - firstAt) < EAGER_BELOW_MS);
          if (next === null) {
            if (!job.streaming) break;
            // A code block being written is shown as it comes; it has no voice to wait for.
            if (startsInFence(text, cut) && settle(text.length)) notify();
            await new Promise<void>(resolve => { setTimeout(resolve, LIVE_POLL_MS).unref?.(); });
            continue;
          }
          const parts = pieceParts(text.slice(cut, next), cut, speechLang(text));
          if (job.streaming) job.text = text.slice(0, next);
          cut = next;
          if (!parts.length && settle(cut)) notify();
          for (const part of parts) {
            // Past the limits the rest is shown, not spoken; what was read stays a clean ending.
            if (seq >= LIMITS.units || (spoken += part.text.length) > LIMITS.text) { full = true; break; }
            if (!await speak(part)) return;
          }
        }
        // Nothing in the reply is spoken (only code, say): end quietly, it is not a failure.
        if (!seq) { if (active === job) stop("stopped"); return; }
      }
      if (active === job) { clearTimeout(job.timer); settle(job.text.length); job.view = { ...job.view, status: "synthesized", units: seq, completedUnits: seq }; notify(); }
    } catch (error) {
      if (active !== job) return;
      stop("failed", error instanceof ChatSpeechUnitError && cleanString(error.message, 240) ? error.message : "朗读未能完成，请检查语音设置后重试。");
    }
  }
  const bad = (code: Extract<ChatSpeechReply, {ok:false}>["code"], message: string): ChatSpeechReply => ({ ok: false, code, message, snapshot: snapshot() });
  const ok = (): ChatSpeechReply => ({ ok: true, snapshot: snapshot() });
  return {
    async request(raw: unknown): Promise<ChatSpeechReply> {
      const input = object(raw); if (!input || typeof input.type !== "string") return bad("invalid", "朗读请求无效。");
      if (disposed) return bad("disposed", "朗读服务已关闭。");
      if (input.type === "stop") {
        if (!exact(input, ["type", "jobId"]) || !cleanString(input.jobId, 100)) return bad("invalid", "朗读请求无效。");
        if (pendingStart?.jobId === input.jobId) { ++startSequence; pendingStart = null; }
        if (active?.view.jobId === input.jobId) stop("stopped"); return ok();
      }
      const startingRequest = input.type === "speak" || input.type === "preview";
      if (startingRequest && (!(input.type === "preview" ? exact(input, ["type", "jobId"]) : validSpeakShape(input)) || !cleanString(input.jobId, 100))) return bad("invalid", "朗读请求无效。");
      const startTicket = startingRequest ? ++startSequence : 0;
      if (startingRequest) pendingStart = { jobId: input.jobId as string, sequence: startTicket };
      await refreshSettings(); if (disposed) return bad("disposed", "朗读服务已关闭。");
      if (startingRequest && (pendingStart?.sequence !== startTicket || startSequence !== startTicket)) return bad("stale", "这次朗读已停止或被新的请求替代。");
      if (input.type === "state") return exact(input, ["type"]) ? ok() : bad("invalid", "朗读请求无效。");
      if (input.type === "settings") {
        const value = parseChatSpeechSettings(input.value);
        if (!exact(input, ["type", "expectedRevision", "value"]) || !isRevision(input.expectedRevision) || !value
          || (value.voiceId !== "" && !voices().some(voice => voice.id === value.voiceId)) || (value.enabled && !value.voiceId)) return bad("invalid", "请选择有效的声音、语速和音量。");
        if (saving || input.expectedRevision !== settings.revision) return bad("conflict", "语音设置已更改，请重新读取后再保存。");
        saving = true; ++startSequence; pendingStart = null; stop("stopped", "语音设置正在更改。");
        try {
          const record = await deps.writeSettings(input.expectedRevision, value), saved = parseChatSpeechSettings(record.value);
          if (!saved || !isRevision(record.revision) || record.error) throw new Error("settings");
          ++readSequence; settings = { revision: record.revision, value: saved }; settingsError = undefined;
          if (!saved.enabled || saved.volume === 0) suspend();
          notify(); return ok(); // A committed save is not changed to failure by a late close.
        } catch { return bad("storage", "语音设置未能确认保存，请重新读取设置。"); }
        finally { saving = false; }
      }
      const preview = input.type === "preview";
      if (!preview && input.type !== "speak") return bad("invalid", "朗读请求无效。");
      if (!(preview ? exact(input, ["type", "jobId"]) : validSpeakShape(input)) || !cleanString(input.jobId, 100)) return bad("invalid", "朗读请求无效。");
      if (settingsError) return bad("storage", settingsError);
      if (saving) return bad("conflict", "语音设置正在保存，请稍后重试。");
      if (!settings.value.enabled) return bad("disabled", "请先在语音设置中开启朗读。");
      if (settings.value.volume === 0) return bad("disabled", "当前朗读音量为零，请在语音设置中调高音量。");
      const voiceId = readingVoice();
      if (!availability().available || voiceId === null) return bad("unavailable", "当前声音不可用，请检查语音设置。");
      if (used.has(input.jobId)) return bad("stale", "这次朗读请求已处理，请重新点击朗读。");
      let text = FIXED_PREVIEW, chatId: string | null = null, messageId: string | null = null, revision: number | null = null;
      let streaming = false, pinned: number | null = null;
      if (!preview) {
        if (!cleanString(input.chatId, 160) || !cleanString(input.messageId, 160) || !isRevision(input.revision)) return bad("invalid", "朗读请求无效。");
        let source: ChatSpeechSource;
        try { source = readSource(input.scope); } catch { return bad("stale", "聊天状态已改变，请重新选择回复。"); }
        const message = source.messages.find(item => item.id === input.messageId);
        // A live request names a reply that is arriving right now, so the renderer's revision is
        // already behind; the reply is identified by chat and message, and its text by main alone.
        const live = input.live === true;
        if (source.activeId !== input.chatId || message?.role !== "assistant" || (live ? message.status !== "complete" && message.status !== "streaming"
          : source.revision !== input.revision || message.status !== "complete")) return bad("stale", "这条回复已更改或尚未完成，请重新选择。");
        streaming = message.status === "streaming"; pinned = source.revision;
        text = streaming ? "" : message.text; chatId = input.chatId; messageId = input.messageId; revision = input.revision;
      }
      let parts: ChatSpeechPart[] | null = null;
      if (!streaming) {
        try { parts = chatSpeechParts(text); } catch { return bad("text", "这条回复没有可朗读正文，或超过6000字的朗读上限。"); }
        if (parts.length > LIMITS.units) return bad("text", `这条回复需要超过${LIMITS.units}个朗读片段，请分成较短的回复后再朗读。`);
      }
      stop("stopped"); used.add(input.jobId); if (used.size > 256) used.delete(used.values().next().value!);
      const job: Active = { view: { jobId: input.jobId, kind: preview ? "preview" : "message", ...(!preview ? { scope: input.scope === "workbench" ? "workbench" as const : "chat" as const } : {}), chatId, messageId, sourceRevision: revision, status: "preparing", units: parts?.length ?? 0, completedUnits: 0 },
        abort: new AbortController(), text, streaming, pinned, spent: 0, settings: { ...settings.value, voiceId }, settingsRevision: settings.revision };
      pendingStart = null; active = job; last = null;
      try { deps.engine.warm?.(voiceId); } catch { /* Warming is only a head start. */ }
      notify(); setImmediate(() => { void run(job, parts); }); return ok();
    },
    /** A reply is on its way (a send in either area): load the voice meanwhile, if reading is on. */
    async warm() {
      if (disposed) return;
      await refreshSettings();
      const voiceId = readingVoice();
      if (disposed || settingsError || !settings.value.enabled || settings.value.volume <= 0 || !availability().available || voiceId === null) return;
      try { deps.engine.warm?.(voiceId); } catch { /* Warming is only a head start. */ }
    },
    /** Trusted host lifecycle veto, including pending starts and settings preview. */
    cancel() { ++startSequence; pendingStart = null; stop("stopped"); },
    /** Host model management invalidates old synthesis and publishes a fresh voice list. It
     *  never restarts the interrupted reply or rewrites the saved voice preference. */
    modelsChanged() { if (disposed) return; ++startSequence; pendingStart = null; stop("stopped"); notify(); },
    sourceChanged() { if (active && !sourceCurrent(active)) stop("stopped", "聊天内容已更改，朗读已停止。"); },
    dispose() { if (disposed) return; disposed = true; ++readSequence; ++startSequence; pendingStart = null; stop("stopped"); },
  };
}
