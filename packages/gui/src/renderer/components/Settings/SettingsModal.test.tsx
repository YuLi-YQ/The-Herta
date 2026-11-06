import { fireEvent, screen, waitFor } from "@testing-library/react";
import { gsap } from "gsap";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HertaBridgeProvider } from "../../context/HertaBridgeContext.js";
import { renderWithLocale } from "../../i18n/test-util.js";
import { createMockHertaBridge } from "../../ipc/mock-bridge.js";
import { SettingsModal } from "./SettingsModal.js";

function wrap(open: boolean, close = vi.fn(), initialSection?: "connections") {
  return (
    <HertaBridgeProvider bridge={createMockHertaBridge().bridge}>
      <SettingsModal open={open} onClose={close} {...(initialSection ? { initialSection } : {})} />
    </HertaBridgeProvider>
  );
}
afterEach(() => { localStorage.removeItem("the-herta.motion.v1"); vi.restoreAllMocks(); });

describe("The Herta settings navigation", () => {
  it("is absent when closed", () => {
    renderWithLocale(wrap(false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("opens focused and exposes only the shipped sections", async () => {
    renderWithLocale(wrap(true));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("The Herta 设置");
    expect(document.activeElement).toBe(dialog);
    for (const name of ["连接与模型", "外观", "聊天存储", "插件", "快捷键", "关于"])
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    // R164: 工作区 had no control; its permission sentence is in the composer.
    for (const name of ["工作区", "DeepSeek", "Coprocessor", "Voice", "Dream", "Update"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    await screen.findByText(/还没有连接/);
  });
  it("Escape closes a clean dialog; window controls are not outside clicks", async () => {
    const close = vi.fn();
    renderWithLocale(wrap(true, close));
    await screen.findByText(/还没有连接/);
    const controls = document.createElement("div");
    controls.className = "window-controls";
    document.body.append(controls);
    fireEvent.mouseDown(controls);
    expect(close).not.toHaveBeenCalled();
    controls.remove();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
  });
  it("an IME's Escape only cancels the candidate (R44)", async () => {
    const close = vi.fn();
    renderWithLocale(wrap(true, close));
    await screen.findByText(/还没有连接/);
    fireEvent.keyDown(document, { key: "Escape", isComposing: true });
    fireEvent.keyDown(document, { key: "Escape", keyCode: 229 });
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
  });
  it("traps reverse Tab at the modal and forward Tab at the last enabled control", async () => {
    renderWithLocale(wrap(true));
    await screen.findByText(/还没有连接/);
    const dialog = screen.getByRole("dialog");
    const buttons = [
      ...dialog.querySelectorAll<HTMLButtonElement>("button"),
    ].filter((b) => !b.disabled);
    const last = buttons.at(-1)!;
    dialog.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(buttons[0]);
  });
  it("generic reopening remembers the last page and explicit connection entries still go there", async () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const { rerender } = renderWithLocale(wrap(true));
    await screen.findByText(/还没有连接/);
    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    rerender(wrap(false));
    expect(document.activeElement).toBe(trigger);
    rerender(wrap(true));
    await waitFor(() => expect(screen.getByRole("heading", { name: "关于" })).toBeInTheDocument());
    rerender(wrap(false));
    rerender(wrap(true, vi.fn(), "connections"));
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "连接与模型" }),
      ).toBeInTheDocument(),
    );
    trigger.remove();
  });
  it("a new entry intention cannot replace an already open settings page", async () => {
    const {rerender}=renderWithLocale(wrap(true));
    await screen.findByText(/还没有连接/);
    fireEvent.click(screen.getByRole("button",{name:"关于"}));
    rerender(wrap(true,vi.fn(),"connections"));
    expect(screen.getByRole("heading",{name:"关于"})).toBeInTheDocument();
  });
});


it.each(["off", "reduced"])("closes without an invisible exit overlay when motion is %s", async (mode) => {
  if (mode === "off") localStorage.setItem("the-herta.motion.v1", "off");
  else vi.spyOn(window, "matchMedia").mockImplementation(query => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList);
  const { rerender } = renderWithLocale(wrap(true));
  await screen.findByText(/还没有连接/);
  rerender(wrap(false));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector(".settings-backdrop")).toBeNull();
  localStorage.removeItem("the-herta.motion.v1");
  vi.restoreAllMocks();
});

