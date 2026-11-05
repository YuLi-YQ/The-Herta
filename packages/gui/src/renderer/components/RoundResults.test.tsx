import type { RoundFileContent, RoundSummary } from "@herta/app-server";
import { act, fireEvent, render as renderUI, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoundFileView, RoundReader, roundDiffRows } from "./RoundReader.js";
import { cleanToolText, RoundResults } from "./RoundResults.js";
import type { ReactElement, ReactNode } from "react";
import { HertaBridgeProvider } from "../context/HertaBridgeContext.js";
import { createMockHertaBridge } from "../ipc/mock-bridge.js";

function render(element: ReactElement) {
  const { bridge } = createMockHertaBridge();
  return renderUI(element, { wrapper: ({ children }: { children: ReactNode }) =>
    <HertaBridgeProvider bridge={bridge}>{children}</HertaBridgeProvider> });
}


const file: RoundFileContent = { roundId: "r", fileId: "f", path: "src/main.ts", before: "const old = 1;", after: "const next = 2;", diff: "--- before\n+++ after\n-const old = 1;\n+const next = 2;", sourceLabel: "本轮净变化" };
const round: RoundSummary = { schemaVersion: 1, id: "r", sessionId: "s", attemptIds: ["a"], recordStart: 0, startedAt: "2026-10-07T00:00:00Z", endedAt: "2026-10-07T00:01:03Z", durationMs: 63000, status: "completed", files: [{ id: "f", path: file.path, kind: "modified", added: 1, removed: 1, confidence: "tool" }], activities: [
  { id: "t1", attemptId: "a", kind: "command", title: "检查代码", status: "failed", durationMs: 1200, summary: "测试未通过", command: "node check.js", exitCode: 1, detail: "[stdout]\nchecked\n[stderr]\nSyntax error", files: [] },
  { id: "t2", attemptId: "a", kind: "edit", title: "修改代码", status: "succeeded", durationMs: 100, summary: "", files: [{ fileId: "f", path: file.path }] },
], metrics: { totalTokens: null, cacheHitRate: null, outputTokensPerSecond: null, contextUsed: null, contextWindow: null, partial: true }, limitations: [] };

