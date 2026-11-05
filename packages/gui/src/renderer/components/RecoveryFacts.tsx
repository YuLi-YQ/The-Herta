import type { RecoverySummary } from "@herta/core";

const phases = {
  "previously-completed": "此前已完成（未重复执行）",
  resumed: "本次恢复执行",
  new: "本次新增执行",
  "not-executed": "未执行",
  uncertain: "结果不确定，需检查",
} as const;
/** The same phases, short, for the fold's one summary line (R163). */
const short = {
  "previously-completed": "此前已完成",
  resumed: "本次恢复",
  new: "本次新增",
  "not-executed": "未执行",
  uncertain: "结果不确定",
} as const;
const outcomes = {
  succeeded: "成功",
  failed: "失败",
  denied: "已拒绝",
  cancelled: "已取消",
  pending: "等待执行",
  unknown: "未确认",
} as const;

export function recoveryFactsValid(facts: RecoverySummary): boolean {
  return (
    facts?.version === 1 &&
    typeof facts.runId === "string" &&
    Array.isArray(facts.steps) &&
    facts.steps.every(
      (step) =>
        step &&
        typeof step.callId === "string" &&
        typeof step.tool === "string" &&
        typeof step.summary === "string" &&
        (step.target === undefined || typeof step.target === "string") &&
        Object.hasOwn(phases, step.phase) &&
        Object.hasOwn(outcomes, step.outcome),
    )
  );
}

/** The fold's summary line: each phase that has steps, with its count. An
 *  uncertain step, an unconfirmed outcome or a failed resume needs a look, so
 *  the caller opens the fold for it; a damaged record is never folded away. */
export function recoveryLine(facts: RecoverySummary): {
  text: string;
  check: string | null;
  open: boolean;
} {
  if (!recoveryFactsValid(facts))
    return { text: "记录格式无效", check: null, open: true };
  const count = (phase: keyof typeof phases) =>
    facts.steps.filter((step) => step.phase === phase).length;
  const parts = (Object.keys(short) as (keyof typeof short)[])
    .filter((phase) => phase !== "uncertain" && count(phase) > 0)
    .map((phase) => `${short[phase]} ${count(phase)}`);
  const uncertain = count("uncertain");
  return {
    text: parts.length ? parts.join(" · ") : "没有记录到工具步骤",
    check: uncertain ? `${short.uncertain} ${uncertain}，需检查` : null,
    open:
      uncertain > 0 ||
      facts.state === "failed" ||
      facts.steps.some((step) => step.outcome === "unknown"),
  };
}

/** Only a server-authored structured record is accepted, never parsed model prose.
 *  R163: shown inside a fold whose summary line already counts every phase, so
 *  only the phases that have steps are listed here. */
export function RecoveryFacts({
  facts,
}: {
  facts: RecoverySummary;
}): JSX.Element {
  if (!recoveryFactsValid(facts))
    return (
      <section className="herta-recovery-facts" role="alert">
        恢复事实记录格式无效，请检查原始执行记录。不会据此认定执行成功。
      </section>
    );
  return (
    <section className="herta-recovery-facts" aria-label="恢复执行事实">
      <p>依据执行记录；角色回复仅作说明。未知结果不视为成功。</p>
      {Object.entries(phases).map(([phase, label]) => {
        const steps = facts.steps.filter((step) => step.phase === phase);
        if (steps.length === 0) return null;
        return (
          <div key={phase}>
            <strong>
              {label} · {steps.length}
            </strong>
            <ul>
              {steps.map((step) => (
                <li key={`${phase}:${step.callId}`}>
                  <strong>
                    {step.tool} · {outcomes[step.outcome]}
                  </strong>
                  {step.target && <p className="herta-path">{step.target}</p>}
                  <p>{step.summary}</p>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
