import { afterEach, expect, it, vi } from "vitest";
import type { SynthesizedAudio } from "@herta/app-server";
import type { HertaChatSnapshot } from "../shared/herta-chat.js";
import { CHAT_SPEECH_LIMITS, DEFAULT_CHAT_SPEECH_SETTINGS, type ChatSpeechEvent, type ChatSpeechSettingsRecord, type ChatSpeechVoice } from "../shared/chat-speech.js";
import { ChatSpeechUnitError, createChatSpeechController, type ChatSpeechSynthesisInput } from "./chat-speech-controller.js";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const audio = (): SynthesizedAudio => ({ samples: new Int16Array(240), sampleRate: 24000, durationMs: 10 });
const controllers: ReturnType<typeof createChatSpeechController>[] = [];
afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose(); vi.useRealTimers(); });
function fixture() {
  const source: HertaChatSnapshot = { revision: 4, activeId: "chat-a", chats: [], contextStart: 0, contextNote: "", contextCharacters: 0, busy: false, error: null,
    messages: [{ id: "reply-a", role: "assistant", text: "Hello，世界。", at: "2026-11-03", status: "complete", reasoning: "PRIVATE_REASONING", attachments: [{ name: "private.txt", text: "PRIVATE_ATTACHMENT" }] }] };
  const workbench = { activeId: "task-a" as string | null, revision: 0, messages: [{ id: "3", role: "assistant" as const, status: "complete" as const, text: "黑塔的任务正文。" }] };
  const events: ChatSpeechEvent[] = [], requests: ChatSpeechSynthesisInput[] = [];
  let record: ChatSpeechSettingsRecord = { revision: 2, value: { enabled: true, voiceId: "voice-a", rate: 0.8, volume: 0.4, effect: "none" } };
  const readSettings = vi.fn((): ChatSpeechSettingsRecord | Promise<ChatSpeechSettingsRecord> => record);
  const cancel = vi.fn(), warm = vi.fn(), suspend = vi.fn(), synthesize = vi.fn(async (request: ChatSpeechSynthesisInput, _signal: AbortSignal) => { requests.push(request); return audio() as SynthesizedAudio | null; });
  const writeSettings = vi.fn(async (expected: number, value: ChatSpeechSettingsRecord["value"]) => {
    if (expected !== record.revision) throw new Error("conflict"); record = { revision: expected + 1, value }; return record;
  });
  const controller = createChatSpeechController({ readSource: () => source, readWorkbenchSource: () => workbench, readSettings, writeSettings,
    voices: () => [{ id: "voice-a", label: "声音 A" }], engine: { availability: () => ({ available: true }), synthesize, cancel, warm, suspend }, emit: event => events.push(event) });
  controllers.push(controller);
  return { controller, source, workbench, events, requests, cancel, warm, suspend, synthesize, readSettings, writeSettings, setRecord: (next: ChatSpeechSettingsRecord) => { record = next; },
    speak: (jobId = "job-a") => controller.request({ type: "speak", chatId: source.activeId, messageId: "reply-a", revision: source.revision, jobId }) };
}
it.each(["off", "muted"] as const)("R175 %s settings release the resident model and a later audible reading can warm again", async mode => {
  const f = fixture();
  await f.speak("before"); await tick(); await tick();
  expect(f.suspend).not.toHaveBeenCalled();
  const value = { enabled: mode !== "off", voiceId: "voice-a", rate: 1, volume: mode === "muted" ? 0 : 0.4, effect: "none" as const };
  expect(await f.controller.request({ type: "settings", expectedRevision: 2, value })).toMatchObject({ ok: true });
  expect(f.suspend).toHaveBeenCalledOnce();
  const before = f.synthesize.mock.calls.length;
  expect(await f.controller.request({ type: "preview", jobId: "silent" })).toMatchObject({ ok: false, code: "disabled" });
  expect(f.synthesize.mock.calls.length).toBe(before);
  expect(await f.controller.request({ type: "settings", expectedRevision: 3, value: { ...value, enabled: true, volume: 0.4 } })).toMatchObject({ ok: true });
  expect(await f.speak("after")).toMatchObject({ ok: true }); await tick(); await tick();
  expect(f.synthesize.mock.calls.length).toBeGreaterThan(before);
});
it("R175 externally muted settings release an already warmed model", async () => {
  const f = fixture(); await f.controller.warm();
  f.setRecord({ revision: 3, value: { enabled: true, voiceId: "voice-a", rate: 1, volume: 0, effect: "none" } });
  await f.controller.request({ type: "state" });
  expect(f.suspend).toHaveBeenCalledOnce();
});
it("R151 uses only authoritative completed assistant prose, preserves mixed language and reports synthesis rather than playback", async () => {
  const f = fixture(); f.source.messages[0]!.text = "# Hello **世界**\n\n[你好 world](https://private.invalid) 和 `TypeScript`。\n\n```js\nPRIVATE_CODE\n```\n\n![PRIVATE_ALT](https://private.invalid/image)";
  const reply = await f.speak(); expect(reply.ok).toBe(true); expect(f.requests).toHaveLength(0);
  await tick(); await tick();
  expect(f.requests[0]).toMatchObject({ voiceId: "voice-a", rate: 0.8 });
  expect(f.requests.map(request => request.text)).toEqual(["Hello 世界", "你好 world 和 Type Script。"]);
  expect(JSON.stringify(f.requests)).not.toMatch(/PRIVATE_|https:/);
  const chunk = f.events.find(event => event.type === "audio"); expect(chunk).toMatchObject({ type: "audio", chatId: "chat-a", messageId: "reply-a", sourceRevision: 4, jobId: "job-a", seq: 0, volume: 0.4 });
  expect((await f.controller.request({ type: "state" })).snapshot.job).toMatchObject({ status: "synthesized", units: 2, completedUnits: 2 });
  expect((await f.speak()).ok).toBe(false); expect(f.requests).toHaveLength(2);
});
it("R151 refuses disabled, stale, user, streaming and renderer-text requests without asking the engine", async () => {
  const f = fixture(); f.setRecord({ revision: 3, value: { ...DEFAULT_CHAT_SPEECH_SETTINGS, enabled: false } });
  expect(await f.speak()).toMatchObject({ ok: false, code: "disabled" });
  f.setRecord({ revision: 4, value: { enabled: true, voiceId: "voice-a", rate: 1, volume: 1, effect: "none" } });
  expect(await f.controller.request({ type: "speak", chatId: "other", messageId: "reply-a", revision: 4, jobId: "bad-owner" })).toMatchObject({ ok: false, code: "stale" });
  f.source.messages[0]!.role = "user"; expect((await f.speak()).ok).toBe(false);
  f.source.messages[0]!.role = "assistant"; f.source.messages[0]!.status = "streaming"; expect((await f.speak()).ok).toBe(false);
  expect(await f.controller.request({ type: "preview", jobId: "bad", text: "untrusted" })).toMatchObject({ ok: false, code: "invalid" });
  f.source.messages[0]!.status = "complete"; f.source.messages[0]!.text = "x".repeat(CHAT_SPEECH_LIMITS.text + 1);
  expect(await f.speak()).toMatchObject({ ok: false, code: "text" });
  expect(f.synthesize).not.toHaveBeenCalled();
});
it("R151 cancels replaced owners and drops old audio while an unrelated stop cannot affect the new job", async () => {
  const f = fixture(), finish: ((value: SynthesizedAudio) => void)[] = [];
  f.synthesize.mockImplementation(async request => { f.requests.push(request); return await new Promise<SynthesizedAudio>(resolve => finish.push(resolve)); });
  await f.speak("old"); await tick();
  f.source.revision++; f.controller.sourceChanged(); expect(f.cancel).toHaveBeenCalledWith("old");
  await f.speak("new"); await tick();
  await f.controller.request({ type: "stop", jobId: "old" });
  finish[0]!(audio()); await tick(); expect(f.events.filter(event => event.type === "audio")).toHaveLength(0);
  finish[1]!(audio()); await tick(); expect(f.events.filter(event => event.type === "audio")).toEqual([expect.objectContaining({ jobId: "new", sourceRevision: 5 })]);
  f.source.activeId = "chat-b"; f.controller.sourceChanged();
  expect((await f.controller.request({ type: "state" })).snapshot.job?.status).toBe("stopped");
});
it("R151 settings use revision checks, preserve save failure and preview text comes from main", async () => {
  const f = fixture();
  expect(await f.controller.request({ type: "settings", expectedRevision: 1, value: { enabled: true, voiceId: "voice-a", rate: 1, volume: 1 } })).toMatchObject({ ok: false, code: "conflict" });
  expect(f.writeSettings).not.toHaveBeenCalled();
  f.writeSettings.mockRejectedValueOnce(new Error("private disk path"));
  const failed = await f.controller.request({ type: "settings", expectedRevision: 2, value: { enabled: false, voiceId: "voice-a", rate: 1, volume: 1 } });
  expect(failed).toMatchObject({ ok: false, code: "storage", snapshot: { settingsRevision: 2, settings: { enabled: true } } });
  expect(JSON.stringify(failed)).not.toContain("private disk path");
  await f.controller.request({ type: "preview", jobId: "preview" }); await tick();
  expect(f.requests[0]!.text).toContain("这是朗读预览");
  expect(f.events.find(event => event.type === "audio")).toMatchObject({ kind: "preview", chatId: null, messageId: null, sourceRevision: null });
  expect(await f.controller.request({ type: "settings", expectedRevision: 2, value: { enabled: true, voiceId: "voice-a", rate: 1.2, volume: 0.2 } })).toMatchObject({ ok: true, snapshot: { settingsRevision: 3 } });
  expect(f.cancel).toHaveBeenCalledWith("preview");
});
it("R151 a delayed settings read cannot revive a stopped request or replace a newer requested job", async () => {
  const f = fixture(), record: ChatSpeechSettingsRecord = { revision: 2, value: { enabled: true, voiceId: "voice-a", rate: 0.8, volume: 0.4, effect: "none" } };
  let release!: (value: ChatSpeechSettingsRecord) => void;
  f.readSettings.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const old = f.speak("delayed-old");
  expect((await f.speak("newer")).ok).toBe(true); await tick();
  release(record); expect(await old).toMatchObject({ ok: false, code: "stale" }); await tick();
  expect(f.requests.map(request => request.utteranceId)).toEqual(["newer"]);
  f.readSettings.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const pending = f.speak("cancel-before-ack");
  await f.controller.request({ type: "stop", jobId: "cancel-before-ack" });
  release(record); expect(await pending).toMatchObject({ ok: false, code: "stale" }); await tick();
  expect(f.requests.map(request => request.utteranceId)).toEqual(["newer"]);
  f.readSettings.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const preview = f.controller.request({ type: "preview", jobId: "host-cancelled-preview" });
  f.controller.cancel(); release(record);
  expect(await preview).toMatchObject({ ok: false, code: "stale" }); await tick();
  expect(f.requests.map(request => request.utteranceId)).toEqual(["newer"]);
  expect(f.cancel).toHaveBeenCalledWith("newer");
});
it("R151 malformed PCM and a timed-out engine cannot produce a successful or late-audio result", async () => {
  const f = fixture(); f.synthesize.mockResolvedValueOnce({ samples: new Int16Array(10), sampleRate: 0, durationMs: 1 });
  await f.speak(); await tick(); expect((await f.controller.request({ type: "state" })).snapshot.job?.status).toBe("failed");
  expect(f.events.some(event => event.type === "audio")).toBe(false);
  vi.useFakeTimers(); let finish!: (value: SynthesizedAudio) => void;
  f.synthesize.mockImplementation(async () => await new Promise<SynthesizedAudio>(resolve => { finish = resolve; }));
  await f.speak("timeout"); await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(CHAT_SPEECH_LIMITS.jobTimeoutMs);
  expect((await f.controller.request({ type: "state" })).snapshot.job).toMatchObject({ status: "failed", message: "朗读合成超时，已停止。" });
  finish(audio()); await Promise.resolve(); expect(f.events.some(event => event.type === "audio")).toBe(false);
});