afterEach(() => vi.useRealTimers());
/** Opens a fold the way a click on its summary does. */
function unfold(details: Element | null) {
  const element = details as HTMLDetailsElement;
  element.open = true;
  fireEvent(element, new Event("toggle"));
}
describe("round result evidence UI", () => {
  it("keeps completed turns with failed tools visibly mixed and filters without changing totals", () => {
    render(<RoundResults round={round} onRead={vi.fn()} loadFile={vi.fn()} />);
    expect(screen.getByText("已结束 · 有失败项")).toBeInTheDocument();
    expect(screen.getByText("用时 1分3秒")).toBeInTheDocument();
    unfold(document.querySelector(".round-process"));
    const line = document.querySelector(".round-process > summary") as HTMLElement;
    fireEvent.click(screen.getByRole("button", { name: "仅失败" }));
    const process = document.querySelector(".round-tools") as HTMLElement;
    expect(within(process).getByText("检查代码")).toBeInTheDocument();
    expect(within(process).queryByText("修改代码")).not.toBeInTheDocument();
    expect(line).toHaveTextContent("2 步");
    expect(line).toHaveTextContent("1 项失败");
    fireEvent.click(screen.getByRole("button", { name: "涉及文件" }));
    expect(within(process).getByText("修改代码")).toBeInTheDocument();
    expect(within(process).queryByText("检查代码")).not.toBeInTheDocument();
    expect(line).toHaveTextContent("2 步");
    expect(line).toHaveTextContent("1 项失败");
    // Unreported usage is left out rather than shown as "--" (R72).
    expect(screen.queryByText(/本轮用量/)).toBeNull();
  });
  it("ends a round in one fold line and its files card, with no second list of its tools (R163)", () => {
    render(<RoundResults round={round} onRead={vi.fn()} loadFile={vi.fn()} />);
    const process = document.querySelector(".round-process") as HTMLDetailsElement;
    expect(process).toHaveClass("herta-fold");
    expect(process.open).toBe(false);
    const line = process.querySelector("summary") as HTMLElement;
    for (const part of ["已结束 · 有失败项", "用时 1分3秒", "2 步", "1 项失败"])
      expect(line).toHaveTextContent(part);
    expect(screen.queryByText("查看过程")).toBeNull();
    expect(screen.queryByText("本轮任务结果")).toBeNull();
    expect(document.querySelector(".round-task-card")).toBeNull();
    const section = screen.getByLabelText("本轮结果");
    expect([...section.children].map((child) => child.className)).toEqual([
      "round-process herta-fold",
      "round-files-card",
    ]);
  });
  it("leaves an unknown round time out of the line instead of writing --", () => {
    render(<RoundResults round={{ ...round, status: "interrupted", durationMs: null }} onRead={vi.fn()} loadFile={vi.fn()} />);
    const line = document.querySelector(".round-process > summary") as HTMLElement;
    expect(line).toHaveTextContent("已中断");
    expect(line).not.toHaveTextContent("用时");
    expect(line).not.toHaveTextContent("--");
  });
  it("folds a tool's file links under its line and never makes an empty fold (R163)", () => {
    const read = vi.fn();
    const bare = { id: "t9", attemptId: "a", kind: "glob", title: "查找配置", status: "succeeded" as const, durationMs: 10, summary: "", files: [] };
    render(<RoundResults round={{ ...round, activities: [...round.activities, bare] }} onRead={read} loadFile={vi.fn(async () => null)} />);
    const rows = document.querySelectorAll(".round-tool");
    const edit = rows[1] as HTMLElement;
    expect(edit.querySelector("details")).toHaveClass("herta-fold");
    unfold(edit.querySelector("details"));
    fireEvent.click(within(edit).getByRole("button", { name: file.path }));
    expect(read).toHaveBeenCalledWith("r", "f", undefined);
    expect(screen.getByText("退出码 1", { exact: false })).toBeInTheDocument();
    // A failure keeps its reason in sight under its line, outside the fold.
    const failed = rows[0] as HTMLElement;
    expect(within(failed).getByText("测试未通过").parentElement).toBe(failed);
    // Nothing more to show: a plain line, not an empty fold.
    expect((rows[2] as HTMLElement).querySelector("details")).toBeNull();
    expect((rows[2] as HTMLElement).querySelector(".round-tool-static")).not.toBeNull();
  });
  it("does not let a slower hover result replace the current file, and Escape dismisses", async () => {
    vi.useFakeTimers();
    let resolveFirst!: (value: RoundFileContent) => void;
    const load = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; })).mockResolvedValueOnce({ ...file, fileId: "g", path: "second.ts" });
    render(<RoundResults round={{ ...round, activities: [], files: [...round.files, { ...round.files[0]!, id: "g", path: "second.ts" }] }} onRead={vi.fn()} loadFile={load} />);
    fireEvent.mouseEnter(screen.getByRole("button", { name: file.path }));
    await act(async () => { vi.advanceTimersByTime(350); });
    fireEvent.mouseEnter(screen.getByRole("button", { name: "second.ts" }));
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { resolveFirst(file); });
    expect(within(screen.getByLabelText("文件悬停预览")).getByText("second.ts")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByLabelText("文件悬停预览")).not.toBeInTheDocument();
  });
  it("does not display final file/task claims while waiting for input", () => {
    render(<RoundResults round={{ ...round, status: "waiting" }} onRead={vi.fn()} loadFile={vi.fn()} />);
    expect(screen.getByText("等待回复或审批")).toBeInTheDocument();
    expect(screen.queryByLabelText("本轮修改文件")).not.toBeInTheDocument();
    expect(screen.queryByText("本轮任务结果")).not.toBeInTheDocument();
  });
  it("renders command output as text and strips terminal controls", () => {
    expect(cleanToolText("\u001b[31mfailed\u001b[0m\u0007")).toBe("failed");
    render(<RoundResults round={{ ...round, activities: [{ ...round.activities[0]!, detail: '<script>alert(1)</script>\n<img src=x onerror=alert(1)>' }] }} onRead={vi.fn()} loadFile={vi.fn()} />);
    expect(document.querySelector(".round-tool-output script")).toBeNull();
    expect(document.querySelector(".round-tool-output img")).toBeNull();
    expect(screen.getByText(/<script>alert/)).toBeInTheDocument();
  });
});
describe("frozen file reader", () => {
  it("preserves deletion/addition roles including text beginning with diff header characters", () => {
    const rows = roundDiffRows("--- before\n+++ after\n---divider\n+++counter\n\\ 12 unchanged lines omitted\n last");
    expect(rows[0]).toMatchObject({ kind: "del", text: "--divider", oldLine: 1 });
    expect(rows[1]).toMatchObject({ kind: "add", text: "++counter", newLine: 1 });
    expect(rows[3]).toMatchObject({ oldLine: 14, newLine: 14 });
  });
  it("switches historical versions, highlights code, and never reads a live file", () => {
    render(<RoundReader content={file} loading={false} onClose={vi.fn()} />);
    expect(document.querySelector(".round-code-row.is-del")).toHaveTextContent("old");
    expect(document.querySelector(".round-code-row.is-add")).toHaveTextContent("next");
    expect(document.querySelector(".hljs-keyword")).toHaveTextContent("const");
    fireEvent.click(screen.getByRole("button", { name: "修改前全文" }));
    expect(screen.getByLabelText("只读代码")).toHaveTextContent("old");
    expect(screen.getByLabelText("只读代码")).not.toHaveTextContent("next");
    fireEvent.click(screen.getByRole("button", { name: "修改后全文" }));
    expect(screen.getByLabelText("只读代码")).toHaveTextContent("next");
  });
  it("supports deleted files and explains absent snapshots", () => {
    render(<RoundReader content={{ ...file, after: null, unavailable: "删除后无文件" }} loading={false} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "修改后全文" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "修改前全文" })).not.toBeDisabled();
    expect(screen.getByText("删除后无文件")).toBeInTheDocument();
  });
  it("says 只读 once in the pinned reader, and the hover preview still names its snapshot (R163)", () => {
    const { unmount } = render(<RoundReader content={file} loading={false} onClose={vi.fn()} />);
    const reader = screen.getByLabelText("文件阅读面板");
    expect(reader.textContent?.match(/只读/g)).toHaveLength(1);
    expect(within(reader).getByText("本轮净变化 · 只读")).toBeInTheDocument();
    expect(within(reader).getByRole("button", { name: "关闭文件阅读" })).toHaveClass("herta-topbar-icon");
    unmount();
    render(<RoundFileView content={file} preview />);
    expect(screen.getByText("本轮净变化 · 只读")).toBeInTheDocument();
  });
});
it("opens the target page and highlights a search line, including another hit in the same file",()=>{
 const content={...file,sourceLabel:"当次搜索后的文件快照（读取视图）",after:Array.from({length:400},(_,i)=>`const value${i+1} = ${i+1};`).join("\n"),targetLine:250};
 const {rerender}=render(<RoundReader content={content} loading={false} onClose={vi.fn()}/>);
 expect(screen.getByText("定位至第 250 行")).toBeInTheDocument();
 expect(document.querySelector('.is-target-line')?.textContent).toContain("value250");
 expect(screen.getByText(/2 \/ 3/)).toBeInTheDocument();
 rerender(<RoundReader content={{...content,targetLine:390}} loading={false} onClose={vi.fn()}/>);
 expect(document.querySelector('.is-target-line')?.textContent).toContain("value390");
 expect(screen.getByText(/3 \/ 3/)).toBeInTheDocument();
});