it("returns focus to the current settings entry when the original trigger disappears", async () => {
  const original = document.createElement("button");
  const fallback = document.createElement("button");
  fallback.className = "herta-settings-button";
  document.body.append(original, fallback);
  original.focus();
  const { rerender } = renderWithLocale(wrap(true));
  await screen.findByText(/还没有连接/);
  original.remove();
  rerender(wrap(false));
  expect(fallback).toHaveFocus();
  fallback.remove();
});

it("has the chat's storage page and shows the version on About (R161)", async () => {
  const chat = { revision: 1, activeId: null, chats: [], contextStart: 0, contextNote: "", contextCharacters: 0, messages: [], busy: false, error: null };
  const usage = { checkedAt: "2026-11-05T00:00:00.000Z", historyBytes: 2048, historyLimitBytes: 64 * 1048576, images: { bytes: 0, files: 0, limitBytes: 256 * 1048576 } };
  const bridge = {
    ...createMockHertaBridge().bridge,
    getHertaChat: vi.fn(async () => chat),
    manageHertaChat: vi.fn(async () => ({ ...chat, revision: 2, storage: usage })),
  };
  renderWithLocale(
    <HertaBridgeProvider bridge={bridge}>
      <SettingsModal open onClose={vi.fn()} appVersion="0.8.10" />
    </HertaBridgeProvider>,
  );
  await screen.findByText(/还没有连接/);
  fireEvent.click(screen.getByRole("button", { name: "聊天存储" }));
  expect(await screen.findByRole("heading", { name: "聊天存储" })).toBeInTheDocument();
  await screen.findByText(/2\.0 KiB \/ 64\.00 MiB/);
  expect(bridge.manageHertaChat).toHaveBeenCalledWith({ type: "storage" });
  fireEvent.click(screen.getByRole("button", { name: "关于" }));
  expect(await screen.findByText("版本 0.8.10")).toBeInTheDocument();
});

it("lists the shortcuts as a table and keeps About to rows (R164)", async () => {
  renderWithLocale(
    <HertaBridgeProvider bridge={createMockHertaBridge().bridge}>
      <SettingsModal open onClose={vi.fn()} appVersion="0.8.10" />
    </HertaBridgeProvider>,
  );
  await screen.findByText(/还没有连接/);
  fireEvent.click(screen.getByRole("button", { name: "快捷键" }));
  const table = await screen.findByRole("table");
  const rows = Array.from(table.querySelectorAll("tr")).map((row) =>
    Array.from(row.children).map((cell) => cell.textContent),
  );
  expect(rows).toEqual([
    ["两区通用"],
    ["Ctrl+,", "打开设置"],
    ["Escape", "关闭设置并返回"],
    ["Ctrl+Enter", "发送"],
    ["Enter", "换行"],
    ["工作台"],
    ["Ctrl+N", "新建任务"],
    ["Ctrl+O", "打开项目文件夹"],
    ["Ctrl+L", "聚焦输入框"],
    ["Ctrl+Shift+E", "收起或展开导航"],
  ]);
  expect(screen.getByRole("rowheader", { name: "Ctrl+Shift+E" })).toBeInTheDocument();
  expect(screen.getByText(/中文输入法组字时/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "关于" }));
  expect(await screen.findByText("版本 0.8.10")).toBeInTheDocument();
  expect(screen.getByText("个人二次创作桌面编程助手")).toBeInTheDocument();
  expect(screen.getByText("本机的 HertaAtelier 目录")).toBeInTheDocument();
  expect(screen.getByText("二次创作素材")).toBeInTheDocument();
  // The longer description is the first row's "?", not a paragraph.
  expect(screen.getByRole("button", { name: "说明：The Herta" })).toHaveAccessibleDescription(/与黑塔聊天是独立的对话空间/);
  expect(document.querySelectorAll(".settings-content > p")).toHaveLength(0);
});

it("fades the pane in when a section is picked, but not on opening (R73)", async () => {
  document.documentElement.dataset.appearance = "observatory";
  document.documentElement.dataset.motion = "system";
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("no-preference"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const from = vi.spyOn(gsap, "from");
  try {
    renderWithLocale(wrap(true));
    await screen.findByText(/还没有连接/);
    const pane = document.querySelector(".settings-content");
    expect(from.mock.calls.filter(([target]) => target === pane)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "关于" }));
    await screen.findByText(/HertaAtelier/);
    expect(from.mock.calls.filter(([target]) => target === pane)).toHaveLength(1);
    expect(from.mock.calls.find(([target]) => target === pane)?.[1]).toMatchObject({ opacity: 0 });
  } finally {
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.appearance;
    delete document.documentElement.dataset.motion;
  }
});