it("R154 keeps a normal quoted Chinese sentence whole through the connector", async () => {
  const f = fixture(); f.source.messages[0]!.text = "我可以考虑把你的消息从“干扰项”临时上调成“变量”。";
  expect((await f.speak()).ok).toBe(true); await tick();
  expect(f.requests.map(request => request.text)).toEqual(["我可以考虑把你的消息从干扰项临时上调成变量。"]);
  expect((await f.controller.request({ type: "state" })).snapshot.job).toMatchObject({ status: "synthesized", units: 1 });
});
it("R177 groups available sentences but retains paragraph boundaries and the complete mixed-language reply", async () => {
  const f = fixture(); f.source.messages[0]!.text = "这是第一句完整说明，请先听完。第二句包含 The Herta 与 TypeScript，内容不能丢失。\n\n第三段已经说明全部处理结果。";
  expect((await f.speak()).ok).toBe(true); await tick();
  expect(f.requests.map(request => request.text)).toEqual(["这是第一句完整说明，请先听完。第二句包含 The Herta 与 TypeScript，内容不能丢失。", "第三段已经说明全部处理结果。"]);
  expect(f.requests.map(request => request.seq)).toEqual([0, 1]);
});
it("R154 processes inline code before flattening while keeping HTML images and fenced blocks unspoken", async () => {
  const f = fixture(); f.source.messages[0]!.text = "请使用 `read_file` 查看 `src/main.ts`。不过 `PORT ?? 3000` 和 `node app.js run` 是代码表达式，不要念出。\n\n<div>PRIVATE_HTML</div>\n\n![PRIVATE_IMAGE](https://private.invalid)\n\n```text\nPRIVATE_FENCE\n```";
  expect((await f.speak()).ok).toBe(true); await tick();
  const spoken = f.requests.map(request => request.text).join("");
  expect(spoken).toContain("read file"); expect(spoken).toContain("src main 点 ts"); expect(spoken).toContain("是代码表达式，不要念出。");
  expect(spoken).not.toMatch(/PORT|3000|node|app\.js|PRIVATE_|https:/);
});
it("R154 reports the 32-unit limit separately before entering the engine and accepts its boundary", async () => {
  const f = fixture();
  const paragraphs = Array.from({ length: 33 }, (_, index) => `第${index + 1}段正文已经完整结束。`);
  f.source.messages[0]!.text = paragraphs.join("\n\n");
  expect(f.source.messages[0]!.text.length).toBeLessThan(CHAT_SPEECH_LIMITS.text);
  const refused = await f.speak();
  expect(refused).toMatchObject({ ok: false, code: "text", message: "这条回复需要超过32个朗读片段，请分成较短的回复后再朗读。" });
  expect(f.synthesize).not.toHaveBeenCalled(); expect(f.events.some(event => event.type === "audio")).toBe(false);
  f.source.messages[0]!.text = paragraphs.slice(0, 32).join("\n\n");
  expect((await f.speak()).ok).toBe(true); await tick();
  expect(f.requests).toHaveLength(32);
  expect((await f.controller.request({ type: "state" })).snapshot.job).toMatchObject({ status: "synthesized", units: 32, completedUnits: 32 });
});
it("R155 reads a pre-R155 record as the dry voice, sends the saved effect with every unit and refuses unknown effects", async () => {
  const f = fixture();
  f.setRecord({ revision: 2, value: { enabled: true, voiceId: "voice-a", rate: 0.8, volume: 0.4 } as unknown as ChatSpeechSettingsRecord["value"] });
  expect((await f.controller.request({ type: "state" })).snapshot.settings).toEqual({ enabled: true, voiceId: "voice-a", rate: 0.8, volume: 0.4, effect: "none" });
  f.source.messages[0]!.text = "第一句。第二句很长一些，用来确认每个片段都带着同一个设置。";
  expect((await f.speak("legacy")).ok).toBe(true); await tick(); await tick();
  expect(f.requests.length).toBeGreaterThan(0);
  expect(f.requests.every(request => request.effect === "none")).toBe(true);
  const base = { enabled: true, voiceId: "voice-a", rate: 1, volume: 1 };
  for (const value of [{ ...base, effect: "reverb" }, { ...base, effect: null }, { ...base, effect: "none", extra: 1 }])
    expect(await f.controller.request({ type: "settings", expectedRevision: 2, value })).toMatchObject({ ok: false, code: "invalid" });
  expect(f.writeSettings).not.toHaveBeenCalled();
  expect(await f.controller.request({ type: "settings", expectedRevision: 2, value: { ...base, effect: "terminal_textured" } })).toMatchObject({ ok: true, snapshot: { settings: { effect: "terminal_textured" } } });
  expect(f.writeSettings).toHaveBeenLastCalledWith(2, { ...base, effect: "terminal_textured" });
  const before = f.requests.length;
  expect((await f.speak("textured")).ok).toBe(true); await tick(); await tick();
  expect(f.requests.slice(before).length).toBeGreaterThan(0);
  expect(f.requests.slice(before).every(request => request.effect === "terminal_textured")).toBe(true);
});

