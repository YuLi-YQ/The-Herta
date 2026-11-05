import type { RoundMetrics, RoundSummary } from "@herta/app-server";
import { useState } from "react";
import "./round-dashboard.css";
import { closeDetailsOnEscape } from "../lib/details-popover.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip/Tooltip.js";
interface Props {
  rounds: RoundSummary[];
  metrics: RoundMetrics | null;
}
const known = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value);
/** What each figure means, under it in the popover (they were hover titles before R162). */
const MEANS = {
  rounds: "已记录的用户逻辑轮次；补充回答不重复计轮。",
  speed: "最近一轮输出 tokens / 实际生成秒数；无法确定生成时长时不估算。",
  partial: "任务累计用量不完整，不能将已知小计当总量。",
  total: "当前任务所有角色和执行器请求的输入加输出；缓存 token 不重复计数。",
  cache: "任务累计缓存命中输入 / 全部输入。",
  context: "当前角色最新请求的输入 / 可信模型上下文窗口；不是累计 token。",
};
const count = (value: number) =>
  new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value);
/** Only what is known is shown: a figure the service did not report is left
 *  out rather than printed as "--", so a provider without usage data leaves a
 *  quiet line instead of four placeholders (R72).
 *
 *  R162: no longer a row under the composer. One icon in the composer's tool
 *  row opens the figures; the icon is the context ring when that share is
 *  known, so the one figure worth a glance stays in view. What each figure
 *  means is written under it in the popover, not hidden in a hover title. */
export function RoundDashboard({ rounds, metrics }: Props) {
  const [open, setOpen] = useState(false);
  const latest = rounds.at(-1);
  // Older history without round records: the count is a lower bound.
  const knownRounds = rounds[0]?.recordStart === 0;
  const speed = latest?.metrics.outputTokensPerSecond;
  const total = metrics?.totalTokens;
  const cache = metrics?.cacheHitRate;
  const context =
    known(metrics?.contextUsed) &&
    known(metrics?.contextWindow) &&
    metrics.contextWindow > 0
      ? Math.min(100, (100 * metrics.contextUsed) / metrics.contextWindow)
      : null;
  if (!latest && !known(speed) && !known(total) && !known(cache) && context === null)
    return null;
  return (
    <Tooltip
      label="用量"
      sub={context !== null ? `上下文 ${context.toFixed(0)}%` : undefined}
      placement="top"
      portal
      off={open}
    >
      <details
        className="herta-usage"
        onKeyDown={closeDetailsOnEscape}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="herta-composer-tool" aria-label="用量">
          {context !== null ? (
            <span
              className="herta-context-ring"
              aria-hidden="true"
              style={{
                background: `conic-gradient(var(--herta-accent, #c6afde) ${context}%, transparent 0)`,
              }}
            />
          ) : (
            <Icon name="gauge" />
          )}
        </summary>
        <div className="herta-round-dashboard">
          {latest && (
            <p>
              <span>
                {rounds.length}
                {knownRounds ? "" : "+"} 轮 · {latest.activities.length} 步
              </span>
              <small>{MEANS.rounds}</small>
            </p>
          )}
          {known(speed) && (
            <p>
              <span>{speed.toFixed(1)} tok/s</span>
              <small>{MEANS.speed}</small>
            </p>
          )}
          {known(total) && (
            <p>
              <span>
                用量 {count(total)} tok{metrics?.partial ? "+" : ""}
              </span>
<small>{metrics?.partial ? MEANS.partial : MEANS.total}</small>
            </p>
          )}
          {known(cache) && (
            <p>
              <span>缓存 {(cache * 100).toFixed(0)}%</span>
              <small>{MEANS.cache}</small>
            </p>
          )}
          {context !== null && (
            <p>
              <span>上下文 {context.toFixed(0)}%</span>
              <small>{MEANS.context}</small>
            </p>
          )}
        </div>
      </details>
    </Tooltip>
  );
}
