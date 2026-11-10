import type { HertaBridge } from "../ipc/bridge-types.js";
import { CHAT_SPEECH_LIMITS, type ChatSpeechEvent, type ChatSpeechJob, type ChatSpeechReply,
  type ChatSpeechSettings, type ChatSpeechSnapshot } from "../../shared/chat-speech.js";
import { createChatSpeechPlayer, type ChatSpeechPlayer } from "./chat-speech-player.js";

export type ChatSpeechPhase = "idle" | "preparing" | "playing" | "completed" | "stopped" | "failed";
export type ChatSpeechOwner = Pick<ChatSpeechJob, "kind" | "chatId" | "messageId" | "sourceRevision" | "scope">;
export interface ChatSpeechView {
  readonly snapshot: ChatSpeechSnapshot | null;
  readonly owner: ChatSpeechOwner | null;
  readonly phase: ChatSpeechPhase;
  readonly message: string;
  /** Estimated prose progress, measured against actual scheduled audio playback. */
  readonly progress?: number;
}
interface Active extends ChatSpeechOwner { jobId: string; seq: number; bytes: number; terminal: boolean; rank: number; units: number; textReceived: number; textTotal: number; parts: Map<number, { start: number; length: number }> }
const ranks = { preparing: 0, synthesizing: 1, synthesized: 2, stopped: 3, failed: 3 };
const matches = (a: ChatSpeechOwner, b: ChatSpeechOwner) => a.kind === b.kind && a.chatId === b.chatId
  && a.messageId === b.messageId && a.sourceRevision === b.sourceRevision && (a.scope ?? "chat") === (b.scope ?? "chat");

