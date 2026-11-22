import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ChatSpeechEvent,
  ChatSpeechReply,
  ChatSpeechRequest,
  ChatSpeechSnapshot,
} from "../../../shared/chat-speech.js";
import type {
  ChatSpeechServiceReply,
  ChatSpeechServiceRequest,
  ChatSpeechServiceSnapshot,
} from "../../../shared/chat-speech-service.js";
import { HertaBridgeProvider } from "../../context/HertaBridgeContext.js";
import { createMockHertaBridge } from "../../ipc/mock-bridge.js";
import { ChatSpeechServiceSettings } from "./ChatSpeechServiceSettings.js";
import { ChatSpeechSettings } from "./ChatSpeechSettings.js";

afterEach(cleanup);
const empty: ChatSpeechServiceSnapshot = {
  revision: 0,
  config: null,
  key: "none",
  keyHint: null,
};
const configured: ChatSpeechServiceSnapshot = {
  revision: 1,
  config: {
    baseURL: "https://speech.example/v1",
    model: "tts-1",
    voice: "alloy",
  },
  key: "saved",
  keyHint: "1234",
};
function fixture(initial = empty) {
  const bridge = createMockHertaBridge().bridge;
  let state = initial;
  const request = vi.fn(
    async (
      value: ChatSpeechServiceRequest,
    ): Promise<ChatSpeechServiceReply> => {
      if (value.type === "save")
        state = {
          revision: state.revision + 1,
          config: value.config,
          key: value.key ? "saved" : state.key,
          keyHint: value.key ? value.key.slice(-4) : state.keyHint,
        };
      if (value.type === "clear-key")
        state = {
          ...state,
          revision: state.revision + 1,
          key: "none",
          keyHint: null,
        };
      if (value.type === "remove")
        state = {
          revision: state.revision + 1,
          config: null,
          key: "none",
          keyHint: null,
        };
      return { ok: true, snapshot: state };
    },
  );
  bridge.chatSpeechService = request;
  return { bridge, request };
}
const field = (name: string) =>
  screen.getByLabelText(name, { exact: false }) as HTMLInputElement;

it("R194 renders nothing where the app has no service channel", () => {
  const bridge = createMockHertaBridge().bridge;
  delete bridge.chatSpeechService;
  const { container } = render(
    <HertaBridgeProvider bridge={bridge}>
      <ChatSpeechServiceSettings />
    </HertaBridgeProvider>,
  );
  expect(container).toBeEmptyDOMElement();
});

