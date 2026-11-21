import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSpeechEvent, ChatSpeechReply, ChatSpeechRequest, ChatSpeechSnapshot } from "../../../shared/chat-speech.js";
import { HertaBridgeProvider } from "../../context/HertaBridgeContext.js";
import { createMockHertaBridge } from "../../ipc/mock-bridge.js";
import { ChatSpeechSettings } from "./ChatSpeechSettings.js";

afterEach(cleanup);
it("R186 shows the local state failure and lets the settings page refresh", async () => {
  const bridge = createMockHertaBridge().bridge;
  bridge.onChatSpeech = () => () => {};
  const value: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: true, voiceId: "herta-e72", rate: 1.2, volume: .8, effect: "none" },
    voices: [{ id: "herta-e72", label: "黑塔" }], availability: { available: true }, job: null };
  bridge.chatSpeech = vi.fn(async (): Promise<ChatSpeechReply> => ({ ok: true, snapshot: value })).mockRejectedValueOnce(Error("transport failed"));
  render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings /></HertaBridgeProvider>);
  expect(await screen.findByRole("alert")).toHaveTextContent("语音状态暂不可用。");
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await screen.findByText("已重新读取设置");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(bridge.chatSpeech).toHaveBeenCalledTimes(2);
});
it("R186 displays the local playback failure when preview cannot open an audio output", async () => {
  const bridge = createMockHertaBridge().bridge;
  bridge.onChatSpeech = () => () => {};
  const value: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: true, voiceId: "herta-e72", rate: 1.2, volume: .8, effect: "none" },
    voices: [{ id: "herta-e72", label: "黑塔" }], availability: { available: true }, job: null };
  bridge.chatSpeech = vi.fn(async (): Promise<ChatSpeechReply> => ({ ok: true, snapshot: value }));
  vi.stubGlobal("AudioContext", class { constructor() { throw Error("no audio output"); } });
  try {
    render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings /></HertaBridgeProvider>);
    await waitFor(() => expect(screen.getByRole("button", { name: "试听" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "试听" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("语音无法播放，请检查音频输出后重试。");
    expect((bridge.chatSpeech as ReturnType<typeof vi.fn>).mock.calls.every(([request]) => ["state", "stop"].includes(request.type))).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});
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
it("R180 marks a voice without its model, says which voice reads instead and keeps the saved choice on save", async () => {
  let value: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: true, voiceId: "herta-e72", rate: 1.2, volume: .8, effect: "none" },
    voices: [{ id: "herta-e72", label: "黑塔", language: "zh", available: false }, { id: "generic-zh", label: "通用", language: "zh" }],
    fallbackVoiceId: "generic-zh", availability: { available: true }, job: null };
  const bridge = createMockHertaBridge().bridge;
  bridge.onChatSpeech = () => () => {};
  bridge.chatSpeech = vi.fn(async (request: ChatSpeechRequest): Promise<ChatSpeechReply> => {
    if (request.type === "settings") value = { ...value, settingsRevision: 2, settings: request.value };
    return { ok: true, snapshot: value };
  });
  render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings /></HertaBridgeProvider>);
  const select = await screen.findByRole("combobox", { name: /音色/ });
  await waitFor(() => expect(select).toHaveValue("herta-e72"));
  expect(screen.getByRole("option", { name: "黑塔 · zh（未安装）" })).toBeDisabled();
  expect(screen.getByRole("option", { name: "通用 · zh" })).not.toBeDisabled();
  expect(screen.getByText("“黑塔”音色尚未安装，暂时用“通用”朗读；已保存的选择不变。")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "试听" })).not.toBeDisabled();
  // Another setting changes: the saved voice goes back as it was.
  fireEvent.change(screen.getByRole("slider", { name: /语速/ }), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  await screen.findByText("已保存");
  expect(bridge.chatSpeech).toHaveBeenCalledWith({ type: "settings", expectedRevision: 1, value: { enabled: true, voiceId: "herta-e72", rate: 1, volume: .8, effect: "none" } });
});
it("R180 shows no stand-in note when the saved voice reads or reading is off", async () => {
  const base: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: true, voiceId: "generic-zh", rate: 1.2, volume: .8, effect: "none" },
    voices: [{ id: "herta-e72", label: "黑塔", available: false }, { id: "generic-zh", label: "通用" }], availability: { available: true }, job: null };
  for (const value of [base, { ...base, settings: { ...base.settings, enabled: false, voiceId: "herta-e72" }, fallbackVoiceId: "generic-zh" }]) {
    const bridge = createMockHertaBridge().bridge;
    bridge.onChatSpeech = () => () => {};
    bridge.chatSpeech = vi.fn(async (): Promise<ChatSpeechReply> => ({ ok: true, snapshot: value }));
    render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings /></HertaBridgeProvider>);
    await waitFor(() => expect(screen.getByRole("combobox", { name: /音色/ })).toHaveValue(value.settings.voiceId));
    expect(screen.queryByText(/暂时用/)).toBeNull();
    cleanup();
  }
});
it("R183 distinguishes an installed but failed voice from a missing model", async () => {
  const value: ChatSpeechSnapshot = { settingsRevision: 1, settings: { enabled: true, voiceId: "herta-e72", rate: 1.2, volume: .8, effect: "none" },
    voices: [{ id: "herta-e72", label: "黑塔", installed: true, available: false }, { id: "generic-zh", label: "通用", installed: true }],
    fallbackVoiceId: "generic-zh", availability: { available: true }, job: null };
  const bridge = createMockHertaBridge().bridge;
  bridge.onChatSpeech = () => () => {};
  bridge.chatSpeech = vi.fn(async (): Promise<ChatSpeechReply> => ({ ok: true, snapshot: value }));
  render(<HertaBridgeProvider bridge={bridge}><ChatSpeechSettings /></HertaBridgeProvider>);
  await screen.findByText("“黑塔”音色暂不可用，暂时用“通用”朗读；已保存的选择不变。");
  expect(screen.getByRole("option", { name: "黑塔（不可用）" })).toBeDisabled();
  expect(screen.queryByText(/尚未安装/)).toBeNull();
  expect(screen.getByRole("button", { name: "试听" })).not.toBeDisabled();
});
