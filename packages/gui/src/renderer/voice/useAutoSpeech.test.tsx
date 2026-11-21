import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_CHAT_SPEECH_SETTINGS, type ChatSpeechScope } from "../../shared/chat-speech.js";
import type { ChatSpeechView } from "./chat-speech-client.js";
import { useAutoSpeech, type SpeechMessage } from "./useAutoSpeech.js";

type Input = Parameters<typeof useAutoSpeech>[0];
const text = "这是一段用于检查正文跟随实际朗读进度的长回复。".repeat(8);
const message = (id: string, complete = true): SpeechMessage => ({ id, complete, text });
function fixture(scope: ChatSpeechScope = "chat") {
  const startMessage = vi.fn().mockResolvedValue(undefined), stop = vi.fn();
  const client = { supported: true, startMessage, stop } as unknown as Input["client"];
  const view: ChatSpeechView = { owner: null, phase: "idle", notice: null, snapshot: {
    settingsRevision: 0, settings: { ...DEFAULT_CHAT_SPEECH_SETTINGS, enabled: true, voiceId: "herta-e72", volume: 0.8 },
    availability: { available: true }, voices: [], job: null,
  } };
  const props: Input = { client, view, scope, sourceId: "source-a", revision: 1, active: true, messages: [] };
  return { props, startMessage, stop };
}
const owned = (props: Input, id: string, phase: ChatSpeechView["phase"], position?: number): ChatSpeechView => ({
  ...props.view, owner: { kind: "message", chatId: props.sourceId, messageId: id, sourceRevision: props.revision, scope: props.scope }, phase,
  ...(position === undefined ? {} : { position }),
});
afterEach(() => vi.useRealTimers());

it("R175 a manual replay releases an interrupted automatic reply without stopping the replay or blocking the queue", async () => {
  vi.useFakeTimers();
  const f = fixture("workbench");
  f.props.messages = [message("1")];
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  const first = { ...f.props, messages: [message("1"), message("5")] };
  hook.rerender(first);
  hook.rerender({ ...first, view: owned(first, "5", "playing", 10) });
  expect(hook.result.current("5", text)).toBe(text.slice(0, 26));
  // The user's click has already replaced the audio lane with a historical reply.
  const replay = { ...first, view: owned(first, "1", "playing", 10), messages: [...first.messages, message("6")] };
  hook.rerender(replay);
  expect(hook.result.current("5", text)).toBe(text);
  expect(hook.result.current("6", text)).toBe(text);
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.startMessage).toHaveBeenCalledTimes(1);
  hook.rerender({ ...replay, view: owned(replay, "1", "completed") });
  expect(f.startMessage).toHaveBeenCalledTimes(2);
  expect(f.startMessage).toHaveBeenLastCalledWith("source-a", "6", 1, "workbench", false);
});

it("R175 an old completed owner does not cancel a new automatic request before its owner arrives", () => {
  const f = fixture("workbench");
  f.props.messages = [message("1")];
  f.props.view = owned(f.props, "1", "completed");
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  const next = { ...f.props, messages: [message("1"), message("5")] };
  hook.rerender(next);
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "5", 1, "workbench", false);
  expect(hook.result.current("5", text)).toBe(text.slice(0, 16));
  hook.rerender({ ...next, view: owned(next, "5", "playing", 10) });
  expect(hook.result.current("5", text)).toBe(text.slice(0, 26));
  expect(f.stop).not.toHaveBeenCalled();
});

it("R174 a second reply in the same workbench shows its text while the first is read", () => {
  const f = fixture("workbench");
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  const first = { ...f.props, messages: [message("5")] };
  hook.rerender(first);
  const playing = { ...first, view: owned(first, "5", "playing", 10) };
  hook.rerender(playing);
  hook.rerender({ ...playing, messages: [message("5"), message("6")] });
  expect(hook.result.current("5", text)).toBe(text.slice(0, 26));
  expect(hook.result.current("6", text)).toBe(text);
  expect(f.startMessage).toHaveBeenCalledTimes(1);
  hook.rerender({ ...playing, messages: [message("5"), message("6")], view: owned(first, "5", "completed") });
  expect(f.startMessage).toHaveBeenLastCalledWith("source-a", "6", 1, "workbench", false);
  expect(f.startMessage).toHaveBeenCalledTimes(2);
});