it("R171 selects workbench prose from main and binds audio scope and text progress", async () => {
  const f = fixture();
  expect(await f.controller.request({ type: "speak", scope: "workbench", chatId: "task-a", messageId: "3", revision: 0, jobId: "wb" })).toMatchObject({ ok: true });
  await tick(); await tick();
  expect(f.requests.map(request => request.text)).toEqual(["黑塔的任务正文。"]);
  expect(f.events.find(event => event.type === "audio")).toMatchObject({ scope: "workbench", chatId: "task-a", messageId: "3", sourceRevision: 0, textStart: 0, textEnd: 8 });
  expect((await f.controller.request({ type: "state" })).snapshot.job).toMatchObject({ scope: "workbench", status: "synthesized" });
});
it("R171 refuses unknown scopes and cannot select a chat message through the workbench lane", async () => {
  const f = fixture();
  expect(await f.controller.request({ type: "speak", scope: "executor", chatId: "task-a", messageId: "3", revision: 0, jobId: "bad" })).toMatchObject({ ok: false, code: "invalid" });
  expect(await f.controller.request({ type: "speak", scope: "workbench", chatId: "chat-a", messageId: "reply-a", revision: 4, jobId: "wrong" })).toMatchObject({ ok: false, code: "stale" });
  expect(f.synthesize).not.toHaveBeenCalled();
});
it("R171 drops a late workbench result after switching tasks or editing its authoritative text", async () => {
  const f = fixture(); let finish!: (value: SynthesizedAudio) => void;
  f.synthesize.mockImplementation(async () => await new Promise(resolve => { finish = resolve; }));
  await f.controller.request({ type: "speak", scope: "workbench", chatId: "task-a", messageId: "3", revision: 0, jobId: "switch" });
  await tick(); f.workbench.activeId = "other-task"; finish(audio()); await tick();
  expect(f.events.some(event => event.type === "audio")).toBe(false);
  expect((await f.controller.request({ type: "state" })).snapshot.job).toMatchObject({ status: "stopped" });
  f.workbench.activeId = "task-a";
  await f.controller.request({ type: "speak", scope: "workbench", chatId: "task-a", messageId: "3", revision: 0, jobId: "edit" });
  await tick(); f.workbench.messages[0]!.text = "Changed"; finish(audio()); await tick();
  expect(f.events.some(event => event.type === "audio")).toBe(false);
});
const spans = (events: ChatSpeechEvent[]) => events.flatMap(event => event.type === "audio" ? [[event.textStart, event.textEnd]] : []);
const job = async (f: ReturnType<typeof fixture>) => (await f.controller.request({ type: "state" })).snapshot.job;
it("R172 says which span of the reply each unit stands for, so a code block does not skew the reader", async () => {
  const f = fixture(), text = "第一段正文已经讲完了。\n\n```js\nconst a = 1;\n```\n\n第二段正文也已经讲完了。";
  f.source.messages[0]!.text = text;
  expect((await f.speak()).ok).toBe(true); await tick(); await tick();
  expect(f.requests.map(request => request.text)).toEqual(["第一段正文已经讲完了。", "第二段正文也已经讲完了。"]);
  expect(spans(f.events)).toEqual([[0, 11], [text.indexOf("第二段"), text.length]]);
  expect(await job(f)).toMatchObject({ status: "synthesized", units: 2, textSettled: text.length });
  expect(f.warm).toHaveBeenCalledOnce();
});
it("R172 reads a chat reply while it arrives: the first sentence is spoken before the reply is complete", async () => {
  vi.useFakeTimers();
  const f = fixture(), message = f.source.messages[0]!;
  message.status = "streaming"; message.text = "";
  // The renderer's revision is already behind; a live request is bound by chat and message.
  expect(await f.controller.request({ type: "speak", live: true, chatId: "chat-a", messageId: "reply-a", revision: 1, jobId: "live" })).toMatchObject({ ok: true });
  await vi.advanceTimersByTimeAsync(300);
  expect(f.requests).toHaveLength(0); expect(await job(f)).toMatchObject({ status: "preparing", units: 0 });
  message.text = "先说结论：这批数据可以用。但要"; f.source.revision++;
  await vi.advanceTimersByTimeAsync(300);
  expect(f.requests.map(request => request.text)).toEqual(["先说结论：这批数据可以用。"]);
  expect(spans(f.events)).toEqual([[0, 13]]);
  expect(await job(f)).toMatchObject({ status: "synthesizing", completedUnits: 1 });
  const full = "先说结论：这批数据可以用。但要先做两处修正。\n\n```js\nshift(rows)\n```\n\n修正之后再发给我看一遍。";
  message.text = full; message.status = "complete"; f.source.revision++;
  await vi.advanceTimersByTimeAsync(300);
  expect(f.requests.map(request => request.text)).toEqual(["先说结论：这批数据可以用。", "但要先做两处修正。", "修正之后再发给我看一遍。"]);
  expect(spans(f.events)).toEqual([[0, 13], [13, 22], [full.indexOf("修正之后"), full.length]]);
  expect(f.events.every(event => event.type !== "audio" || event.sourceRevision === 1)).toBe(true);
  expect(await job(f)).toMatchObject({ status: "synthesized", units: 3, completedUnits: 3, textSettled: full.length });
  // Once complete the text is pinned like any finished reply.
  f.source.revision++; f.controller.sourceChanged();
  expect(await job(f)).toMatchObject({ status: "stopped" });
});
it("R172 a live reading ends when the reply is cancelled, replaced or no longer the same text", async () => {
  vi.useFakeTimers();
  for (const change of ["cancelled", "rewritten", "other-chat"] as const) {
    const f = fixture(), message = f.source.messages[0]!;
    message.status = "streaming"; message.text = "第一句话已经说完了。第二句还";
    await f.controller.request({ type: "speak", live: true, chatId: "chat-a", messageId: "reply-a", revision: 4, jobId: change });
    await vi.advanceTimersByTimeAsync(300);
    expect(f.requests).toHaveLength(1);
    if (change === "cancelled") message.status = "cancelled";
    else if (change === "rewritten") message.text = "换了一句完全不同的话。然后";
    else f.source.activeId = "chat-b";
    await vi.advanceTimersByTimeAsync(300);
    expect(await job(f)).toMatchObject({ status: "stopped" });
    message.status = "complete"; message.text = "第一句话已经说完了。第二句也说完了。"; f.source.activeId = "chat-a";
    await vi.advanceTimersByTimeAsync(300);
    expect(f.requests).toHaveLength(1);
  }
});
it("R172 a live reply shows code as it is written, ends quietly when nothing is spoken and never waits against the budget", async () => {
  vi.useFakeTimers();
  const f = fixture(), message = f.source.messages[0]!;
  message.status = "streaming"; message.text = "```js\nconst a";
  await f.controller.request({ type: "speak", live: true, chatId: "chat-a", messageId: "reply-a", revision: 4, jobId: "code" });
  await vi.advanceTimersByTimeAsync(300);
  expect(await job(f)).toMatchObject({ status: "preparing", textSettled: message.text.length });
  // A slow model is not a synthesis timeout.
  await vi.advanceTimersByTimeAsync(CHAT_SPEECH_LIMITS.jobTimeoutMs + 1000);
  expect(await job(f)).toMatchObject({ status: "preparing" });
  message.text = "```js\nconst a = 1;\n```"; message.status = "complete";
  await vi.advanceTimersByTimeAsync(300);
  expect(await job(f)).toMatchObject({ status: "stopped" }); expect((await job(f))!.message).toBeUndefined();
  expect(f.synthesize).not.toHaveBeenCalled();
});
it("R172 past the unit limit a live reply keeps what was read and shows the rest", async () => {
  vi.useFakeTimers();
  const f = fixture(), message = f.source.messages[0]!;
  message.status = "streaming"; message.text = "";
  await f.controller.request({ type: "speak", live: true, chatId: "chat-a", messageId: "reply-a", revision: 4, jobId: "long" });
  message.text = Array.from({ length: 40 }, (_, index) => `第${index + 1}段正文已经完整结束。`).join("\n\n"); message.status = "complete";
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.requests).toHaveLength(CHAT_SPEECH_LIMITS.units);
  expect(await job(f)).toMatchObject({ status: "synthesized", units: CHAT_SPEECH_LIMITS.units, textSettled: message.text.length });
});
it("R172 live is a chat-only flag and loading the voice ahead respects the switch", async () => {
  const f = fixture();
  expect(await f.controller.request({ type: "speak", live: true, scope: "workbench", chatId: "task-a", messageId: "3", revision: 0, jobId: "wb-live" })).toMatchObject({ ok: false, code: "invalid" });
  expect(await f.controller.request({ type: "speak", live: false, chatId: "chat-a", messageId: "reply-a", revision: 4, jobId: "not-true" })).toMatchObject({ ok: false, code: "invalid" });
  f.source.messages[0]!.status = "failed";
  expect(await f.controller.request({ type: "speak", live: true, chatId: "chat-a", messageId: "reply-a", revision: 4, jobId: "failed" })).toMatchObject({ ok: false, code: "stale" });
  expect(f.warm).not.toHaveBeenCalled();
  await f.controller.warm(); expect(f.warm).toHaveBeenCalledOnce();
  f.setRecord({ revision: 3, value: { enabled: true, voiceId: "voice-a", rate: 1, volume: 0, effect: "none" } });
  await f.controller.warm();
  f.setRecord({ revision: 4, value: { ...DEFAULT_CHAT_SPEECH_SETTINGS, enabled: false } });
  await f.controller.warm(); expect(f.warm).toHaveBeenCalledOnce();
});