it("passes the clicked search hit line separately from its shared snapshot id",()=>{
 const read=vi.fn();
 render(<RoundResults round={{...round,activities:[{...round.activities[1]!,kind:"search_text",files:[{fileId:"f",path:file.path,line:250},{fileId:"f",path:file.path,line:390}]}]}} onRead={read} loadFile={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:`${file.path} · 第 390 行`}));
 expect(read).toHaveBeenCalledWith("r","f",390);
});

it("hides empty task results and routine execution disclaimers", () => {
 render(<RoundResults round={{...round,activities:[],files:[],limitations:[]}} onRead={vi.fn()} loadFile={vi.fn()} />);
 expect(screen.queryByText("本轮任务结果")).not.toBeInTheDocument();
 expect(screen.queryByText("本轮没有可核验的工具工作项。")).not.toBeInTheDocument();
 expect(screen.queryByText(/执行成功不代表/)).not.toBeInTheDocument();
});

it.each(["cancelled", "interrupted"] as const)("preserves changed files for review after %s without claiming completion", status => {
 const read = vi.fn();
 render(<RoundResults round={{...round,status,activities:[{...round.activities[1]!,status:status === "cancelled" ? "cancelled" : "unknown"}]}} onRead={read} loadFile={vi.fn()}/>);
 expect(screen.queryByText("已完成")).not.toBeInTheDocument();
 expect(screen.getByLabelText("本轮修改文件")).toBeInTheDocument();
 const files=screen.getByLabelText("本轮修改文件");
 fireEvent.click(within(files).getByRole("button",{name:file.path}));
 expect(read).toHaveBeenCalledWith("r","f",undefined);
 const process=document.querySelector(".round-tools") as HTMLElement;
 expect(within(process).getByText(status === "cancelled" ? "已取消" : "结果未确认")).toBeInTheDocument();
 expect(within(process).queryByText("执行成功")).not.toBeInTheDocument();
});