it("R172 leaves initial history alone, reads a chat reply while it arrives and shows text up to the voice", () => {
  const f = fixture(); f.props.messages = [message("history")];
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  expect(f.startMessage).not.toHaveBeenCalled();
  expect(hook.result.current("history", text)).toBe(text);
  hook.rerender({ ...f.props, messages: [message("history"), message("new", false)] });
  const lead = hook.result.current("new", text);
  expect(lead.length).toBeGreaterThan(0);
  expect(lead.length).toBeLessThanOrEqual(24);
  expect(lead).toBe(text.slice(0, lead.length));
  // The reply is still arriving: reading starts now, flagged live.
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "new", 1, "chat", true);
  const streaming = { ...f.props, revision: 2, messages: [message("history"), message("new", false)] };
  hook.rerender({ ...streaming, view: owned(streaming, "new", "playing", 100.4) });
  expect(hook.result.current("new", text)).toBe(text.slice(0, 101 + 16));
  const complete = { ...f.props, revision: 3, messages: [message("history"), message("new")] };
  hook.rerender({ ...complete, view: owned(complete, "new", "playing", 120) });
  expect(hook.result.current("new", text)).toBe(text.slice(0, 136));
  hook.rerender({ ...complete, view: owned(complete, "new", "completed", 120) });
  expect(hook.result.current("new", text)).toBe(text);
  hook.rerender({ ...complete, revision: 4, view: owned(complete, "new", "completed", 120) });
  expect(f.startMessage).toHaveBeenCalledTimes(1);
});

it.each(["failed", "stopped"] as const)("R171 a %s reading reveals all text and does not replay", phase => {
  const f = fixture(); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  const next = { ...f.props, messages: [message("new")] };
  hook.rerender(next);
  hook.rerender({ ...next, view: owned(next, "new", phase) });
  expect(hook.result.current("new", text)).toBe(text);
  hook.rerender({ ...next, revision: 4, view: owned(next, "new", phase) });
  expect(f.startMessage).toHaveBeenCalledTimes(1);
});

it.each(["disabled", "unavailable", "muted"] as const)("R171 %s speech leaves new text visible and does not enqueue", reason => {
  const f = fixture(); const snapshot = f.props.view.snapshot!;
  f.props.view = { ...f.props.view, snapshot: { ...snapshot,
    settings: { ...snapshot.settings, enabled: reason !== "disabled", volume: reason === "muted" ? 0 : 0.8 },
    availability: { available: reason !== "unavailable" },
  } };
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, messages: [message("new", false)] });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.startMessage).not.toHaveBeenCalled();
});

it("R171 switching sources resets history without replaying either source", () => {
  const f = fixture(); f.props.messages = [message("history-a")];
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, sourceId: "source-b", messages: [message("history-b")] });
  expect(hook.result.current("history-b", text)).toBe(text);
  hook.rerender(f.props);
  expect(hook.result.current("history-a", text)).toBe(text);
  expect(f.startMessage).not.toHaveBeenCalled();
});

it("R171 loading older workbench records never treats them as new Herta replies", () => {
  const f = fixture("workbench"); f.props.messages = [message("10")];
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, messages: [message("3"), message("10")] });
  expect(f.startMessage).not.toHaveBeenCalled();
  expect(hook.result.current("3", text)).toBe(text);
  hook.rerender({ ...f.props, revision: 2, messages: [message("3"), message("10"), message("12")] });
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "12", 2, "workbench", false);
});

it("R171 a rejected start without an audio owner cannot leave the reply hidden", async () => {
  const f = fixture(); f.startMessage.mockRejectedValueOnce(new Error("unavailable"));
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  await act(async () => { hook.rerender({ ...f.props, messages: [message("new")] }); });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.startMessage).toHaveBeenCalledTimes(1);
});