/** One manual audio lane per bridge, shared by chat and the settings preview. */
export function createChatSpeechClient(bridge: Pick<HertaBridge, "chatSpeech" | "onChatSpeech">,
  makePlayer: typeof createChatSpeechPlayer = createChatSpeechPlayer,
  makeId: () => string = () => crypto.randomUUID()) {
  let view: ChatSpeechView = { snapshot: null, owner: null, phase: "idle", message: "" };
  let active: Active | null = null, readers = 0, connected = 0, unsubscribe: (() => void) | undefined;
  let startupRefresh: ReturnType<typeof setTimeout> | undefined;
  // `owns` is whether the chat may hold the lane. Reading keeps going while the window is hidden or
  // the chat sits behind the workbench (user's call, R156); a chat/source change or settings ends it.
  let chatOwner: { chatId: string | null; revision: number; owns: boolean } = { chatId: null, revision: -1, owns: false };
  let workbenchOwner: typeof chatOwner = { chatId: null, revision: -1, owns: false };
  let previewActive = false;
  const listeners = new Set<() => void>();
  const update = (change: Partial<ChatSpeechView>) => { view = { ...view, ...change }; for (const listener of listeners) listener(); };
  const hostStop = (jobId: string) => { void bridge.chatSpeech?.({ type: "stop", jobId }).catch(() => {}); };
  const isOwned = (job: ChatSpeechOwner) => {
    if (job.kind === "preview") return previewActive;
    const owner = job.scope === "workbench" ? workbenchOwner : chatOwner;
    return !previewActive && owner.owns && job.chatId === owner.chatId && job.sourceRevision === owner.revision;
  };
  const fail = (job: Active, message: string) => {
    if (active !== job || job.terminal) return;
    job.terminal = true; player.stop(job.jobId); hostStop(job.jobId);
    update({ phase: "failed", message });
  };
  const player: ChatSpeechPlayer = makePlayer((jobId, phase) => {
    const job = active; if (!job || job.jobId !== jobId || job.terminal || !isOwned(job)) return;
    if (phase === "failed") fail(job, "语音无法播放，请检查音频输出后重试。");
    else { if (phase === "completed") job.terminal = true; update({ phase, ...(phase === "completed" ? { progress: 1 } : {}), message: phase === "completed" ? "朗读完成" : "正在朗读" }); }
  }, undefined, (jobId, seq, fraction) => {
    const job = active;
    if (!job || job.jobId !== jobId || job.terminal || !isOwned(job) || !Number.isFinite(fraction)) return;
    const part = job.parts.get(seq);
    if (!part || !job.textTotal) return;
    const value = (part.start + part.length * Math.min(1, Math.max(0, fraction))) / job.textTotal;
    update({ progress: Math.max(view.progress ?? 0, Math.min(1, value)) });
  });
  const stop = (kind?: "message" | "preview") => {
    const job = active; if (!job || kind && job.kind !== kind) return;
    job.terminal = true; active = null; player.stop(job.jobId); hostStop(job.jobId);
    update({ owner: null, phase: "stopped", message: "", progress: 1 });
  };
  const acceptSnapshot = (snapshot: ChatSpeechSnapshot) => {
    if (view.snapshot && snapshot.settingsRevision < view.snapshot.settingsRevision) return;
    const changed = !!view.snapshot && snapshot.settingsRevision !== view.snapshot.settingsRevision;
    update({ snapshot });
    const job = active;
    if (!job || job.terminal) return;
    if (changed || !snapshot.settings.enabled || !snapshot.availability.available || snapshot.settingsError) {
      stop(); return;
    }
    const incoming = snapshot.job;
    if (!incoming || incoming.jobId !== job.jobId || !matches(job, incoming) || !isOwned(job)) return;
    if (ranks[incoming.status] < job.rank || incoming.completedUnits < job.units) return;
    job.rank = ranks[incoming.status]; job.units = incoming.completedUnits;
    if (incoming.status === "failed") fail(job, incoming.message ?? "朗读未完成，请重试。");
    else if (incoming.status === "stopped") stop(job.kind);
    else if (incoming.status === "synthesized") {
      if (!incoming.units || incoming.units !== job.seq + 1 || incoming.completedUnits !== incoming.units)
        fail(job, "语音片段不完整，已停止朗读。");
      else player.finish(job.jobId);
    }
  };
  const onEvent = (event: ChatSpeechEvent) => {
    if (event.type === "state") { acceptSnapshot(event.snapshot); return; }
    const job = active;
    if (!job || job.terminal || event.jobId !== job.jobId || !matches(job, event) || !isOwned(job)) return;
    if (!Number.isSafeInteger(event.seq) || event.seq < 0 || event.seq >= CHAT_SPEECH_LIMITS.units) { fail(job, "语音片段无效，已停止朗读。"); return; }
    if (event.seq <= job.seq) return;
    if (event.seq !== job.seq + 1 || !(event.samples instanceof Int16Array)
      || job.bytes + event.samples.byteLength > CHAT_SPEECH_LIMITS.pcmTotalBytes) { fail(job, "语音片段顺序或大小异常，已停止朗读。"); return; }
    job.seq = event.seq; job.bytes += event.samples.byteLength;
    if (event.textLength !== undefined || event.textTotal !== undefined) {
      if (!Number.isSafeInteger(event.textLength) || !Number.isSafeInteger(event.textTotal)
        || event.textLength! <= 0 || event.textTotal! > CHAT_SPEECH_LIMITS.rawText || event.textTotal! < event.textLength!
        || (job.textTotal && job.textTotal !== event.textTotal) || job.textReceived + event.textLength! > event.textTotal!) {
        fail(job, "语音片段进度异常，已停止朗读。"); return;
      }
      job.textTotal = event.textTotal!;
      job.parts.set(event.seq, { start: job.textReceived, length: event.textLength! });
      job.textReceived += event.textLength!;
    }
    if (!player.enqueue(job.jobId, event.samples, event.sampleRate, event.volume, event.seq) && !job.terminal)
      fail(job, "语音无法播放，请重试。");
  };
  const request = async (input: Parameters<NonNullable<HertaBridge["chatSpeech"]>>[0]): Promise<ChatSpeechReply> => {
    if (!bridge.chatSpeech) throw Error("unavailable");
    return bridge.chatSpeech(input);
  };
  const start = async (owner: ChatSpeechOwner) => {
    stop();
    const snapshot = view.snapshot;
    if (!isOwned(owner)) return;
    if (!snapshot?.settings.enabled || !snapshot.availability.available || snapshot.settingsError) {
      update({ owner, phase: "failed", message: snapshot?.settingsError ?? snapshot?.availability.message ?? "请先在设置的语音页启用手动朗读。" }); return;
    }
    const job: Active = { ...owner, jobId: makeId(), seq: -1, bytes: 0, terminal: false, rank: 0, units: 0, textReceived: 0, textTotal: 0, parts: new Map() };
    active = job; update({ owner, phase: "preparing", message: "正在准备语音", progress: 0 });
    // Register identity before any await/IPC, including audio that races the ack.
    const ready = await player.prepare(job.jobId);
    if (active !== job || job.terminal || !isOwned(job)) return;
    if (!ready) { fail(job, "语音无法播放，请重试。"); return; }
    try {
      const reply = await request(owner.kind === "preview" ? { type: "preview", jobId: job.jobId }
        : { type: "speak", chatId: owner.chatId!, messageId: owner.messageId!, revision: owner.sourceRevision!, jobId: job.jobId, ...(owner.scope === "workbench" ? { scope: owner.scope } : {}) });
      if (active !== job || job.terminal || !isOwned(job)) return;
      if (!reply.ok) { fail(job, reply.message); acceptSnapshot(reply.snapshot); }
      else acceptSnapshot(reply.snapshot);
    } catch { fail(job, "朗读请求未完成，请重试。"); }
  };
  return {
    supported: !!bridge.chatSpeech && !!bridge.onChatSpeech,
    getSnapshot: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    connect() {
      if (!bridge.chatSpeech || !bridge.onChatSpeech) return () => {};
      if (++readers === 1) {
        const generation = ++connected;
        unsubscribe = bridge.onChatSpeech?.(onEvent);
        const refreshStartup = async (attempt = 0) => {
          try {
            const reply = await request({ type: "state" });
            if (generation !== connected) return;
            acceptSnapshot(reply.snapshot); if (!reply.ok) update({ message: reply.message });
            // The local engine probes in the background. Briefly poll only its startup
            // state, never providers or an unbounded model-download loop.
            if (attempt < 3 && reply.snapshot.settings.enabled && !reply.snapshot.settingsError && !reply.snapshot.availability.available)
              startupRefresh = setTimeout(() => { startupRefresh = undefined; void refreshStartup(attempt + 1); }, 2000);
          } catch { if (generation === connected) update({ message: "语音状态暂不可用。" }); }
        };
        void refreshStartup();
      }
      let released = false;
      return () => { if (released) return; released = true; if (--readers === 0) { connected++; clearTimeout(startupRefresh); startupRefresh = undefined; stop(); unsubscribe?.(); unsubscribe = undefined; player.dispose(); } };
    },
    setChatOwner(next: typeof chatOwner) { chatOwner = next; if (active?.kind === "message" && !isOwned(active)) stop("message"); },
    setWorkbenchOwner(next: typeof workbenchOwner) { workbenchOwner = next; if (active?.kind === "message" && !isOwned(active)) stop("message"); },
    setPreviewActive(value: boolean) { previewActive = value; if (!value) stop("preview"); else if (active?.kind === "message") stop("message"); },
    startMessage(chatId: string, messageId: string, revision: number, scope: "chat" | "workbench" = "chat") { return start({ kind: "message", chatId, messageId, sourceRevision: revision, ...(scope === "workbench" ? { scope } : {}) }); },
    preview() { return start({ kind: "preview", chatId: null, messageId: null, sourceRevision: null }); },
    stop,
    async refresh() { const reply = await request({ type: "state" }); acceptSnapshot(reply.snapshot); return reply; },
    async saveSettings(expectedRevision: number, value: ChatSpeechSettings) {
      stop(); const reply = await request({ type: "settings", expectedRevision, value }); acceptSnapshot(reply.snapshot); return reply;
    },
  };
}
const clients = new WeakMap<HertaBridge, ReturnType<typeof createChatSpeechClient>>();
export function chatSpeechClient(bridge: HertaBridge) {
  let client = clients.get(bridge);
  if (!client) { client = createChatSpeechClient(bridge); clients.set(bridge, client); }
  return client;
}
