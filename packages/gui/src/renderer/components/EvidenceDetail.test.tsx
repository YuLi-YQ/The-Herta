// @vitest-environment jsdom
import type { RecoverySummary } from "@herta/core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { EvidenceDetail, RecordFold } from "./EvidenceDetail.js";

it("draws a record row with evidence as one fold line: label, text, time (R163)", () => {
  const { container } = render(
    <RecordFold
      label="差分协处理器"
      text="↳ 退出 1 · 0 行"
      at="2026-11-05T12:00:00.000Z"
      evidence="↳ 输出:\nSyntaxError"
    />,
  );
  const fold = container.querySelector("details")!;
  expect(fold).toHaveClass("herta-fold", "herta-record-fold");
  expect(fold.open).toBe(false);
  const line = fold.querySelector("summary")!;
  expect(within(line).getByText("差分协处理器")).toHaveClass(
    "herta-fold-label",
  );
  expect(within(line).getByText("↳ 退出 1 · 0 行")).toHaveClass(
    "herta-fold-text",
  );
  expect(line.querySelector("time")).not.toBeNull();
  expect(container.querySelector("pre")).toBeNull();
  fold.open = true;
  fireEvent(fold, new Event("toggle"));
  expect(container.querySelector("pre")).toHaveTextContent("SyntaxError");
});

it("folds a resume's facts under a counted line, opens it when a step needs a look, and keeps a damaged record out of the fold (R163)", () => {
  const facts = (phase: "new" | "uncertain"): RecoverySummary => ({
    version: 1,
    runId: "run",
    state: "completed",
    steps: [
      {
        callId: "a",
        tool: "write_new_file",
        phase,
        outcome: phase === "new" ? "succeeded" : "unknown",
        summary: "工具记录",
      },
    ],
  });
  const settled = render(
    <RecordFold
      label="系统"
      text="恢复执行事实（由持久化工具记录生成）"
      evidence="{}"
      recovery={facts("new")}
    />,
  );
  const fold = settled.container.querySelector("details")!;
  expect(fold.open).toBe(false);
  expect(fold.querySelector("summary")).toHaveTextContent("恢复执行事实");
  expect(fold.querySelector("summary")).toHaveTextContent("本次新增 1");
  settled.unmount();
  const uncertain = render(
    <RecordFold
      label="系统"
      text="恢复执行事实"
      evidence="{}"
      recovery={facts("uncertain")}
    />,
  );
  const open = uncertain.container.querySelector("details")!;
  expect(open.open).toBe(true);
  expect(within(open).getByText(/结果不确定 1，需检查/)).toHaveClass(
    "herta-fold-check",
  );
  expect(
    within(open).getByRole("region", { name: "恢复执行事实" }),
  ).toBeTruthy();
  uncertain.unmount();
  const damaged = render(
    <RecordFold
      label="系统"
      text="恢复执行事实"
      recovery={{ version: 1, steps: null } as unknown as RecoverySummary}
    />,
  );
  const alert = screen.getByRole("alert");
  expect(alert.closest("details")).toBeNull();
  expect(alert).toHaveTextContent("恢复事实记录格式无效");
  damaged.unmount();
});

it("bounds mounted evidence and preserves the full text including a page-boundary emoji", () => {
  const text = `${"a".repeat(7999)}🌟${"b".repeat(10000)}<script>unsafe</script>`;
  const { container } = render(<EvidenceDetail text={text} />);
  expect(container.querySelector("pre")).toBeNull();
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  let reconstructed = container.querySelector("pre")!.textContent!;
  expect(reconstructed.length).toBeLessThanOrEqual(8000);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  reconstructed += container.querySelector("pre")!.textContent!;
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  reconstructed += container.querySelector("pre")!.textContent!;
  expect(reconstructed).toBe(text);
  expect(container.querySelector("script")).toBeNull();
  expect(screen.getByRole("button", { name: "下一页" })).toHaveProperty(
    "disabled",
    true,
  );
});