it("R171 a silent early-return from start releases hidden text after a bounded wait", async () => {
  vi.useFakeTimers();
  const f = fixture(); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  await act(async () => { hook.rerender({ ...f.props, messages: [message("new")] }); });
  expect(hook.result.current("new", text).length).toBeLessThan(text.length);
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.startMessage).toHaveBeenCalledTimes(1);
  expect(f.stop).not.toHaveBeenCalled();
});

it("R172 removing a failed or cancelled streaming candidate releases its partial text and starts nothing more", () => {
  const f = fixture(); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, messages: [message("new", false)] });
  expect(hook.result.current("new", text).length).toBeLessThan(text.length);
  hook.rerender({ ...f.props, messages: [] });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.startMessage).toHaveBeenCalledTimes(1);
});

it("R172 a model that is still thinking, or a voice that has caught up, is not a stalled reading", async () => {
  vi.useFakeTimers();
  const f = fixture(); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  const thinking = { ...f.props, messages: [{ id: "new", text: "", complete: false }] };
  await act(async () => { hook.rerender(thinking); });
  hook.rerender({ ...thinking, view: owned(thinking, "new", "preparing") });
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  const some = { ...thinking, messages: [{ id: "new", text: text.slice(0, 40), complete: false }] };
  hook.rerender({ ...some, view: owned(some, "new", "playing", 30) });
  expect(hook.result.current("new", text.slice(0, 40))).toBe(text.slice(0, 40));
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.startMessage).toHaveBeenCalledTimes(1);
  // More text arrives and the voice does not move: now it is held back, and released after the wait.
  const more = { ...thinking, messages: [{ id: "new", text, complete: false }] };
  await act(async () => { hook.rerender({ ...more, view: owned(more, "new", "playing", 30) }); });
  expect(hook.result.current("new", text)).toBe(text.slice(0, 46));
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.stop).toHaveBeenCalledWith("message");
});

it("R172 a workbench reply waits to be final; one queued behind other audio shows its text and is read afterwards", () => {
  const f = fixture("workbench"); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, messages: [message("5", false)] });
  expect(f.startMessage).not.toHaveBeenCalled();
  // The chat is being read behind the workbench (R156): its audio is not interrupted.
  const busy: ChatSpeechView = { ...f.props.view, phase: "playing", owner: { kind: "message", chatId: "chat-a", messageId: "reply", sourceRevision: 7 } };
  const next = { ...f.props, view: busy, messages: [message("5")] };
  hook.rerender(next);
  expect(f.startMessage).not.toHaveBeenCalled();
  expect(hook.result.current("5", text)).toBe(text);
  hook.rerender({ ...next, view: { ...busy, phase: "completed" } });
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "5", 1, "workbench", false);
  hook.rerender({ ...next, view: owned(next, "5", "playing", 10) });
  expect(hook.result.current("5", text)).toBe(text);
});

it("R171 an empty Herta slice still uses the absolute workbench history boundary", () => {
  const f = fixture("workbench"); f.props.historyEnd = 200;
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, messages: [message("100")] });
  expect(f.startMessage).not.toHaveBeenCalled();
  expect(hook.result.current("100", text)).toBe(text);
  hook.rerender({ ...f.props, historyEnd: 201, revision: 2, messages: [message("100"), message("200")] });
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "200", 2, "workbench", false);
});

it("R171 stalled audio playback releases all text and stops its own message lane", async () => {
  vi.useFakeTimers();
  const f = fixture(); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  const next = { ...f.props, messages: [message("new")] };
  await act(async () => { hook.rerender(next); });
  hook.rerender({ ...next, view: owned(next, "new", "playing", 10) });
  expect(hook.result.current("new", text).length).toBeLessThan(text.length);
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.stop).toHaveBeenCalledWith("message");
  expect(f.startMessage).toHaveBeenCalledTimes(1);
});
