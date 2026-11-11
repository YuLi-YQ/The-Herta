import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSpeechEvent, ChatSpeechReply, ChatSpeechRequest, ChatSpeechSnapshot } from "../../../shared/chat-speech.js";
import { HertaBridgeProvider } from "../../context/HertaBridgeContext.js";
import { createMockHertaBridge } from "../../ipc/mock-bridge.js";
import { ChatSpeechSettings } from "./ChatSpeechSettings.js";

afterEach(cleanup);
it("R175 zero volume disables preview without sending a silent synthesis request", async () => {
  const value: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: true, voiceId: "herta-e72", rate: 1.2, volume: 0, effect: "none" },
    voices: [{ id: "herta-e72", label: "黑塔" }], availability: { available: true }, job: null };
  const bridge = createMockHertaBridge().bridge;
  bridge.onChatSpeech = () => () => {};
  bridge.chatSpeech = vi.fn(async (): Promise<ChatSpeechReply> => ({ ok: true, snapshot: value }));
  render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings /></HertaBridgeProvider>);
  await waitFor(() => expect(screen.getByRole("slider", { name: /音量/ })).toHaveValue("0"));
  expect(screen.getByRole("button", { name: "试听" })).toBeDisabled();
  expect((bridge.chatSpeech as ReturnType<typeof vi.fn>).mock.calls).toEqual([[{ type: "state" }]]);
});
it("R151 settings starts disabled, preserves unsaved choices and never speaks without a preview click", async () => {
  let value: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: false, voiceId: "voice-a", rate: 1, volume: .8, effect: "none" },
    voices: [{ id: "voice-a", label: "中文声音" }], availability: { available: true }, job: null };
  const bridge = createMockHertaBridge().bridge, control = vi.fn();
  bridge.onChatSpeech = (_listener: (event: ChatSpeechEvent) => void) => () => {};
  bridge.chatSpeech = vi.fn(async (request: ChatSpeechRequest): Promise<ChatSpeechReply> => {
    if (request.type === "settings") value = { ...value, settingsRevision: 2, settings: request.value };
    return { ok: true, snapshot: value };
  });
  render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings onControl={control} /></HertaBridgeProvider>);
  const toggle = await screen.findByRole("switch", { name: "朗读黑塔回复" });
  await waitFor(() => expect(toggle).not.toBeDisabled()); expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(screen.getByRole("button", { name: "试听" })).toBeDisabled();
  fireEvent.click(toggle); fireEvent.change(screen.getByRole("slider", { name: /语速/ }), { target: { value: "1.2" } });
  expect(screen.getByRole("button", { name: "试听" })).toBeDisabled();
  expect(control.mock.lastCall?.[0].dirty).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  await screen.findByText("已保存");
  expect(bridge.chatSpeech).toHaveBeenCalledWith({ type: "settings", expectedRevision: 1,
    value: { enabled: true, voiceId: "voice-a", rate: 1.2, volume: .8, effect: "none" } });
  expect(screen.getByRole("button", { name: "试听" })).not.toBeDisabled();
  expect((bridge.chatSpeech as ReturnType<typeof vi.fn>).mock.calls.every(([request]) => ["state", "settings"].includes(request.type))).toBe(true);
});
it("R155 offers 原声 and 通信质感, keeps the saved effect and saves a changed one", async () => {
  let value: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: true, voiceId: "herta-e72", rate: 1, volume: .8, effect: "none" },
    voices: [{ id: "herta-e72", label: "黑塔", language: "zh" }], availability: { available: true }, job: null };
  const bridge = createMockHertaBridge().bridge;
  bridge.onChatSpeech = (_listener: (event: ChatSpeechEvent) => void) => () => {};
  bridge.chatSpeech = vi.fn(async (request: ChatSpeechRequest): Promise<ChatSpeechReply> => {
    if (request.type === "settings") value = { ...value, settingsRevision: 2, settings: request.value };
    return { ok: true, snapshot: value };
  });
  render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings /></HertaBridgeProvider>);
  const effect = await screen.findByRole("combobox", { name: "音效" });
  await waitFor(() => expect(effect).not.toBeDisabled());
  expect(effect).toHaveValue("none");
  expect([...(effect as HTMLSelectElement).options].map(option => [option.value, option.textContent])).toEqual([["none", "原声"], ["terminal_textured", "通信质感"]]);
  fireEvent.change(effect, { target: { value: "terminal_textured" } });
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  await screen.findByText("已保存");
  expect(bridge.chatSpeech).toHaveBeenCalledWith({ type: "settings", expectedRevision: 1,
    value: { enabled: true, voiceId: "herta-e72", rate: 1, volume: .8, effect: "terminal_textured" } });
  expect(screen.getByRole("combobox", { name: "音效" })).toHaveValue("terminal_textured");
});