/** R180: a controller over a changeable voice list; the saved voice is `saved`. */
function voiceFixture(saved: string, list: ChatSpeechVoice[]) {
  const source = { activeId: "chat-a", revision: 1, messages: [{ id: "reply-a", role: "assistant" as const, status: "complete" as const, text: "你好。" }] };
  let record: ChatSpeechSettingsRecord = { revision: 2, value: { enabled: true, voiceId: saved, rate: 1.2, volume: 0.8, effect: "none" } };
  const requests: ChatSpeechSynthesisInput[] = [], events: ChatSpeechEvent[] = [], warm = vi.fn();
  const writeSettings = vi.fn(async (expected: number, value: ChatSpeechSettingsRecord["value"]) => { record = { revision: expected + 1, value }; return record; });
  const controller = createChatSpeechController({ readSource: () => source, readSettings: () => record, writeSettings, voices: () => list,
    engine: { availability: () => ({ available: true }), synthesize: async request => { requests.push(request); return audio(); }, cancel: vi.fn(), warm }, emit: event => events.push(event) });
  controllers.push(controller);
  const speak = async (jobId: string) => { const reply = await controller.request({ type: "speak", chatId: "chat-a", messageId: "reply-a", revision: 1, jobId }); await tick(); await tick(); return reply; };
  return { controller, list, requests, events, warm, writeSettings, speak };
}
it("R180 reads with another voice while the saved one has no model, and with the saved one again once it does", async () => {
  const herta = { id: "herta-e72", label: "黑塔", available: false as boolean | undefined }, f = voiceFixture("herta-e72", [herta, { id: "generic-zh", label: "通用" }]);
  const first = await f.speak("one");
  expect(first).toMatchObject({ ok: true, snapshot: { settings: { voiceId: "herta-e72" }, fallbackVoiceId: "generic-zh",
    voices: [{ id: "herta-e72", label: "黑塔", available: false }, { id: "generic-zh", label: "通用" }] } });
  expect(f.requests.map(request => request.voiceId)).toEqual(["generic-zh"]); expect(f.warm).toHaveBeenLastCalledWith("generic-zh");
  await f.controller.warm(); expect(f.warm).toHaveBeenLastCalledWith("generic-zh");
  expect(f.writeSettings).not.toHaveBeenCalled();
  // The model arrives: nothing was rewritten, so the saved voice simply reads again.
  delete herta.available;
  const second = await f.speak("two");
  expect(second.ok).toBe(true); expect(second.snapshot).not.toHaveProperty("fallbackVoiceId"); expect(second.snapshot.voices[0]).toEqual({ id: "herta-e72", label: "黑塔" });
  expect(f.requests.at(-1)!.voiceId).toBe("herta-e72"); expect(f.warm).toHaveBeenLastCalledWith("herta-e72");
});
it("R180 a saved voice this build does not know also falls back; with no usable voice reading is refused", async () => {
  const old = voiceFixture("zf_001", [{ id: "herta-e72", label: "黑塔", available: false }, { id: "generic-zh", label: "通用" }]);
  expect(await old.speak("one")).toMatchObject({ ok: true, snapshot: { settings: { voiceId: "zf_001" }, fallbackVoiceId: "generic-zh" } });
  expect(old.requests.map(request => request.voiceId)).toEqual(["generic-zh"]);
  const none = voiceFixture("herta-e72", [{ id: "herta-e72", label: "黑塔", available: false }]);
  const refused = await none.speak("one");
  expect(refused).toMatchObject({ ok: false, code: "unavailable" }); expect(refused.snapshot).not.toHaveProperty("fallbackVoiceId");
  expect(none.requests).toEqual([]);
  await none.controller.warm(); expect(none.warm).not.toHaveBeenCalled();
});
it("R180 saving keeps a listed voice whose model is absent and still rejects an unlisted one", async () => {
  const f = voiceFixture("herta-e72", [{ id: "herta-e72", label: "黑塔", available: false }, { id: "generic-zh", label: "通用" }]);
  const value = { enabled: true, voiceId: "herta-e72", rate: 1, volume: 0.5, effect: "none" as const };
  expect(await f.controller.request({ type: "settings", expectedRevision: 2, value })).toMatchObject({ ok: true, snapshot: { settings: value, fallbackVoiceId: "generic-zh" } });
  expect(f.writeSettings).toHaveBeenLastCalledWith(2, value);
  expect(await f.controller.request({ type: "settings", expectedRevision: 3, value: { ...value, voiceId: "zf_001" } })).toMatchObject({ ok: false, code: "invalid" });
  expect(f.writeSettings).toHaveBeenCalledOnce();
});