it("R194 saves the typed service once, clears the typed key and shows only its last characters", async () => {
  const f = fixture(),
    control = vi.fn();
  render(
    <HertaBridgeProvider bridge={f.bridge}>
      <ChatSpeechServiceSettings onControl={control} />
    </HertaBridgeProvider>,
  );
  await screen.findByText("未保存 API Key。本机服务不需要时可留空。");
  expect(f.request.mock.calls).toEqual([[{ type: "state" }]]);
  expect(document.querySelector("details")).toHaveClass("herta-fold");
  const save = screen.getByRole("button", { name: "保存服务" });
  expect(save).toBeDisabled();
  expect(control.mock.lastCall?.[0].dirty).toBe(false);
  fireEvent.change(field("服务地址"), {
    target: { value: " https://speech.example/v1/ " },
  });
  fireEvent.change(field("模型"), { target: { value: "tts-1" } });
  fireEvent.change(field("声音"), { target: { value: "alloy" } });
  fireEvent.change(field("API Key"), {
    target: { value: "sk-live-abcdef1234" },
  });
  expect(field("API Key")).toHaveAttribute("type", "password");
  expect(control.mock.lastCall?.[0].dirty).toBe(true);
  fireEvent.click(save);
  await screen.findByText("外部服务已保存。");
  expect(f.request).toHaveBeenLastCalledWith({
    type: "save",
    expectedRevision: 0,
    config: {
      baseURL: "https://speech.example/v1",
      model: "tts-1",
      voice: "alloy",
    },
    key: "sk-live-abcdef1234",
  });
  expect(field("API Key").value).toBe("");
  expect(
    screen.getByText("已保存 API Key（末四位 1234）；留空则不变。"),
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("sk-live");
  expect(control.mock.lastCall?.[0].dirty).toBe(false);
  // Changing the model alone keeps the saved key: no key is sent.
  fireEvent.change(field("模型"), { target: { value: "tts-1-hd" } });
  fireEvent.submit(save.closest("form")!);
  await waitFor(() =>
    expect(f.request).toHaveBeenLastCalledWith({
      type: "save",
      expectedRevision: 1,
      config: {
        baseURL: "https://speech.example/v1",
        model: "tts-1-hd",
        voice: "alloy",
      },
    }),
  );
});

it("R194 checks fields before asking main, keeps the draft when main refuses, and can discard it", async () => {
  const f = fixture(configured);
  render(
    <HertaBridgeProvider bridge={f.bridge}>
      <ChatSpeechServiceSettings />
    </HertaBridgeProvider>,
  );
  await waitFor(() =>
    expect(field("服务地址").value).toBe("https://speech.example/v1"),
  );
  fireEvent.change(field("服务地址"), {
    target: { value: "http://speech.example/v1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存服务" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /远程服务请使用 HTTPS/,
  );
  expect(f.request).toHaveBeenCalledTimes(1);
  f.request.mockResolvedValueOnce({
    ok: false,
    code: "invalid",
    message: "服务地址换了主机：请重新填写 API Key，或先清除已保存的密钥。",
    snapshot: configured,
  });
  fireEvent.change(field("服务地址"), {
    target: { value: "https://other.example/v1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存服务" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /重新填写 API Key/,
  );
  expect(field("服务地址").value).toBe("https://other.example/v1");
  fireEvent.click(
    screen.getByRole("button", { name: "重新读取并放弃本次修改" }),
  );
  await waitFor(() =>
    expect(field("服务地址").value).toBe("https://speech.example/v1"),
  );
  expect(f.request).toHaveBeenLastCalledWith({ type: "state" });
});

it("R194 clears the key and removes the service with the current revision", async () => {
  const f = fixture(configured);
  render(
    <HertaBridgeProvider bridge={f.bridge}>
      <ChatSpeechServiceSettings />
    </HertaBridgeProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "清除密钥" }));
  await screen.findByText("API Key 已清除。");
  expect(f.request).toHaveBeenLastCalledWith({
    type: "clear-key",
    expectedRevision: 1,
  });
  expect(screen.queryByRole("button", { name: "清除密钥" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "移除服务" }));
  await screen.findByText("外部服务已移除。");
  expect(f.request).toHaveBeenLastCalledWith({
    type: "remove",
    expectedRevision: 2,
  });
  expect(field("服务地址").value).toBe("");
  expect(screen.queryByRole("button", { name: "移除服务" })).toBeNull();
});

it("R194 the speech page names where a picked service sends the text, never picks it itself, and guards both forms", async () => {
  const f = fixture(configured),
    control = vi.fn();
  let value: ChatSpeechSnapshot = {
    settingsRevision: 1,
    settings: {
      enabled: false,
      voiceId: "",
      rate: 1.2,
      volume: 0.8,
      effect: "none",
    },
    voices: [
      {
        id: "external-service",
        label: "外部服务 · speech.example",
        remote: true,
      },
      { id: "herta-e72", label: "黑塔", available: false },
    ],
    availability: { available: true },
    job: null,
  };
  f.bridge.onChatSpeech =
    (_listener: (event: ChatSpeechEvent) => void) => () => {};
  f.bridge.chatSpeech = vi.fn(
    async (request: ChatSpeechRequest): Promise<ChatSpeechReply> => {
      if (request.type === "settings")
        value = { ...value, settingsRevision: 2, settings: request.value };
      return { ok: true, snapshot: value };
    },
  );
  render(
    <HertaBridgeProvider bridge={f.bridge}>
      <ChatSpeechSettings onControl={control} />
    </HertaBridgeProvider>,
  );
  const toggle = await screen.findByRole("switch", { name: "朗读黑塔回复" });
  await waitFor(() => expect(toggle).not.toBeDisabled());
  // Switching reading on picks a local voice even when the service is listed first and the local one has no model.
  fireEvent.click(toggle);
  expect(
    (screen.getByRole("combobox", { name: "音色" }) as HTMLSelectElement).value,
  ).toBe("herta-e72");
  expect(screen.queryByText(/逐句发送到这个服务/)).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "音色" }), {
    target: { value: "external-service" },
  });
  expect(
    screen.getByText(
      "选用“外部服务 · speech.example”时，要朗读的黑塔正文会逐句发送到这个服务；它出错时不会改用本机音色。",
    ),
  ).toBeInTheDocument();
  // An unsaved service edit counts for the page too; saving the page saves it first.
  await waitFor(() =>
    expect(field("服务地址").value).toBe("https://speech.example/v1"),
  );
  fireEvent.change(field("声音"), { target: { value: "nova" } });
  await waitFor(() => expect(control.mock.lastCall?.[0].dirty).toBe(true));
  expect(await control.mock.lastCall![0].save()).toBe(true);
  expect(f.request.mock.calls.map(([request]) => request.type)).toEqual([
    "state",
    "save",
  ]);
  expect(f.bridge.chatSpeech).toHaveBeenCalledWith({
    type: "settings",
    expectedRevision: 1,
    value: {
      enabled: true,
      voiceId: "external-service",
      rate: 1.2,
      volume: 0.8,
      effect: "none",
    },
  });
  expect(f.request.mock.invocationCallOrder[1]!).toBeLessThan(
    (
      f.bridge.chatSpeech as ReturnType<typeof vi.fn>
    ).mock.invocationCallOrder.at(-1)!,
  );
  expect(document.querySelectorAll("form")).toHaveLength(2);
});
