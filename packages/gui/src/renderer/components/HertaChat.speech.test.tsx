import { render, waitFor } from "@testing-library/react";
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
}));
vi.mock("../context/HertaBridgeContext.js", () => ({
  useHertaBridge: () => ({ bridge: mock.bridge }),
}));
vi.mock("../voice/useChatSpeech.js", () => ({
  useChatSpeech: () => ({
    client: { setChatOwner: mock.setChatOwner },
    view: { snapshot: null, owner: null, phase: "idle", message: "" },
  }),
}));
beforeEach(() => {
  vi.clearAllMocks();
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
