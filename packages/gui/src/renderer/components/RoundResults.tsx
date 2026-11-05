import type {
  RoundActivity,
  RoundFileContent,
  RoundSummary,
} from "@herta/app-server";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon.js";
import { RoundFileView } from "./RoundReader.js";
import { SearchResults } from "./WebSearch.js";
import "./round-results.css";

export interface RoundResultsProps {
  round: RoundSummary;
  onRead: (roundId: string, fileId: string, line?: number) => void;
  loadFile: (
    roundId: string,
    fileId: string,
  ) => Promise<RoundFileContent | null>;
}
const activityLabels: Record<RoundActivity["status"], string> = {
  running: "进行中",
  succeeded: "执行成功",
  failed: "失败",
  cancelled: "已取消",
  denied: "已拒绝",
  unknown: "结果未确认",
};
const roundLabels: Record<RoundSummary["status"], string> = {
  running: "处理中",
  waiting: "等待回复或审批",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
};
const changeLabels = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名",
};
const toolLabel = (kind: string) =>
  (
    ({
      read_file: "读取",
      edit_file: "编辑",
      write_new_file: "新建",
      run_command: "命令",
      bash: "命令",
      grep: "搜索",
      glob: "查找",
      str_replace_editor: "文件操作",
    }) as Record<string, string>
  )[kind] ?? kind;
