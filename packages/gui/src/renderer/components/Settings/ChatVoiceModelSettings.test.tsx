import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatVoiceModelReply, ChatVoiceModelRequest, ChatVoiceModelSnapshot } from "../../../shared/chat-voice-model.js";
import { HertaBridgeProvider } from "../../context/HertaBridgeContext.js";
import { createMockHertaBridge } from "../../ipc/mock-bridge.js";
import { ChatVoiceModelSettings } from "./ChatVoiceModelSettings.js";

afterEach(cleanup);
const base: ChatVoiceModelSnapshot = { revision: 0, phase: "absent", receivedBytes: 0, totalBytes: 76_255_506, unpackedBytes: 115_897_197,
  source: "none", userInstalled: false, builtInInstalled: false, runtimeAvailable: false };
const reply = (snapshot: ChatVoiceModelSnapshot): ChatVoiceModelReply => ({ ok: true, snapshot });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture(initial: ChatVoiceModelSnapshot = base) {
  const bridge = createMockHertaBridge().bridge;
  let listener: ((snapshot: ChatVoiceModelSnapshot) => void) | null = null;
  const stop = vi.fn();
  bridge.onChatVoiceModel = (cb) => { listener = cb; return stop; };
  const request = vi.fn<(value: ChatVoiceModelRequest) => Promise<ChatVoiceModelReply>>(async () => reply(initial));
  bridge.chatVoiceModel = request;
  return { bridge, request, stop, emit: (snapshot: ChatVoiceModelSnapshot) => act(() => { listener?.(snapshot); }) };
}
function show(f: ReturnType<typeof fixture>) { return render(<HertaBridgeProvider bridge={f.bridge}><ChatVoiceModelSettings /></HertaBridgeProvider>); }

it("R183 reads the fixed pack state without downloading and sends only named actions", async () => {
  const f = fixture(); show(f);
  await screen.findByRole("button", { name: "下载音色" });
  expect(f.request.mock.calls).toEqual([[{ type: "state" }]]);
  expect(screen.queryByRole("button", { name: "移除用户副本" })).toBeNull();
  f.request.mockResolvedValue(reply({ ...base, revision: 1, phase: "ready", source: "user", userInstalled: true }));
  fireEvent.click(screen.getByRole("button", { name: "下载音色" }));
  await screen.findByRole("button", { name: "移除用户副本" });
  expect(f.request).toHaveBeenLastCalledWith({ type: "download" });
  expect(screen.getByText("音色已就绪；当前构建未包含语音运行组件。")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "下载音色" })).toBeNull();
  expect(document.querySelector("details")).toHaveClass("herta-fold");
});

it("R183 imports a user copy and removal reveals the preserved built-in source", async () => {
  const builtIn = { ...base, source: "built-in" as const, phase: "ready" as const, builtInInstalled: true, runtimeAvailable: true };
  const f = fixture(builtIn); show(f);
  await screen.findByText("由当前应用提供");
  expect(screen.queryByRole("button", { name: "移除用户副本" })).toBeNull();
  expect(screen.queryByRole("button", { name: "下载音色" })).toBeNull();
  f.request.mockResolvedValue(reply({ ...builtIn, revision: 1, source: "user", userInstalled: true }));
  fireEvent.click(screen.getByRole("button", { name: "导入归档" }));
  await screen.findByRole("button", { name: "移除用户副本" });
  expect(f.request).toHaveBeenLastCalledWith({ type: "import" });
  f.request.mockResolvedValue(reply({ ...builtIn, revision: 2 }));
  fireEvent.click(screen.getByRole("button", { name: "移除用户副本" }));
  await screen.findByText("由当前应用提供");
  expect(f.request).toHaveBeenLastCalledWith({ type: "remove" });
  expect(screen.queryByRole("button", { name: "移除用户副本" })).toBeNull();
  expect(screen.queryByText(/未包含语音运行组件/)).toBeNull();
});

