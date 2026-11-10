import { lexer, type Token, type Tokens } from "marked";
import type { SynthesizedAudio } from "@herta/app-server";
import { isSpeakableCode, segmentSpeechUnits, toSpeakableText } from "@herta/app-server/speech-text";
import type { HertaChatMessage } from "../shared/herta-chat.js";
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
  };
  emit(event: ChatSpeechEvent): void;
}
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
  return exact(value, fields) || exact(value, [...fields, "scope"]) && (value.scope === "chat" || value.scope === "workbench");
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
  if (markdown.length > LIMITS.rawText) throw new Error("text-limit");
  const lang = /\p{Script=Han}/u.test(markdown) ? "zh" : "en";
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
  const text = visit(lexer(markdown)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!text || text.length > LIMITS.text) throw new Error("text-limit");
  return text;
}
function units(text: string): string[] {
  const lang = /\p{Script=Han}/u.test(text) ? "zh" : "en";
  const result = segmentSpeechUnits([...text], true, lang, { allowLatin: true })
    .map(unit => unit.speak).filter(Boolean);
  if (!result.length) throw new Error("text-limit");
  return result;
}
type Active = { view: ChatSpeechJob; abort: AbortController; text: string; settings: ChatSpeechSettings; settingsRevision: number; timer?: ReturnType<typeof setTimeout> };
export function createChatSpeechController(deps: ChatSpeechControllerOptions) {
  let disposed = false, saving = false, readSequence = 0;
  let startSequence = 0, pendingStart: { jobId: string; sequence: number } | null = null;
  let settings: ChatSpeechSettingsRecord = { revision: 0, value: { ...DEFAULT_CHAT_SPEECH_SETTINGS } };
  let settingsError: string | undefined, active: Active | null = null, last: ChatSpeechJob | null = null;
  const used = new Set<string>();
  const readSource = (scope: unknown): ChatSpeechSource => scope === "workbench"
    ? deps.readWorkbenchSource?.() ?? { activeId: null, revision: 0, messages: [] } : deps.readSource();
  const voices = (): readonly ChatSpeechVoice[] => {
    try { return deps.voices().slice(0, 256).filter(voice => cleanString(voice.id, 120) && cleanString(voice.label, 120)).map(voice => ({ id: voice.id, label: voice.label, ...(cleanString(voice.language, 32) ? { language: voice.language } : {}) })); } catch { return []; }
  };
  const availability = (): ChatSpeechAvailability => {
    if (disposed) return { available: false, message: "朗读服务已关闭。" };
    if (settingsError) return { available: false, message: settingsError };
    try { const value = deps.engine.availability(); return { available: value.available === true, ...(cleanString(value.message, 240) ? { message: value.message } : {}) }; }
    catch { return { available: false, message: "朗读服务暂时不可用。" }; }
  };
  const snapshot = (): ChatSpeechSnapshot => ({ settingsRevision: settings.revision, settings: { ...settings.value }, ...(settingsError ? { settingsError } : {}), voices: voices(), availability: availability(), job: (active?.view ?? last) ? { ...(active?.view ?? last)! } : null });
  const emit = (event: ChatSpeechEvent) => { try { deps.emit(event); } catch { /* A closed renderer must not affect chat history. */ } };
  const notify = () => emit({ type: "state", snapshot: snapshot() });
  const stop = (status: "stopped" | "failed", message?: string) => {
    const job = active; if (!job) return;
    active = null; clearTimeout(job.timer); job.abort.abort();
    try { deps.engine.cancel(job.view.jobId); } catch { /* Adapter owns its cleanup. */ }
    last = { ...job.view, status, ...(message ? { message } : {}) }; notify();
  };
  const sourceCurrent = (job: Active): boolean => {
    if (disposed || active !== job || job.abort.signal.aborted || settings.revision !== job.settingsRevision || settingsError) return false;
    if (job.view.kind === "preview") return true;
    try { const source = readSource(job.view.scope), message = source.messages.find(item => item.id === job.view.messageId);
      return source.activeId === job.view.chatId && source.revision === job.view.sourceRevision
        && message?.role === "assistant" && message.status === "complete" && message.text === job.text;
    } catch { return false; }
  };
  async function refreshSettings() {
    const sequence = ++readSequence;
    try {
      const record = await deps.readSettings(), value = parseChatSpeechSettings(record.value);
      if (disposed || sequence !== readSequence) return;
      if (!isRevision(record.revision) || !value) throw new Error("settings");
      if (settings.revision !== record.revision || JSON.stringify(settings.value) !== JSON.stringify(value)) stop("stopped", "语音设置已更改。");
      settings = { revision: record.revision, value }; settingsError = undefined;
      if (record.error) { settingsError = "语音设置无法读取，请检查设置后重新保存。"; stop("failed", settingsError); }
    } catch {
      if (disposed || sequence !== readSequence) return;
      settingsError = "语音设置无法读取，请检查设置后重新保存。"; stop("failed", settingsError);
    }
  }
  async function run(job: Active, parts: readonly string[]) {
    try {
      let bytes = 0;
      for (let seq = 0; seq < parts.length; seq++) {
        if (!sourceCurrent(job)) { if (active === job) stop("stopped", "聊天内容已更改，朗读已停止。"); return; }
        job.view = { ...job.view, status: "synthesizing" }; notify();
        const audio = await deps.engine.synthesize({ utteranceId: job.view.jobId, seq, text: parts[seq]!, lang: /\p{Script=Han}/u.test(parts[seq]!) ? "zh" : "en", voiceId: job.settings.voiceId, rate: job.settings.rate, effect: job.settings.effect }, job.abort.signal);
        if (!sourceCurrent(job)) { if (active === job) stop("stopped", "聊天内容已更改，朗读已停止。"); return; }
        if (!audio || !(audio.samples instanceof Int16Array) || !audio.samples.length || audio.samples.byteLength > LIMITS.pcmUnitBytes
          || !Number.isInteger(audio.sampleRate) || audio.sampleRate < 8000 || audio.sampleRate > 48000
          || !Number.isFinite(audio.durationMs) || audio.durationMs < 0 || Math.abs(audio.durationMs - audio.samples.length / audio.sampleRate * 1000) > 2
          || (bytes += audio.samples.byteLength) > LIMITS.pcmTotalBytes) throw new Error("audio");
        emit({ type: "audio", kind: job.view.kind, chatId: job.view.chatId, messageId: job.view.messageId, sourceRevision: job.view.sourceRevision,
          scope: job.view.scope, textLength: parts[seq]!.length, textTotal: parts.reduce((sum, part) => sum + part.length, 0),
          jobId: job.view.jobId, seq, samples: audio.samples.slice(), sampleRate: audio.sampleRate, volume: job.settings.volume });
        job.view = { ...job.view, completedUnits: seq + 1 }; notify();
      }
      if (active === job) { clearTimeout(job.timer); job.view = { ...job.view, status: "synthesized" }; notify(); }
    } catch { if (active === job) stop("failed", "朗读未能完成，请检查语音设置后重试。"); }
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
      if (!availability().available || !voices().some(voice => voice.id === settings.value.voiceId)) return bad("unavailable", "当前声音不可用，请检查语音设置。");
      if (used.has(input.jobId)) return bad("stale", "这次朗读请求已处理，请重新点击朗读。");
      let text = FIXED_PREVIEW, chatId: string | null = null, messageId: string | null = null, revision: number | null = null;
      if (!preview) {
        if (!cleanString(input.chatId, 160) || !cleanString(input.messageId, 160) || !isRevision(input.revision)) return bad("invalid", "朗读请求无效。");
        let source: ChatSpeechSource;
        try { source = readSource(input.scope); } catch { return bad("stale", "聊天状态已改变，请重新选择回复。"); }
        const message = source.messages.find(item => item.id === input.messageId);
        if (source.activeId !== input.chatId || source.revision !== input.revision || message?.role !== "assistant" || message.status !== "complete") return bad("stale", "这条回复已更改或尚未完成，请重新选择。");
        text = message.text; chatId = input.chatId; messageId = input.messageId; revision = input.revision;
      }
      let parts: string[];
      try { parts = units(chatSpeechText(text)); } catch { return bad("text", "这条回复没有可朗读正文，或超过6000字的朗读上限。"); }
      if (parts.length > LIMITS.units) return bad("text", `这条回复需要超过${LIMITS.units}个朗读片段，请分成较短的回复后再朗读。`);
      stop("stopped"); used.add(input.jobId); if (used.size > 256) used.delete(used.values().next().value!);
      const job: Active = { view: { jobId: input.jobId, kind: preview ? "preview" : "message", ...(!preview ? { scope: input.scope === "workbench" ? "workbench" as const : "chat" as const } : {}), chatId, messageId, sourceRevision: revision, status: "preparing", units: parts.length, completedUnits: 0 }, abort: new AbortController(), text, settings: { ...settings.value }, settingsRevision: settings.revision };
      pendingStart = null; active = job; last = null;
      job.timer = setTimeout(() => { if (active === job) stop("failed", "朗读合成超时，已停止。"); }, LIMITS.jobTimeoutMs); job.timer.unref?.();
      notify(); setImmediate(() => { void run(job, parts); }); return ok();
    },
    /** Trusted host lifecycle veto, including pending starts and settings preview. */
    cancel() { ++startSequence; pendingStart = null; stop("stopped"); },
    sourceChanged() { if (active && !sourceCurrent(active)) stop("stopped", "聊天内容已更改，朗读已停止。"); },
    dispose() { if (disposed) return; disposed = true; ++readSequence; ++startSequence; pendingStart = null; stop("stopped"); },
  };
}
