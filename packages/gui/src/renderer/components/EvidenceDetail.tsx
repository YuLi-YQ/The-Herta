import type { RecoverySummary } from "@herta/core";
import { type ReactNode, useState } from "react";
import { Icon } from "./Icon.js";
import { MessageTime } from "./MessageTime.js";
import {
  RecoveryFacts,
  recoveryFactsValid,
  recoveryLine,
} from "./RecoveryFacts.js";

const PAGE_SIZE = 8000;

/** Bound native text layout while keeping every character available. */
export function EvidencePages({ text }: { text: string }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(text.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  let start = current * PAGE_SIZE;
  let end = Math.min(text.length, (current + 1) * PAGE_SIZE);
  // Keep a surrogate pair together; adjacent pages share the same boundary.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? "")) start--;
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end] ?? "")) end--;
  return (
    <>
      {pages > 1 && (
        <fieldset className="herta-evidence-pages">
          <legend>证据分页</legend>
          <p>
            第 {current + 1} / {pages} 页 · 全部内容按页保留
          </p>
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            上一页
          </button>
          <button
            type="button"
            disabled={current === pages - 1}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </button>
        </fieldset>
      )}
      <pre className="herta-evidence-text">{text.slice(start, end)}</pre>
    </>
  );
}

/** One fold row (R163, styles/cards.css): a single summary line, and what it
 *  holds mounted only while it is open. The line is the caller's (a record
 *  row's label and text); without one it reads 执行结果与证据. Anything else
 *  the caller passes sits above the evidence; `caption` names the evidence
 *  when something else comes first. */
export function EvidenceDetail({
  text,
  summary,
  className,
  defaultOpen = false,
  caption,
  children,
}: {
  text?: string;
  summary?: ReactNode;
  className?: string;
  defaultOpen?: boolean;
  caption?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className={className ? `herta-fold ${className}` : "herta-fold"}
      open={defaultOpen || undefined}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <Icon name="chevronRight" className="herta-fold-mark" />
        {summary ?? <span className="herta-fold-text">执行结果与证据</span>}
      </summary>
      {open && (
        <div className="herta-fold-body">
          {children}
          {text !== undefined && caption && (
            <p className="herta-fold-caption">{caption}</p>
          )}
          {text !== undefined && <EvidencePages text={text} />}
        </div>
      )}
    </details>
  );
}

/** R163: a workbench record row that carries evidence — a coprocessor's step,
 *  a resume's facts — is one fold line instead of a message with a heading, a
 *  body and a 执行结果与证据 disclosure: its label, its text and its time,
 *  with the evidence underneath. Facts that need a look (an uncertain step, an
 *  unconfirmed outcome, a failed resume) open by themselves; a damaged fact
 *  record stays an alert outside the fold, never folded away. */
export function RecordFold({
  label,
  text,
  at,
  evidence,
  recovery,
}: {
  label: string;
  text: string;
  at?: string;
  evidence?: string;
  recovery?: RecoverySummary;
}) {
  if (!recovery)
    return (
      <EvidenceDetail
        text={evidence}
        className="herta-record-fold"
        summary={
          <>
            <span className="herta-fold-label">{label}</span>
            <span className="herta-fold-text">{text}</span>
            <MessageTime at={at} />
          </>
        }
      />
    );
  const line = recoveryLine(recovery);
  const valid = recoveryFactsValid(recovery);
  return (
    <>
      {!valid && <RecoveryFacts facts={recovery} />}
      <EvidenceDetail
        text={evidence}
        className="herta-record-fold herta-recovery-fold"
        defaultOpen={valid && line.open}
        caption="原始记录"
        summary={
          <>
            <span className="herta-fold-label">恢复执行事实</span>
            <span className="herta-fold-text">
              {line.text}
              {line.check && (
                <span className="herta-fold-check"> · {line.check}</span>
              )}
            </span>
            <MessageTime at={at} />
          </>
        }
      >
        <p className="herta-fold-caption">{text}</p>
        {valid && <RecoveryFacts facts={recovery} />}
      </EvidenceDetail>
    </>
  );
}