it("R183 progress disables new mutations, permits cancellation and ignores the old download reply", async () => {
  const f = fixture(); show(f); await screen.findByRole("button", { name: "下载音色" });
  const downloading = deferred<ChatVoiceModelReply>();
  f.request.mockImplementation(value => value.type === "download" ? downloading.promise : Promise.resolve(reply({ ...base, revision: 3, error: "cancelled" })));
  fireEvent.click(screen.getByRole("button", { name: "下载音色" }));
  f.emit({ ...base, revision: 2, phase: "downloading", operation: "download", receivedBytes: 38_127_753 });
  expect(screen.getByRole("progressbar", { name: "黑塔音色获取进度" })).toHaveAttribute("value", "50");
  expect(screen.queryByRole("button", { name: "导入归档" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await screen.findByText("已取消。");
  await act(async () => { downloading.resolve(reply({ ...base, revision: 1, phase: "ready", source: "user", userInstalled: true })); });
  expect(screen.getByRole("button", { name: "下载音色" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "移除用户副本" })).toBeNull();
});

it("R183 subscribes before state, so newer startup events beat an old initial response", async () => {
  const f = fixture(), initial = deferred<ChatVoiceModelReply>();
  f.request.mockReturnValue(initial.promise); show(f);
  f.emit({ ...base, revision: 5, phase: "ready", source: "user", userInstalled: true });
  await act(async () => { initial.resolve(reply({ ...base, revision: 1 })); });
  expect(screen.getByText("使用已取得的用户副本")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "下载音色" })).toBeNull();
  f.emit({ ...base, revision: 4, phase: "failed", error: "hash" });
  expect(screen.queryByText(/归档校验未通过/)).toBeNull();
});

it("R183 shows retained-model failure honestly, supports retry, and handles a cancelled picker", async () => {
  const f = fixture({ ...base, phase: "failed", error: "hash" }); show(f);
  await screen.findByText("归档校验未通过，请重新取得指定版本。");
  expect(screen.getByRole("button", { name: "重试下载" })).toBeInTheDocument();
  f.request.mockResolvedValue({ ok: true, snapshot: { ...base, phase: "failed", error: "hash" }, pickerCancelled: true });
  fireEvent.click(screen.getByRole("button", { name: "导入归档" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "导入归档" })).not.toBeDisabled());
  expect(screen.queryByText(/操作未完成/)).toBeNull();
  f.emit({ ...base, revision: 2, phase: "ready", source: "user", userInstalled: true, error: "disk" });
  expect(screen.getByText("使用已取得的用户副本")).toBeInTheDocument();
  expect(screen.getByText(/文件未能保存/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "移除用户副本" })).toBeInTheDocument();
});

it("R183 invocation failure offers a state retry and a later success clears only that error", async () => {
  const f = fixture(); f.request.mockRejectedValueOnce(new Error("closed")); show(f);
  await screen.findByText("音色状态暂不可用，请重试。");
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await screen.findByRole("button", { name: "下载音色" });
  expect(screen.queryByRole("alert")).toBeNull();
  f.request.mockRejectedValueOnce(new Error("closed"));
  fireEvent.click(screen.getByRole("button", { name: "导入归档" }));
  await screen.findByText("操作未完成，请重新读取状态后重试。");
  expect(screen.getByRole("button", { name: "重新读取" })).toBeInTheDocument();
});

it("R183 disconnects on unmount and old operations cannot write into a new bridge instance", async () => {
  const old = fixture(), newer = fixture({ ...base, revision: 1, phase: "ready", source: "built-in", builtInInstalled: true });
  const screenView = show(old); await screen.findByRole("button", { name: "下载音色" });
  const pending = deferred<ChatVoiceModelReply>(); old.request.mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: "下载音色" }));
  screenView.rerender(<HertaBridgeProvider bridge={newer.bridge}><ChatVoiceModelSettings /></HertaBridgeProvider>);
  await screen.findByText("由当前应用提供");
  await act(async () => { pending.resolve({ ok: false, message: "old error", snapshot: { ...base, revision: 20 } }); });
  expect(screen.queryByText("old error")).toBeNull();
  expect(screen.getByText("由当前应用提供")).toBeInTheDocument();
  expect(old.stop).toHaveBeenCalledOnce();
  screenView.unmount(); expect(newer.stop).toHaveBeenCalledOnce();
});