it("R183 modelsChanged publishes installed-versus-unavailable state without starting or rewriting speech", async () => {
  const f = voiceFixture("herta-e72", [{ id: "herta-e72", label: "黑塔", installed: true, available: false }, { id: "generic-zh", label: "通用" }]);
  await f.controller.request({ type: "state" }); f.events.length = 0;
  f.controller.modelsChanged();
  expect(f.events).toEqual([expect.objectContaining({ type: "state", snapshot: expect.objectContaining({
    settings: expect.objectContaining({ voiceId: "herta-e72" }), fallbackVoiceId: "generic-zh",
    voices: [{ id: "herta-e72", label: "黑塔", installed: true, available: false }, { id: "generic-zh", label: "通用" }],
  }) })]);
  expect(f.requests).toEqual([]); expect(f.warm).not.toHaveBeenCalled(); expect(f.writeSettings).not.toHaveBeenCalled();
});

it("R183 model changes stop an in-flight reply and discard its late audio without replay", async () => {
  const f = fixture(); let finish!: (value: SynthesizedAudio) => void;
  f.synthesize.mockImplementationOnce(async request => { f.requests.push(request); return await new Promise(resolve => { finish = resolve; }); });
  await f.speak("old-model"); await tick();
  f.controller.modelsChanged();
  expect(f.cancel).toHaveBeenCalledWith("old-model");
  expect((await f.controller.request({ type: "state" })).snapshot.job).toMatchObject({ status: "stopped" });
  finish(audio()); await tick();
  expect(f.events.some(event => event.type === "audio")).toBe(false);
  expect(await f.speak("old-model")).toMatchObject({ ok: false, code: "stale" });
  expect(await f.speak("new-model")).toMatchObject({ ok: true }); await tick(); await tick();
  expect(f.events.filter(event => event.type === "audio")).toEqual([expect.objectContaining({ jobId: "new-model" })]);
  expect(f.requests.map(request => request.utteranceId)).toEqual(["old-model", "new-model"]);
});