export function roundDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "--";
  const seconds = Math.floor(ms / 1000);
  return seconds < 60
    ? `${seconds}秒`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)}分${seconds % 60}秒`
      : `${Math.floor(seconds / 3600)}时${Math.floor((seconds % 3600) / 60)}分`;
}
/** Strip terminal controls, not user text; React renders all remaining content as text. */
export function cleanToolText(value: string): string {
  return value
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

function Output({ text, truncated }: { text: string; truncated?: boolean }) {
  const [page, setPage] = useState(0);
  const cleaned = cleanToolText(text);
  const size = 16000;
  const pages = Math.max(1, Math.ceil(cleaned.length / size));
  const current = Math.min(page, pages - 1);
  return (
    <>
      <pre className="round-tool-output" tabIndex={0}>
        {cleaned.slice(current * size, (current + 1) * size) || "无输出"}
      </pre>
      {truncated && <p className="round-note">仅保留部分输出，详情已截断。</p>}
      {pages > 1 && (
        <nav className="round-code-pages" aria-label="输出分页">
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            上一段
          </button>
          <span>
            {current + 1} / {pages}
          </span>
          <button
            type="button"
            disabled={current === pages - 1}
            onClick={() => setPage(current + 1)}
          >
            下一段
          </button>
        </nav>
      )}
    </>
  );
}

/** R163: one line per tool — state dot, kind, title, state, time. What it did
 *  (its summary, the files it touched, the command and its output) folds under
 *  the line; a failure or refusal keeps its reason in sight below it. A tool
 *  with nothing more to show stays a plain line, never an empty fold. */
function ToolRow({
  activity,
  fileLink,
  roundId,
  loadFile,
}: {
  activity: RoundActivity;
  fileLink: (id: string, path: string, line?: number) => ReactNode;
  roundId: string;
  loadFile: RoundResultsProps["loadFile"];
}) {
  const [copied, setCopied] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [file, setFile] = useState<RoundFileContent | null>(null);
  const firstFile = activity.files[0]?.fileId;
  const fileTool = /edit|write|read|replace/.test(activity.kind);
  useEffect(() => {
    let disposed = false;
    if (expanded && fileTool && firstFile)
      void loadFile(roundId, firstFile).then(
        (value) => {
          if (!disposed) setFile(value);
        },
        () => {},
      );
    return () => {
      disposed = true;
    };
  }, [expanded, fileTool, firstFile, loadFile, roundId]);
  // A bare "denied" repeats the 已拒绝 state beside the title (R45).
  const summary =
    activity.summary &&
    !(
      activity.status === "denied" &&
      /^denied\.?$/i.test(activity.summary.trim())
    )
      ? activity.summary
      : "";
  const loud = activity.status === "failed" || activity.status === "denied";
  const output =
    activity.detail !== undefined ||
    activity.command !== undefined ||
    activity.cwd !== undefined ||
    activity.exitCode !== undefined;
  const folds =
    output || activity.files.length > 0 || (summary !== "" && !loud);
  const line = (
    <>
      <span
        className={`round-status-dot is-${activity.status}`}
        aria-hidden="true"
      />
      <small>{toolLabel(activity.kind)} ·</small>
      <span className="round-tool-title">{activity.title}</span>
      <span className={`round-state is-${activity.status}`}>
        {activityLabels[activity.status]}
      </span>
      {activity.durationMs !== null && (
        <span className="round-tool-time">
          {roundDuration(activity.durationMs)}
        </span>
      )}
    </>
  );
  return (
    <li className={`round-tool is-${activity.status}`}>
      {folds ? (
        <details
          className="herta-fold"
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary>
            <Icon name="chevronRight" className="herta-fold-mark" />
            {line}
          </summary>
          <div className="round-tool-detail">
            {summary && !loud && (
              <p className="round-tool-summary">{summary}</p>
            )}
            {activity.files.length > 0 && (
              <div className="round-tool-files">
                {activity.files.map((file) => (
                  <span key={`${file.fileId}:${file.line ?? ""}`}>
                    {fileLink(file.fileId, file.path, file.line)}
                    {file.line ? <small> · 行 {file.line}</small> : null}
                  </span>
                ))}
              </div>
            )}
            {activity.command !== undefined && (
              <div className="round-command">
                <code>{cleanToolText(activity.command)}</code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(cleanToolText(activity.command ?? ""))
                      .then(
                        () => setCopied("已复制"),
                        () => setCopied("复制失败"),
                      );
                  }}
                >
                  {copied || "复制命令"}
                </button>
              </div>
            )}
            {(activity.cwd || activity.exitCode !== undefined) && (
              <p className="round-note">
                {activity.cwd ? `工作目录：${activity.cwd}` : ""}
                {activity.exitCode !== undefined
                  ? ` · 退出码 ${activity.exitCode}`
                  : ""}
              </p>
            )}
            {file ? (
              <RoundFileView content={file} />
            ) : activity.detail !== undefined ? (
              <Output text={activity.detail} truncated={activity.truncated} />
            ) : output ? (
              <p className="round-note">未记录输出。</p>
            ) : null}
          </div>
        </details>
      ) : (
        <div className="round-tool-static">{line}</div>
      )}
      {summary && loud && <p className="round-tool-summary">{summary}</p>}
    </li>
  );
}

/** Rounds recorded before R72 carry the scan's fixed scope as a limitation of
 *  each round; it is the same every time, so it is told once beside the file
 *  list instead (SCAN_SCOPE) and never listed or counted as a limitation. */
const LEGACY_SCOPE_NOTE =
  "仅扫描工作区内文本；依赖、构建、内部及凭据目录、符号链接不纳入；期间观测变化归属不确定";
const SCAN_SCOPE =
  "只统计工作区内的文本文件；依赖、构建、内部与凭据目录及符号链接不计入。";

/** The round's state as a dot colour: a finished round with a failed step reads as failed. */
function roundTone(status: RoundSummary["status"], failures: number): string {
  if (status === "failed" || (status === "completed" && failures > 0))
    return "failed";
  if (status === "completed") return "succeeded";
  if (status === "running" || status === "waiting") return "running";
  return "unknown";
}

/** R163: a round ends in one fold line — state, time, steps, failures — and,
 *  once it is over, the card of the files it changed. The line opens on the
 *  process: web sources, public reasoning, the tool rows (filterable) and this
 *  round's own usage. The card that listed the same tools a second time and
 *  the separate usage line are gone; the composer's 用量 holds the task's. */
export function RoundResults({ round, onRead, loadFile }: RoundResultsProps) {
  const limitations = round.limitations.filter(
    (reason) => reason !== LEGACY_SCOPE_NOTE,
  );
  const [filesExpanded, setFilesExpanded] = useState(false);
  const [filter, setFilter] = useState<"all" | "failed" | "files">("all");
  const [preview, setPreview] = useState<{
    fileId: string;
    path: string;
    x: number;
    y: number;
    loading: boolean;
    content: RoundFileContent | null;
  } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();
  const hideTimer = useRef<ReturnType<typeof setTimeout>>();
  const requestSequence = useRef(0);
  const [now, setNow] = useState(Date.now());
  const active = round.status === "running" || round.status === "waiting";
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const closePreview = () => {
    clearTimeout(hoverTimer.current);
    clearTimeout(hideTimer.current);
    requestSequence.current += 1;
    setPreview(null);
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearTimeout(hoverTimer.current);
        clearTimeout(hideTimer.current);
        requestSequence.current += 1;
        setPreview(null);
      }
    };
    const outside = (event: PointerEvent) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest(".round-hover-preview, .round-file-link")
      ) {
        requestSequence.current += 1;
        setPreview(null);
        clearTimeout(hoverTimer.current);
      }
    };
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
      clearTimeout(hoverTimer.current);
      clearTimeout(hideTimer.current);
      requestSequence.current += 1;
    };
  }, []);
  useEffect(() => {
    closePreview();
    setFilesExpanded(false);
    setFilter("all");
  }, [round.id]);
  function enter(
    fileId: string,
    path: string,
    element: HTMLElement,
    line?: number,
  ) {
    clearTimeout(hideTimer.current);
    clearTimeout(hoverTimer.current);
    const sequence = ++requestSequence.current;
    const rect = element.getBoundingClientRect();
    hoverTimer.current = setTimeout(() => {
      const width = Math.min(720, Math.max(240, window.innerWidth - 24));
      const x = Math.max(
        12,
        Math.min(rect.left, window.innerWidth - width - 12),
      );
      const height = Math.min(420, window.innerHeight - 24);
      const y = Math.max(
        12,
        Math.min(rect.bottom + 6, window.innerHeight - height - 12),
      );
      setPreview({ fileId, path, x, y, loading: true, content: null });
      void loadFile(round.id, fileId).then(
        (content) => {
          if (requestSequence.current === sequence)
            setPreview({
              fileId,
              path,
              x,
              y,
              loading: false,
              content: content ? { ...content, targetLine: line } : null,
            });
        },
        () => {
          if (requestSequence.current === sequence)
            setPreview({ fileId, path, x, y, loading: false, content: null });
        },
      );
    }, 350);
  }
  function leave() {
    clearTimeout(hoverTimer.current);
    hideTimer.current = setTimeout(closePreview, 160);
  }
  function fileLink(id: string, path: string, line?: number) {
    return (
      <button
        type="button"
        className="round-file-link"
        title={line ? `${path} · 第 ${line} 行` : path}
        aria-label={line ? `${path} · 第 ${line} 行` : undefined}
        onMouseEnter={(event) => enter(id, path, event.currentTarget, line)}
        onMouseLeave={leave}
        onClick={() => {
          closePreview();
          onRead(round.id, id, line);
        }}
      >
        {path}
      </button>
    );
  }
  const failures = round.activities.filter(
    (item) => item.status === "failed",
  ).length;
  const items = round.activities.filter(
    (item) =>
      filter === "all" ||
      (filter === "failed" ? item.status === "failed" : item.files.length > 0),
  );
  const duration =
    active && round.durationMs === null
      ? Math.max(0, now - Date.parse(round.startedAt))
      : round.durationMs;
  const total = (field: "added" | "removed") =>
    round.files.some((file) => file[field] === null)
      ? "--"
      : round.files
          .reduce((sum, file) => sum + (file[field] ?? 0), 0)
          .toLocaleString();
  // This round's own usage; nothing reported means nothing shown (R72).
  const usage =
    round.metrics.totalTokens === null
      ? null
      : `本轮用量 ${round.metrics.totalTokens.toLocaleString()} tokens${
          round.metrics.partial ? " · 记录不完整" : ""
        }`;
  const unchanged =
    !active &&
    round.files.length === 0 &&
    round.activities.length > 0 &&
    limitations.length === 0;
  return (
    <section className="round-results" aria-label="本轮结果">
      <details className="round-process herta-fold">
        <summary className={`round-status is-${round.status}`}>
          <Icon name="chevronRight" className="herta-fold-mark" />
          <span
            className={`round-status-dot is-${roundTone(round.status, failures)}`}
            aria-hidden="true"
          />
          <span className="round-status-label">
            {round.status === "completed" && failures
              ? "已结束 · 有失败项"
              : roundLabels[round.status]}
          </span>
          {/* An unknown time is left out, not written as "--" (R72). */}
          {roundDuration(duration) !== "--" && (
            <span>用时 {roundDuration(duration)}</span>
          )}
          {round.activities.length > 0 && (
            <span>{round.activities.length} 步</span>
          )}
          {failures > 0 && (
            <span className="round-failed">{failures} 项失败</span>
          )}
          {unchanged && <span title={SCAN_SCOPE}>本轮未修改文件</span>}
        </summary>
        <div className="round-process-body">
          <SearchResults
            events={round.searches}
            running={round.status === "running"}
          />
          {round.publicReasoning
            ?.filter((item) => item.text.trim())
            .map((item) => (
              <details
                key={item.id}
                className="round-public-reasoning herta-fold"
              >
                <summary>
                  <Icon name="chevronRight" className="herta-fold-mark" />
                  <span className="herta-fold-text">
                    {item.role === "persona" ? "黑塔" : "执行器"} ·{" "}
                    {item.format === "summary"
                      ? "思考摘要"
                      : "服务返回的思考文本"}
                  </span>
                </summary>
                <Output text={item.text} truncated={item.truncated} />
              </details>
            ))}
          {round.activities.length > 0 && (
            <div className="round-filters" role="group" aria-label="工具记录筛选">
              {(
                [
                  ["all", "全部"],
                  ["failed", "仅失败"],
                  ["files", "涉及文件"],
                ] as const
              ).map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {label}
                </button>
              ))}
              {usage && <span className="round-usage">{usage}</span>}
            </div>
          )}
          {items.length > 0 ? (
            <ol className="round-tools">
              {items.map((activity) => (
                <ToolRow
                  roundId={round.id}
                  loadFile={loadFile}
                  key={activity.id}
                  activity={activity}
                  fileLink={fileLink}
                />
              ))}
            </ol>
          ) : (
            <p className="round-note">
              {round.activities.length
                ? "没有符合筛选的记录。"
                : "本轮未记录工具操作。"}
            </p>
          )}
          {round.activities.length === 0 && usage && (
            <p className="round-usage">{usage}</p>
          )}
        </div>
      </details>
      {!active && round.files.length > 0 && (
        <section className="round-files-card" aria-label="本轮修改文件">
          <header>
            <strong title={SCAN_SCOPE}>
              本轮修改 {round.files.length} 个文件
            </strong>
            <span className="round-diff-stat">
              <span className="round-added">+{total("added")}</span>
              <span className="round-removed">−{total("removed")}</span>
            </span>
          </header>
          <ul>
            {round.files
              .slice(0, filesExpanded ? undefined : 6)
              .map((file) => (
                <li key={file.id}>
                  <div className="round-file-main">
                    <Icon name="file" className="round-file-icon" />
                    {fileLink(file.id, file.path)}
                    <small>{changeLabels[file.kind]}</small>
                    <span className="round-diff-stat">
                      <span className="round-added">
                        +{file.added ?? "--"}
                      </span>
                      <span className="round-removed">
                        −{file.removed ?? "--"}
                      </span>
                    </span>
                  </div>
                  {file.previousPath && (
                    <small className="round-file-detail">
                      原路径：{file.previousPath}
                    </small>
                  )}
                  {file.confidence === "observed" && (
                    <small className="round-file-detail">
                      期间检测到变化，归属未确认
                    </small>
                  )}
                  {file.unavailable && (
                    <small className="round-file-detail">
                      {file.unavailable}
                    </small>
                  )}
                </li>
              ))}
          </ul>
          {round.files.length > 6 && (
            <button
              className="round-expand"
              type="button"
              aria-expanded={filesExpanded}
              onClick={() => setFilesExpanded(!filesExpanded)}
            >
              {filesExpanded
                ? "收起文件"
                : `展开全部 ${round.files.length} 个文件`}
            </button>
          )}
        </section>
      )}
      {!active && round.files.length === 0 && limitations.length > 0 && (
        <p className="round-empty-files" title={SCAN_SCOPE}>
          未记录到可确认的文件变更，见下方记录限制。
        </p>
      )}
      {limitations.length > 0 && (
        <details className="round-limitations herta-fold">
          <summary>
            <Icon name="chevronRight" className="herta-fold-mark" />
            <span className="herta-fold-text">
              记录限制 · {limitations.length}
            </span>
          </summary>
          <ul>
            {limitations.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </details>
      )}
      {preview &&
        createPortal(
          <section
            className="round-hover-preview"
            aria-label="文件悬停预览"
            style={{ left: preview.x, top: preview.y }}
            onMouseEnter={() => clearTimeout(hideTimer.current)}
            onMouseLeave={leave}
          >
            <header title={preview.path}>{preview.path}</header>
            {preview.loading ? (
              <p className="round-note">正在读取快照…</p>
            ) : preview.content ? (
              <RoundFileView
                key={preview.fileId}
                content={preview.content}
                preview
              />
            ) : (
              <p className="round-note">此记录没有可用的文件快照。</p>
            )}
          </section>,
          document.body,
        )}
    </section>
  );
}
