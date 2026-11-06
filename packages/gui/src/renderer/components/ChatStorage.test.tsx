import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ChatStorage, ChatStorageSection } from "./ChatStorage.js";
import type { ChatStorageUsage, HertaChatSnapshot } from "../../shared/herta-chat.js";
const mock = vi.hoisted(() => ({ bridge: { getHertaChat: vi.fn(), manageHertaChat: vi.fn() } }));
vi.mock("../context/HertaBridgeContext.js", () => ({ useHertaBridge: () => ({ bridge: mock.bridge }) }));
beforeEach(() => vi.resetAllMocks());
const usage = (complete = true): ChatStorageUsage => ({
  checkedAt: "2026-10-20T00:00:00.000Z", historyBytes: 1000, historyLimitBytes: 64 * 1048576,
  images: { bytes: 5000, files: 3, limitBytes: 256 * 1048576 },
  audit: { complete, current: 1, backupOnly: 0, unreferenced: 2, unreferencedBytes: 4000, missing: 0, checkedBackups: 1 },
  quarantine: [{ id: "20261020T000000-0a1b2c3d", at: "2026-10-20T00:00:00Z", files: 4, bytes: 2048 }],
});
it("previews, then isolates with the preview token and rescans; permanent deletion needs a second confirmation", async () => {
  const onCleanup = vi.fn(async () => null), onRefresh = vi.fn(async () => true);
  const { rerender } = render(<ChatStorage usage={usage()} busy={false} onRefresh={onRefresh} onCleanup={onCleanup} />);
  fireEvent.click(screen.getByText("预览可清理图片"));
  await waitFor(() => expect(onCleanup).toHaveBeenCalledWith({ type: "image-preview" }));
  expect(onRefresh).not.toHaveBeenCalled();
  rerender(<ChatStorage usage={usage()} cleanup={{ preview: { token: "t1", files: 2, bytes: 4000, expiresAt: "x" } }} busy={false} onRefresh={onRefresh} onCleanup={onCleanup} />);
  expect(screen.getByText(/将移入隔离区：2 张/)).toBeTruthy();
  fireEvent.click(screen.getByText("移入隔离区"));
  await waitFor(() => expect(onCleanup).toHaveBeenCalledWith({ type: "image-isolate", token: "t1" }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalled());
  fireEvent.click(screen.getByText("永久删除"));
  expect(onCleanup).not.toHaveBeenCalledWith(expect.objectContaining({ type: "image-discard" }));
  fireEvent.click(screen.getByText("确认永久删除"));
  await waitFor(() => expect(onCleanup).toHaveBeenCalledWith({ type: "image-discard", id: "20261020T000000-0a1b2c3d" }));
  fireEvent.click(screen.getByText("恢复"));
  await waitFor(() => expect(onCleanup).toHaveBeenCalledWith({ type: "image-restore", id: "20261020T000000-0a1b2c3d" }));
});
it("says how many library entries are not image files while the quarantine stays usable", () => {
  const withFolder = { ...usage(false), images: { ...usage().images, others: 2 } };
  const { rerender } = render(<ChatStorage usage={withFolder} busy={false} onRefresh={async () => true} onCleanup={async () => null} />);
  expect(screen.getByText(/另有 2 个项目不是图片文件/)).toBeTruthy();
  expect(screen.queryByText("预览可清理图片")).toBeNull();
  expect(screen.getByText("恢复")).toBeTruthy();
  rerender(<ChatStorage usage={usage()} busy={false} onRefresh={async () => true} onCleanup={async () => null} />);
  expect(screen.queryByText(/不是图片文件/)).toBeNull();
});
it("explains a library location that is not a plain folder instead of counting nothing", () => {
  const invalid = { ...usage(false), images: { bytes: 0, files: 0, limitBytes: 256 * 1048576, invalid: true as const } };
  render(<ChatStorage usage={invalid} busy={false} onRefresh={async () => true} onCleanup={async () => null} />);
  expect(screen.getByText(/不是普通文件夹/).getAttribute("role")).toBe("alert");
  expect(screen.queryByText(/图片库保存了/)).toBeNull();
  expect(screen.getByText("恢复")).toBeTruthy();
});
it("offers no cleanup when the audit is incomplete and shows cleanup errors inside the panel", async () => {
  const onCleanup = vi.fn(async () => "清理预览已过期，请重新预览。");
  const { rerender } = render(<ChatStorage usage={usage(false)} busy={false} onRefresh={async () => true} onCleanup={onCleanup} />);
  expect(screen.queryByText("预览可清理图片")).toBeNull();
  rerender(<ChatStorage usage={usage()} busy={false} onRefresh={async () => true} onCleanup={onCleanup} />);
  fireEvent.click(screen.getByText("预览可清理图片"));
  await waitFor(() => expect(screen.getByText("清理预览已过期，请重新预览。")).toBeTruthy());
});

// R161: the same panel as a Settings page, reading the chat through the bridge.
const snapshot = (over: Partial<HertaChatSnapshot> = {}) =>
  ({ revision: 1, activeId: null, chats: [], contextStart: 0, contextNote: "", contextCharacters: 0, messages: [], busy: false, error: null, ...over }) as unknown as HertaChatSnapshot;
it("reads the usage when the page opens, but only once the chat is idle, and says why it waits", async () => {
  vi.useFakeTimers();
  try {
    let current = snapshot({ busy: true });
    mock.bridge.getHertaChat.mockImplementation(async () => current);
    mock.bridge.manageHertaChat.mockImplementation(async () => snapshot({ revision: 3, storage: usage() }));
    render(<ChatStorageSection />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("正在回复，结束后可以刷新或整理。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "刷新用量" })).toBeDisabled();
    expect(mock.bridge.manageHertaChat).not.toHaveBeenCalled();
    current = snapshot({ revision: 2 });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(mock.bridge.manageHertaChat).toHaveBeenCalledTimes(1);
    expect(mock.bridge.manageHertaChat).toHaveBeenCalledWith({ type: "storage" });
    await act(() => vi.advanceTimersByTimeAsync(3000));
    // The older poll answers (revision 2) never hide the newer usage (revision 3).
    expect(screen.getByText(/图片库保存了 3 个独立图片文件/)).toBeTruthy();
    expect(screen.queryByText("正在回复，结束后可以刷新或整理。")).toBeNull();
    expect(mock.bridge.manageHertaChat).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
it("shows a failed read without its private reason, and reads again on retry", async () => {
  mock.bridge.getHertaChat.mockResolvedValue(snapshot());
  mock.bridge.manageHertaChat
    .mockRejectedValueOnce(new Error("private storage path"))
    .mockResolvedValue(snapshot({ revision: 2, storage: usage() }));
  render(<ChatStorageSection />);
  await screen.findByText("暂时无法读取用量，请稍后刷新。");
  expect(screen.queryByText(/private storage path/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "刷新用量" }));
  await waitFor(() => expect(screen.queryByText("暂时无法读取用量，请稍后刷新。")).toBeNull());
  expect(screen.getByText(/图片库保存了 3 个独立图片文件/)).toBeTruthy();
});
it("does not start a second read when the page is left and opened again during one", async () => {
  let finish!: (value: HertaChatSnapshot) => void;
  mock.bridge.getHertaChat.mockResolvedValue(snapshot());
  mock.bridge.manageHertaChat.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const first = render(<ChatStorageSection />);
  await waitFor(() => expect(mock.bridge.manageHertaChat).toHaveBeenCalledTimes(1));
  first.unmount();
  render(<ChatStorageSection />);
  await screen.findByRole("button", { name: "刷新中…" });
  expect(mock.bridge.manageHertaChat).toHaveBeenCalledTimes(1);
  await act(async () => finish(snapshot({ revision: 5, storage: usage() })));
  await waitFor(() => expect(screen.getByRole("button", { name: "刷新用量" })).not.toBeDisabled());
  // The reopened page waited on the same read and shows its answer.
  expect(screen.getByText(/图片库保存了 3 个独立图片文件/)).toBeTruthy();
  expect(mock.bridge.manageHertaChat).toHaveBeenCalledTimes(1);
});
it("sends image cleanup to the host and shows the host's refusal in the page", async () => {
  mock.bridge.getHertaChat.mockResolvedValue(snapshot({ storage: usage() }));
  mock.bridge.manageHertaChat.mockImplementation(async (action: { type: string }) => {
    if (action.type === "image-preview") throw new Error("Error invoking remote method: Error: 请等待回复结束或先停止，再管理聊天。");
    return snapshot({ revision: 2, storage: usage() });
  });
  render(<ChatStorageSection />);
  await waitFor(() => expect(screen.getByText("预览可清理图片")).not.toBeDisabled());
  fireEvent.click(screen.getByText("预览可清理图片"));
  await screen.findByText("请等待回复结束或先停止，再管理聊天。");
  expect(mock.bridge.manageHertaChat).toHaveBeenCalledWith({ type: "image-preview" });
});
it("says so when the chat cannot be read at all", async () => {
  mock.bridge.getHertaChat.mockRejectedValue(new Error("no chat"));
  render(<ChatStorageSection />);
  expect((await screen.findByText("聊天记录暂不可用，无法读取存储空间。")).getAttribute("role")).toBe("alert");
  expect(mock.bridge.manageHertaChat).not.toHaveBeenCalled();
});
it("is card rows like the other Settings pages: explanations behind a row's ?, safety notes on the page (R165)", () => {
  const { container } = render(<ChatStorage usage={usage()} busy={false} onRefresh={async () => true} onCleanup={async () => null} />);
  const titles = [...container.querySelectorAll(".settings-row-title")].map((p) => p.firstChild?.textContent);
  // The four rows, then one per quarantine batch (titled by its local time).
  expect(titles.slice(0, 4)).toEqual(["聊天记录", "图片库", "统计时间", "图片引用检查"]);
  expect(titles).toHaveLength(5);
  expect(screen.getByRole("progressbar", { name: "聊天记录用量" })).toBeTruthy();
  // The scope sentence and the image count are the "?" text, not page paragraphs.
  const scope = screen.getByRole("button", { name: "说明：统计时间" });
  expect(scope).toHaveAccessibleDescription(/不含记忆和备份/);
  expect(screen.getByRole("button", { name: "说明：图片库" })).toHaveAccessibleDescription(/图片库保存了 3 个独立图片文件/);
  expect(screen.getByRole("button", { name: "说明：图片引用检查" })).toHaveAccessibleDescription(/已检查 1 份相邻自动备份/);
  // What decides an action stays visible: the count to clean and the quarantine's restore.
  expect(screen.getByText(/未找到引用：2 张/).closest(".settings-hint-bubble")).toBeNull();
  expect(screen.getByRole("button", { name: "恢复" })).toBeTruthy();
  expect(screen.getByText("隔离区")).toBeTruthy();
});