it("R183 model changes invalidate a pending start before settings return", async () => {
  const f = fixture(); let finish!: (value: ChatSpeechSettingsRecord) => void;
  f.readSettings.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = f.speak("pending-model");
  f.controller.modelsChanged();
  finish({ revision: 2, value: { enabled: true, voiceId: "voice-a", rate: 1.2, volume: 0.8, effect: "none" } });
  expect(await pending).toMatchObject({ ok: false, code: "stale" }); await tick();
  expect(f.synthesize).not.toHaveBeenCalled(); expect(f.warm).not.toHaveBeenCalled();
});

it("R194 a service voice reads only as the saved choice: it never stands in, and nothing stands in for it", async () => {
  const service: ChatSpeechVoice = { id: "external-service", label: "外部服务 · speech.example", remote: true };
  // A local voice without its model: the service could read, but it is not the user's pick.
  const local = voiceFixture("herta-e72", [{ id: "herta-e72", label: "黑塔", available: false }, service]);
  const refused = await local.speak("one");
  expect(refused).toMatchObject({ ok: false, code: "unavailable" }); expect(refused.snapshot).not.toHaveProperty("fallbackVoiceId");
  expect(refused.snapshot.voices[1]).toEqual(service);
  expect(local.requests).toEqual([]);
  await local.controller.warm(); expect(local.warm).not.toHaveBeenCalled();
  // With a local voice to spare, that one stands in, never the service listed before it.
  const spare = voiceFixture("herta-e72", [{ id: "herta-e72", label: "黑塔", available: false }, service, { id: "generic-zh", label: "通用" }]);
  expect(await spare.speak("one")).toMatchObject({ ok: true, snapshot: { fallbackVoiceId: "generic-zh" } });
  expect(spare.requests.map(request => request.voiceId)).toEqual(["generic-zh"]);
  // The saved service cannot read (its key cannot be decrypted): no local voice reads instead.
  const saved = voiceFixture("external-service", [{ ...service, available: false, installed: true }, { id: "generic-zh", label: "通用" }]);
  const none = await saved.speak("one");
  expect(none).toMatchObject({ ok: false, code: "unavailable" }); expect(none.snapshot).not.toHaveProperty("fallbackVoiceId");
  expect(saved.requests).toEqual([]);
  // Picked and able to read, it reads; removed by the user, a local voice reads (nothing is sent anywhere).
  const picked = voiceFixture("external-service", [{ id: "generic-zh", label: "通用" }, service]);
  expect(await picked.speak("one")).toMatchObject({ ok: true }); expect(picked.requests.map(request => request.voiceId)).toEqual(["external-service"]);
  expect(picked.warm).toHaveBeenLastCalledWith("external-service");
  const removed = voiceFixture("external-service", [{ id: "generic-zh", label: "通用" }]);
  expect(await removed.speak("one")).toMatchObject({ ok: true, snapshot: { fallbackVoiceId: "generic-zh" } });
  // Enabling reading or saving never picks the service by itself: it must be listed to be saved.
  expect(await picked.controller.request({ type: "settings", expectedRevision: 2, value: { enabled: true, voiceId: "external-service", rate: 1, volume: 0.5, effect: "none" } })).toMatchObject({ ok: true });
  expect(await removed.controller.request({ type: "settings", expectedRevision: 2, value: { enabled: true, voiceId: "external-service", rate: 1, volume: 0.5, effect: "none" } })).toMatchObject({ ok: false, code: "invalid" });
});
it("R194 a unit failure meant for the user is shown as is; any other failure stays generic", async () => {
  const f = fixture(), job = async () => (await f.controller.request({ type: "state" })).snapshot.job;
  f.synthesize.mockRejectedValueOnce(new ChatSpeechUnitError("外部朗读服务拒绝了访问（HTTP 401），请检查 API Key。"));
  await f.speak("one"); await tick(); await tick();
  expect(await job()).toMatchObject({ jobId: "one", status: "failed", message: "外部朗读服务拒绝了访问（HTTP 401），请检查 API Key。" });
  f.synthesize.mockRejectedValueOnce(new Error("C:/Users/private/model.onnx missing"));
  await f.speak("two"); await tick(); await tick();
  expect(await job()).toMatchObject({ jobId: "two", status: "failed", message: "朗读未能完成，请检查语音设置后重试。" });
  f.synthesize.mockRejectedValueOnce(new ChatSpeechUnitError("two\nlines"));
  await f.speak("three"); await tick(); await tick();
  expect(await job()).toMatchObject({ jobId: "three", status: "failed", message: "朗读未能完成，请检查语音设置后重试。" });
  f.synthesize.mockRejectedValueOnce(new ChatSpeechUnitError("长".repeat(241)));
  await f.speak("four"); await tick(); await tick();
  expect(await job()).toMatchObject({ jobId: "four", status: "failed", message: "朗读未能完成，请检查语音设置后重试。" });
});
it("R194 automatic reading stays off while no voice may read for the saved choice, even if the service could", async () => {
  const service: ChatSpeechVoice = { id: "external-service", label: "外部服务 · speech.example", remote: true };
  // A build without the local model: the service is saved but not picked.
  const f = voiceFixture("herta-e72", [{ id: "herta-e72", label: "黑塔", available: false }, service]);
  expect((await f.controller.request({ type: "state" })).snapshot.availability).toEqual({ available: false, message: "当前选择的音色暂不能朗读，请在语音设置中检查或改选音色。" });
  await f.controller.warm(); expect(f.warm).not.toHaveBeenCalled();
  expect(await f.controller.request({ type: "settings", expectedRevision: 2, value: { enabled: true, voiceId: "external-service", rate: 1, volume: 0.5, effect: "none" } }))
    .toMatchObject({ ok: true, snapshot: { availability: { available: true } } });
  expect(await f.speak("picked")).toMatchObject({ ok: true }); expect(f.requests.map(request => request.voiceId)).toEqual(["external-service"]);
});
