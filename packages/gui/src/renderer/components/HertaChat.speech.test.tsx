import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ChatSpeechView } from "../voice/chat-speech-client.js";
import { beforeEach, expect, it, vi } from "vitest";
import { HertaChat } from "./HertaChat.js";

const mock = vi.hoisted(() => ({
  bridge: {
    parseChatFile: vi.fn(),
    cancelChatFile: vi.fn(),
    getHertaChat: vi.fn(),
    sendHertaChat: vi.fn(),
    stopHertaChat: vi.fn(),
    manageHertaChat: vi.fn(),
    getProviderSettings: vi.fn(),
  },
  setChatOwner: vi.fn(),
  stop: vi.fn(),
  view: { snapshot: null, owner: null, phase: "idle", message: "" } as ChatSpeechView,
}));
vi.mock("../context/HertaBridgeContext.js", () => ({
  useHertaBridge: () => ({ bridge: mock.bridge }),
}));
vi.mock("../voice/useChatSpeech.js", () => ({
  useChatSpeech: () => ({
    client: { setChatOwner: mock.setChatOwner, stop: mock.stop, supported: true },
    view: mock.view,
  }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  mock.view = { snapshot: null, owner: null, phase: "idle", message: "" };
  mock.bridge.cancelChatFile.mockResolvedValue(true);
  mock.bridge.getProviderSettings.mockResolvedValue({
    settings: { providers: [] },
  });
  mock.bridge.getHertaChat.mockResolvedValue({
    revision: 0,
    activeId: "a",
    chats: [
      {
        id: "a",
        title: "新聊天",
        updatedAt: "now",
        pinned: false,
        archived: false,
        messageCount: 0,
      },
    ],
    contextStart: 0,
    contextNote: "",
    contextCharacters: 0,
    messages: [],
    busy: false,
    error: null,
  });
});
it("R174 offers stop while a live reply is still arriving, without stopping the model reply", async () => {
  const source = await mock.bridge.getHertaChat();
  mock.bridge.getHertaChat.mockResolvedValue({ ...source, revision: 5, busy: true,
    messages: [{ id: "reply", role: "assistant", status: "streaming", text: "这句话还在接收中。", at: new Date().toISOString() }] });
  mock.view = { owner: { kind: "message", chatId: "a", messageId: "reply", sourceRevision: 1, live: true },
    snapshot: null, phase: "playing", message: "正在朗读" };
  render(<HertaChat onSettings={vi.fn()} />);
  const stop = await screen.findByRole("button", { name: "停止朗读" });
  fireEvent.click(stop);
  expect(mock.stop).toHaveBeenCalledExactlyOnceWith("message");
  expect(mock.bridge.stopHertaChat).not.toHaveBeenCalled();
});
it("R156 keeps the chat's reading lane behind the workbench and gives it up only to settings", async () => {
  const props = { onSettings: vi.fn() };
  const view = render(<HertaChat {...props} />);
  await waitFor(() =>
    expect(mock.setChatOwner).toHaveBeenLastCalledWith({
      chatId: "a",
      revision: 0,
      owns: true,
    }),
  );
  view.rerender(<HertaChat {...props} visible={false} />);
  expect(mock.setChatOwner).toHaveBeenLastCalledWith({
    chatId: "a",
    revision: 0,
    owns: true,
  });
  view.rerender(<HertaChat {...props} visible={false} settingsOpen />);
  expect(mock.setChatOwner).toHaveBeenLastCalledWith({
    chatId: "a",
    revision: 0,
    owns: false,
  });
  view.rerender(<HertaChat {...props} visible={false} />);
  expect(mock.setChatOwner).toHaveBeenLastCalledWith({
    chatId: "a",
    revision: 0,
    owns: true,
  });
  view.unmount();
  expect(mock.setChatOwner).toHaveBeenLastCalledWith({
    chatId: null,
    revision: -1,
    owns: false,
  });
});
