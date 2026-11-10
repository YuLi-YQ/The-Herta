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
  const view: ChatSpeechView = { owner: null, phase: "idle", message: "", snapshot: {
    settingsRevision: 0, settings: { ...DEFAULT_CHAT_SPEECH_SETTINGS, enabled: true, voiceId: "herta-e72", volume: 0.8 },
    availability: { available: true }, voices: [], job: null,
  } };
  const props: Input = { client, view, scope, sourceId: "source-a", revision: 1, active: true, messages: [] };
  return { props, startMessage, stop };
}
const owned = (props: Input, id: string, phase: ChatSpeechView["phase"], progress = 0): ChatSpeechView => ({
  ...props.view, owner: { kind: "message", chatId: props.sourceId, messageId: id, sourceRevision: props.revision, scope: props.scope }, phase, progress,
});
afterEach(() => vi.useRealTimers());

it("R171 leaves initial history alone and reveals only new replies against actual audio progress", () => {
  const f = fixture(); f.props.messages = [message("history")];
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  expect(f.startMessage).not.toHaveBeenCalled();
  expect(hook.result.current("history", text)).toBe(text);
  hook.rerender({ ...f.props, messages: [message("history"), message("new", false)] });
  const lead = hook.result.current("new", text);
  expect(lead.length).toBeGreaterThan(0);
  expect(lead.length).toBeLessThanOrEqual(24);
  expect(lead).toBe(text.slice(0, lead.length));
  expect(f.startMessage).not.toHaveBeenCalled();
  const complete = { ...f.props, revision: 2, messages: [message("history"), message("new")] };
  hook.rerender(complete);
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "new", 2, "chat");
  hook.rerender({ ...complete, view: owned(complete, "new", "playing", 0.5) });
  const revealed = hook.result.current("new", text);
  expect(revealed.length).toBeGreaterThanOrEqual(Math.ceil(text.length * 0.5));
  expect(revealed.length).toBeLessThanOrEqual(Math.ceil(text.length * 0.5) + 24);
  hook.rerender({ ...complete, view: owned(complete, "new", "completed", 1) });
  expect(hook.result.current("new", text)).toBe(text);
  hook.rerender({ ...complete, revision: 3, view: owned(complete, "new", "completed", 1) });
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
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "12", 2, "workbench");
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

it("R171 removing a failed or cancelled streaming candidate releases its partial text without reading it", () => {
  const f = fixture(); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, messages: [message("new", false)] });
  expect(hook.result.current("new", text).length).toBeLessThan(text.length);
  hook.rerender({ ...f.props, messages: [] });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.startMessage).not.toHaveBeenCalled();
});

it("R171 an empty Herta slice still uses the absolute workbench history boundary", () => {
  const f = fixture("workbench"); f.props.historyEnd = 200;
  const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  hook.rerender({ ...f.props, messages: [message("100")] });
  expect(f.startMessage).not.toHaveBeenCalled();
  expect(hook.result.current("100", text)).toBe(text);
  hook.rerender({ ...f.props, historyEnd: 201, revision: 2, messages: [message("100"), message("200")] });
  expect(f.startMessage).toHaveBeenCalledExactlyOnceWith("source-a", "200", 2, "workbench");
});

it("R171 stalled audio playback releases all text and stops its own message lane", async () => {
  vi.useFakeTimers();
  const f = fixture(); const hook = renderHook(useAutoSpeech, { initialProps: f.props });
  const next = { ...f.props, messages: [message("new")] };
  await act(async () => { hook.rerender(next); });
  hook.rerender({ ...next, view: owned(next, "new", "playing", 0.1) });
  expect(hook.result.current("new", text).length).toBeLessThan(text.length);
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(hook.result.current("new", text)).toBe(text);
  expect(f.stop).toHaveBeenCalledWith("message");
  expect(f.startMessage).toHaveBeenCalledTimes(1);
});