it("drops a bare 'denied' summary that only repeats the refused state (R45)", () => {
 const refused = { id: "t3", attemptId: "a", kind: "run_command", title: "node -e console.log(1+1)", status: "denied" as const, durationMs: null, summary: "denied", command: "node -e console.log(1+1)", files: [] };
 const failed = { ...round.activities[0]!, id: "t4", summary: "denied by project rule" };
 render(<RoundResults round={{...round,activities:[refused,failed]}} onRead={vi.fn()} loadFile={vi.fn()} />);
 unfold(document.querySelector(".round-process"));
 const process = document.querySelector(".round-tools") as HTMLElement;
 expect(within(process).getAllByText("node -e console.log(1+1)").length).toBeGreaterThan(0);
 expect(within(process).queryByText("denied")).not.toBeInTheDocument();
 expect(within(process).getByText("denied by project rule")).toBeInTheDocument();
});
describe("round result wording (R72)", () => {
  const legacy = "仅扫描工作区内文本；依赖、构建、内部及凭据目录、符号链接不纳入；期间观测变化归属不确定";
  it("keeps the scan's fixed scope out of an older round's limitations and offers it beside the files line", () => {
    render(<RoundResults round={{ ...round, files: [], limitations: [legacy] }} onRead={vi.fn()} loadFile={vi.fn()} />);
    expect(screen.queryByText(/记录限制/)).toBeNull();
    expect(screen.queryByText(/未记录到可确认的文件变更/)).toBeNull();
    expect(screen.getByText("本轮未修改文件")).toHaveAttribute("title", expect.stringContaining("只统计工作区内的文本文件"));
  });
  it("still lists a real limitation and points to it", () => {
    render(<RoundResults round={{ ...round, files: [], limitations: [legacy, "部分目录不可读，扫描不完整"] }} onRead={vi.fn()} loadFile={vi.fn()} />);
    expect(screen.getByText("记录限制 · 1")).toBeInTheDocument();
    expect(screen.getByText("未记录到可确认的文件变更，见下方记录限制。")).toBeInTheDocument();
  });
  it("shows the round's usage once the service reports it", () => {
    render(<RoundResults round={{ ...round, metrics: { ...round.metrics, totalTokens: 1234 } }} onRead={vi.fn()} loadFile={vi.fn()} />);
    expect(screen.getByText(/本轮用量 1,234 tokens · 记录不完整/)).toBeInTheDocument();
    // R163: inside the process, beside the filters, not a line of its own.
    expect(screen.getByText(/本轮用量/).closest(".round-filters")).not.toBeNull();
  });
});
