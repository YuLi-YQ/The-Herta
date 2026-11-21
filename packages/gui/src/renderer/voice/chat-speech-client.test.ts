import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatSpeechClient } from "./chat-speech-client.js";
import type { ChatSpeechEvent, ChatSpeechReply, ChatSpeechRequest, ChatSpeechSnapshot } from "../../shared/chat-speech.js";
import type { createChatSpeechPlayer } from "./chat-speech-player.js";

const snapshot = (): ChatSpeechSnapshot => ({ settingsRevision: 1,
  settings: { enabled: true, voiceId: "local-one", rate: 1, volume: .8, effect: "none" },
  voices: [{ id: "local-one", label: "本地音色" }], availability: { available: true }, job: null });
async function setup() {
  let event!: (value: ChatSpeechEvent) => void, playback!: Parameters<typeof createChatSpeechPlayer>[0], progress!: NonNullable<Parameters<typeof createChatSpeechPlayer>[2]>, sequence = 0;
  const current = snapshot();
  const call = vi.fn(async (_request: ChatSpeechRequest): Promise<ChatSpeechReply> => ({ ok: true, snapshot: current }));
  const player = { prepare: vi.fn(async () => true), enqueue: vi.fn(() => true), finish: vi.fn(), stop: vi.fn(), dispose: vi.fn() };
  const client = createChatSpeechClient({ chatSpeech: call, onChatSpeech: listener => { event = listener; return () => {}; } },
    (notify, _context, onProgress) => { playback = notify; progress = onProgress!; return player; }, () => `job-${++sequence}`);
  const disconnect = client.connect(); await Promise.resolve(); await Promise.resolve();
  client.setChatOwner({ chatId: "chat-a", revision: 3, owns: true });
  const audio = (jobId: string, seq = 0): ChatSpeechEvent => ({ type: "audio", kind: "message", chatId: "chat-a", messageId: "answer-a",
    sourceRevision: 3, jobId, seq, samples: new Int16Array([1, 2]), sampleRate: 24000, volume: .8 });
  return { client, call, player, disconnect, current, audio, event: (value: ChatSpeechEvent) => event(value), playback: (...args: Parameters<typeof playback>) => playback(...args), progress: (...args: Parameters<typeof progress>) => progress(...args) };
}
describe("R151 manual speech ownership", () => {
  afterEach(() => vi.useRealTimers());
  it("R186 keeps host refusal text separate from local notices and clears it for retry and stop", async () => {
    const f = await setup();
    f.call.mockResolvedValueOnce({ ok: false, code: "stale", message: "completed", snapshot: f.current });
    await f.client.startMessage("chat-a", "answer-a", 3);
    expect(f.client.getSnapshot()).toMatchObject({ phase: "failed", notice: { type: "host", message: "completed" } });
    expect(f.player.stop).toHaveBeenCalledWith("job-1");
    await f.client.startMessage("chat-a", "answer-a", 3);
    expect(f.client.getSnapshot()).toMatchObject({ phase: "preparing", notice: { type: "local", code: "preparing" } });
    f.playback("job-2", "playing");
    expect(f.client.getSnapshot().notice).toEqual({ type: "local", code: "playing" });
    f.client.stop();
    expect(f.client.getSnapshot()).toMatchObject({ phase: "stopped", notice: null });
    f.disconnect();
  });
  it("R186 preserves an empty host failure and only uses the local fallback when it is absent", async () => {
    const f = await setup();
    for (const message of [undefined, "", "<b>保留原文</b>"]) {
      await f.client.startMessage("chat-a", "answer-a", 3);
      const request = f.call.mock.lastCall?.[0];
      if (request?.type !== "speak") throw Error("Expected speech request");
      f.event({ type: "state", snapshot: { ...f.current, job: { jobId: request.jobId, kind: "message", chatId: "chat-a",
        messageId: "answer-a", sourceRevision: 3, status: "failed", units: 0, completedUnits: 0, ...(message === undefined ? {} : { message }) } } });
      expect(f.client.getSnapshot()).toMatchObject({ phase: "failed", notice: message === undefined
        ? { type: "local", code: "incomplete" } : { type: "host", message } });
    }
    f.disconnect();
  });
  it("R186 preserves settings failure precedence and reports disabled speech without preparing audio", async () => {
    const f = await setup();
    f.event({ type: "state", snapshot: { ...f.current, settingsError: "settings rejected", availability: { available: false, message: "model unavailable" } } });
    await f.client.startMessage("chat-a", "answer-a", 3);
    expect(f.client.getSnapshot().notice).toEqual({ type: "host", message: "settings rejected" });
    f.event({ type: "state", snapshot: { ...f.current, settings: { ...f.current.settings, enabled: false } } });
    await f.client.startMessage("chat-a", "answer-a", 3);
    expect(f.client.getSnapshot().notice).toEqual({ type: "local", code: "enable-speech" });
    expect(f.player.prepare).not.toHaveBeenCalled();
    expect(f.call.mock.calls.every(([request]) => request.type === "state")).toBe(true);
    f.disconnect();
  });
  it("R186 reports playback preparation and request failure with local codes", async () => {
    const f = await setup();
    f.player.prepare.mockResolvedValueOnce(false);
    await f.client.startMessage("chat-a", "answer-a", 3);
    expect(f.client.getSnapshot()).toMatchObject({ phase: "failed", notice: { type: "local", code: "playback-failed" } });
    f.call.mockImplementation(async request => {
      if (request.type === "speak") throw Error("transport failed");
      return { ok: true, snapshot: f.current };
    });
    await f.client.startMessage("chat-a", "answer-a", 3);
    expect(f.client.getSnapshot()).toMatchObject({ phase: "failed", notice: { type: "local", code: "request-failed" } });
    f.disconnect();
  });
  it("R171 retries a background model probe only three times and cancels retries on disconnect", async () => {
    vi.useFakeTimers();
    const current = { ...snapshot(), availability: { available: false } };
    const call = vi.fn(async (): Promise<ChatSpeechReply> => ({ ok: true, snapshot: current }));
    const player = { prepare: vi.fn(async () => true), enqueue: vi.fn(() => true), finish: vi.fn(), stop: vi.fn(), dispose: vi.fn() };
    const client = createChatSpeechClient({ chatSpeech: call, onChatSpeech: () => () => {} }, () => player);
    const disconnect = client.connect(); await vi.advanceTimersByTimeAsync(10000);
    expect(call).toHaveBeenCalledTimes(4); expect(vi.getTimerCount()).toBe(0);
    disconnect();
    const disconnectAgain = client.connect(); await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1); disconnectAgain();
    expect(vi.getTimerCount()).toBe(0); await vi.advanceTimersByTimeAsync(10000);
    expect(call).toHaveBeenCalledTimes(5);
  });
  it("R172 places the reader by each unit's own span, follows playback and rejects late progress", async () => {
    const f = await setup(); await f.client.startMessage("chat-a", "answer-a", 3);
    f.event({ ...f.audio("job-1"), textStart: 0, textEnd: 20 } as ChatSpeechEvent);
    // The second unit starts after a code block: its span says so.
    f.event({ ...f.audio("job-1", 1), textStart: 120, textEnd: 200 } as ChatSpeechEvent);
    expect(f.client.getSnapshot().position).toBeUndefined();
    f.progress("job-1", 0, .5); expect(f.client.getSnapshot().position).toBe(10);
    f.progress("job-1", 1, .5); expect(f.client.getSnapshot().position).toBe(160);
    f.progress("job-1", 0, 1); expect(f.client.getSnapshot().position).toBe(160);
    f.client.stop(); f.progress("job-1", 1, 1);
    expect(f.client.getSnapshot()).toMatchObject({ phase: "stopped", position: 160 });
    // A new reading starts from nothing.
    await f.client.startMessage("chat-a", "answer-a", 3);
    expect(f.client.getSnapshot().position).toBeUndefined();
    f.event({ ...f.audio("job-2"), textStart: 40, textEnd: 60 } as ChatSpeechEvent);
    f.event({ ...f.audio("job-2", 1), textStart: 30, textEnd: 50 } as ChatSpeechEvent);
    expect(f.client.getSnapshot()).toMatchObject({ phase: "failed", notice: { type: "local", code: "invalid-progress" } });
    f.disconnect();
  });
  it("R172 shows text main has settled only once everything received has played", async () => {
    const f = await setup(); await f.client.startMessage("chat-a", "answer-a", 3);
    const state = (textSettled: number): ChatSpeechEvent => ({ type: "state", snapshot: { ...f.current, job: { jobId: "job-1", kind: "message", chatId: "chat-a",
      messageId: "answer-a", sourceRevision: 3, status: "synthesizing", units: 1, completedUnits: 1, textSettled } } });
    // Before any audio: a reply that opens with a code block is not held back.
    f.event(state(50)); expect(f.client.getSnapshot().position).toBe(50);
    f.event({ ...f.audio("job-1"), textStart: 60, textEnd: 80 } as ChatSpeechEvent);
    f.event(state(300)); expect(f.client.getSnapshot().position).toBe(50);
    f.progress("job-1", 0, .5); expect(f.client.getSnapshot().position).toBe(70);
    f.progress("job-1", 0, 1); expect(f.client.getSnapshot().position).toBe(300);
    f.disconnect();
  });
  it("R172 a live reply keeps its reading while the chat revision moves; a finished one and the workbench do not", async () => {
    const f = await setup(); await f.client.startMessage("chat-a", "answer-a", 3, "chat", true);
    expect(f.call).toHaveBeenCalledWith({ type: "speak", chatId: "chat-a", messageId: "answer-a", revision: 3, jobId: "job-1", live: true });
    f.client.setChatOwner({ chatId: "chat-a", revision: 9, owns: true });
    expect(f.client.getSnapshot().phase).toBe("preparing");
    f.event(f.audio("job-1")); expect(f.player.enqueue).toHaveBeenCalledOnce();
    f.client.setChatOwner({ chatId: "chat-b", revision: 9, owns: true });
    expect(f.client.getSnapshot().phase).toBe("stopped");
    f.client.setChatOwner({ chatId: "chat-a", revision: 9, owns: true });
    await f.client.startMessage("chat-a", "answer-a", 9);
    expect(f.call).toHaveBeenLastCalledWith({ type: "speak", chatId: "chat-a", messageId: "answer-a", revision: 9, jobId: "job-2" });
    f.client.setChatOwner({ chatId: "chat-a", revision: 10, owns: true });
    expect(f.client.getSnapshot().phase).toBe("stopped");
    f.client.setWorkbenchOwner({ chatId: "task-a", revision: 0, owns: true });
    await f.client.startMessage("task-a", "7", 0, "workbench", true);
    expect(f.call).toHaveBeenLastCalledWith({ type: "speak", chatId: "task-a", messageId: "7", revision: 0, jobId: "job-3", scope: "workbench" });
    f.disconnect();
  });
  it("R171 keeps workbench and chat identities separate and settings ends either lane", async () => {
    const f = await setup();
    f.client.setWorkbenchOwner({ chatId: "chat-a", revision: 3, owns: true });
    await f.client.startMessage("chat-a", "answer-a", 3, "workbench");
    expect(f.call).toHaveBeenCalledWith({ type: "speak", chatId: "chat-a", messageId: "answer-a", revision: 3, jobId: "job-1", scope: "workbench" });
    f.event(f.audio("job-1")); expect(f.player.enqueue).not.toHaveBeenCalled();
    f.event({ ...f.audio("job-1"), scope: "workbench" } as ChatSpeechEvent);
    expect(f.player.enqueue).toHaveBeenCalledOnce();
    f.client.setChatOwner({ chatId: "other", revision: 10, owns: false });
    expect(f.client.getSnapshot().phase).toBe("preparing");
    f.client.setPreviewActive(true);
    expect(f.client.getSnapshot().phase).toBe("stopped");
    f.event({ ...f.audio("job-1", 1), scope: "workbench" } as ChatSpeechEvent);
    expect(f.player.enqueue).toHaveBeenCalledOnce(); f.disconnect();
  });
  it("accepts early audio but rejects duplicates, wrong revision, old jobs and late acknowledgements", async () => {
    const f = await setup(); let finish!: (reply: ChatSpeechReply) => void;
    f.call.mockImplementationOnce(async request => {
      if (request.type !== "speak") throw Error();
      f.event(f.audio(request.jobId));
      return new Promise(resolve => { finish = resolve; });
    });
    const pending = f.client.startMessage("chat-a", "answer-a", 3);
    await Promise.resolve();
    expect(f.player.enqueue).toHaveBeenCalledTimes(1);
    f.event(f.audio("job-1"));
    f.event({ ...f.audio("job-1", 1), sourceRevision: 2 } as ChatSpeechEvent);
    expect(f.player.enqueue).toHaveBeenCalledTimes(1);
    await f.client.startMessage("chat-a", "answer-a", 3);
    f.event(f.audio("job-1", 1));
    f.event(f.audio("job-2"));
    finish({ ok: false, code: "stale", message: "旧请求", snapshot: f.current }); await pending;
    expect(f.client.getSnapshot().phase).toBe("preparing");
    expect(f.client.getSnapshot().notice).toEqual({ type: "local", code: "preparing" });
    expect(f.player.enqueue).toHaveBeenCalledTimes(2);
    expect(f.call.mock.calls.filter(([arg]) => arg.type === "speak").map(([arg]) => arg)).toEqual([
      { type: "speak", chatId: "chat-a", messageId: "answer-a", revision: 3, jobId: "job-1" },
      { type: "speak", chatId: "chat-a", messageId: "answer-a", revision: 3, jobId: "job-2" },
    ]);
    f.disconnect();
  });
  it("waits for playback end after synthesis, and a chat switch or source change stops and rejects the old stream", async () => {
    const f = await setup(); await f.client.startMessage("chat-a", "answer-a", 3);
    f.event(f.audio("job-1")); f.playback("job-1", "playing");
    f.event({ type: "state", snapshot: { ...f.current, job: { jobId: "job-1", kind: "message", chatId: "chat-a", messageId: "answer-a",
      sourceRevision: 3, status: "synthesized", units: 1, completedUnits: 1 } } });
    expect(f.player.finish).toHaveBeenCalledWith("job-1"); expect(f.client.getSnapshot().phase).toBe("playing");
    f.playback("job-1", "completed"); expect(f.client.getSnapshot().phase).toBe("completed");
    await f.client.startMessage("chat-a", "answer-a", 3);
    f.client.setChatOwner({ chatId: "chat-b", revision: 4, owns: true });
    f.event(f.audio("job-2")); expect(f.player.enqueue).toHaveBeenCalledTimes(1);
    expect(f.call).toHaveBeenCalledWith({ type: "stop", jobId: "job-2" });
    f.client.setChatOwner({ chatId: "chat-a", revision: 3, owns: true });
    await f.client.startMessage("chat-a", "answer-a", 3);
    f.client.setChatOwner({ chatId: "chat-a", revision: 4, owns: true });
    f.event(f.audio("job-3")); expect(f.player.enqueue).toHaveBeenCalledTimes(1);
    f.disconnect();
  });
  it("R156 keeps reading while the window is hidden and ends only when the chat gives up the lane", async () => {
    const f = await setup(); await f.client.startMessage("chat-a", "answer-a", 3);
    f.event(f.audio("job-1")); f.playback("job-1", "playing");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    try { document.dispatchEvent(new Event("visibilitychange")); } finally { delete (document as { hidden?: boolean }).hidden; }
    f.event(f.audio("job-1", 1));
    f.event({ type: "state", snapshot: { ...f.current, job: { jobId: "job-1", kind: "message", chatId: "chat-a", messageId: "answer-a",
      sourceRevision: 3, status: "synthesized", units: 2, completedUnits: 2 } } });
    f.playback("job-1", "completed");
    expect(f.client.getSnapshot()).toMatchObject({ phase: "completed", notice: { type: "local", code: "completed" } });
    expect(f.player.enqueue).toHaveBeenCalledTimes(2); expect(f.player.finish).toHaveBeenCalledWith("job-1");
    expect(f.call).not.toHaveBeenCalledWith({ type: "stop", jobId: "job-1" });
    await f.client.startMessage("chat-a", "answer-a", 3);
    f.client.setChatOwner({ chatId: "chat-a", revision: 3, owns: false });
    expect(f.call).toHaveBeenCalledWith({ type: "stop", jobId: "job-2" });
    expect(f.client.getSnapshot().phase).toBe("stopped");
    f.disconnect();
  });
  it("keeps preview separate, stops it on unmount, and exposes playback or sequence failure only on its owner", async () => {
    const f = await setup(); f.client.setPreviewActive(true); await f.client.preview();
    f.client.setChatOwner({ chatId: "chat-b", revision: 4, owns: false });
    expect(f.client.getSnapshot().phase).toBe("preparing");
    f.playback("job-1", "failed"); expect(f.client.getSnapshot()).toMatchObject({ phase: "failed", owner: { kind: "preview" } });
    await f.client.preview(); f.client.setPreviewActive(false);
    expect(f.call).toHaveBeenCalledWith({ type: "stop", jobId: "job-2" });
    f.client.setChatOwner({ chatId: "chat-a", revision: 3, owns: true });
    await f.client.startMessage("chat-a", "answer-a", 3); f.event(f.audio("job-3", 1));
    expect(f.client.getSnapshot()).toMatchObject({ phase: "failed", owner: { messageId: "answer-a" } });
    expect(f.player.enqueue).not.toHaveBeenCalled();
    f.disconnect(); expect(f.player.dispose).toHaveBeenCalledOnce();
  });
});
