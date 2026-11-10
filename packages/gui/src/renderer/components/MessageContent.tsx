/* biome-ignore-all lint/suspicious/noArrayIndexKey: Markdown source order is append-only while streaming; positional keys retain code DOM and selection across token updates. */
import type { Token } from "marked";

import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { useHertaBridge } from "../context/HertaBridgeContext.js";
import { sanitizedFragment } from "./code/dom-html.js";
import { highlightToHtml } from "./code/highlight.js";
import { Icon } from "./Icon.js";
import { MessageTime } from "./MessageTime.js";
import { Tooltip } from "./Tooltip/Tooltip.js";
import {
  CODE_PAGE_SIZE,
  codePage,
  exactCode,
  messageTokens,
  safeMessageUrl,
} from "./message-content.js";
import "./message-content.css";
import { MemoryProposal } from "./ChatMemory.js";
import type { HertaChatAction } from "../../shared/herta-chat.js";

// Model HTML is always text. Tokens become React elements, never innerHTML.
interface ViewToken {
  type: string;
  raw?: string;
  text?: string;
  tokens?: Token[];
  depth?: number;
  href?: string;
  lang?: string;
  ordered?: boolean;
  start?: number;
  items?: ViewToken[];
  header?: { tokens: Token[] }[];
  rows?: { tokens: Token[] }[][];
}

function highlightedCode(text: string, language: string): ReactNode {
  const html = highlightToHtml(text, language);
  if (html === null) return text;
  // Only highlighter-generated, sanitized text/span nodes reach React.
  // No model markup, attributes, CSS, event handlers or URLs are adopted.
  const fragment = sanitizedFragment(html);
  function convert(node: Node, key: string): ReactNode {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof HTMLElement) || node.tagName !== "SPAN") {
      return node.textContent;
    }
    const classes = [...node.classList].filter((value) =>
      /^hljs-[a-z][a-z0-9_-]*$/.test(value),
    );
    return (
      <span key={key} className={classes.join(" ") || undefined}>
        {[...node.childNodes].map((child, index) =>
          convert(child, `${key}.${index}`),
        )}
      </span>
    );
  }
  return [...fragment.childNodes].map((node, index) =>
    convert(node, `highlight-${index}`),
  );
}

/** Feedback that clears itself (R160): a success after 1.5 s, a failure after
 *  4 s. Before R160 "已复制原文" never cleared and kept its row lit for good. */
interface Notice {
  readonly text: string;
  readonly failed: boolean;
}
const DONE_MS = 1500;
const FAILED_MS = 4000;
function useNotice(): readonly [Notice | null, (next: Notice) => void] {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(
      () => setNotice(null),
      notice.failed ? FAILED_MS : DONE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice];
}

function CodeBlock({
  text,
  language,
  streaming,
  downloadable = false,
}: {
  text: string;
  language: string;
  streaming: boolean;
  downloadable?: boolean;
}) {
  const { bridge } = useHertaBridge();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [notice, setNotice] = useNotice();
  const pages = Math.max(1, Math.ceil(text.length / CODE_PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const long = text.length > 2000 || text.split("\n", 26).length > 24;
  const shown = long && !open ? text.slice(0, 1000) : codePage(text, current);
  // Streaming stays a stable text node: syntax retokenization cannot replace
  // the selection on every incoming token. Highlight once the reply settles.
  const code = useMemo(
    () => (streaming ? shown : highlightedCode(shown, language)),
    [shown, language, streaming],
  );
  const copied =
    notice !== null && !notice.failed && notice.text === "已复制代码";
  // Only the language shows at rest; the tools appear while the block is
  // hovered or a tool has keyboard focus, and stay while feedback shows (R160).
  return (
    <section
      className="message-code"
      aria-label="代码块"
      data-pinned={notice !== null || undefined}
    >
      <div className="message-code__toolbar">
        <span className="message-code__lang">{language || "代码"}</span>
        <span role="status" className="message-code__status">
          {notice?.text ?? ""}
        </span>
        <span className="message-code__tools">
          {downloadable && !streaming && bridge.saveChatFile && (
            <Tooltip label="保存为文件" portal>
              <button
                type="button"
                className="message-action"
                aria-label="保存文件"
                onClick={async () => {
                  const ext: Record<string, string> = {
                    markdown: "md",
                    python: "py",
                    javascript: "js",
                    typescript: "ts",
                    text: "txt",
                    plaintext: "txt",
                    powershell: "ps1",
                    bash: "sh",
                  };
                  const suffix =
                    ext[language] ??
                    (/^[a-z0-9]{1,10}$/.test(language) ? language : "txt");
                  try {
                    const r = await bridge.saveChatFile!(
                      "Herta-document." + suffix,
                      text,
                    );
                    setNotice(
                      r.saved
                        ? { text: "文件已保存", failed: false }
                        : r.failed
                          ? { text: "保存失败", failed: true }
                          : { text: "已取消", failed: false },
                    );
                  } catch {
                    setNotice({ text: "保存失败", failed: true });
                  }
                }}
              >
                <Icon name="save" />
              </button>
            </Tooltip>
          )}
          <Tooltip label={long ? "复制全部代码" : "复制代码"} portal>
            <button
              type="button"
              className="message-action"
              aria-label="复制代码"
              onClick={() => {
                void navigator.clipboard.writeText(text).then(
                  () => setNotice({ text: "已复制代码", failed: false }),
                  () => setNotice({ text: "复制失败", failed: true }),
                );
              }}
            >
              <Icon name={copied ? "check" : "copy"} />
            </button>
          </Tooltip>
          {long && (
            <Tooltip label={open ? "折叠代码" : "展开代码"} portal>
              <button
                type="button"
                className="message-action"
                aria-label={open ? "折叠代码" : "展开代码"}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                <Icon name={open ? "chevronUp" : "chevronDown"} />
              </button>
            </Tooltip>
          )}
        </span>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
      {long && !open && <p className="message-code__note">已折叠</p>}
      {open && pages > 1 && (
        <fieldset className="message-code__pages">
          <legend>代码分页</legend>
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            上一页
          </button>
          <span>
            第 {current + 1} / {pages} 页
          </span>
          <button
            type="button"
            disabled={current === pages - 1}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </button>
        </fieldset>
      )}
    </section>
  );
}

/** Manual reading of one reply (R151). `disabled` keeps the control
 *  reachable (aria-disabled) so its hint can say why it cannot read yet. */
export interface MessageSpeech {
  readonly label: string;
  readonly speaking: boolean;
  readonly disabled: boolean;
  readonly title: string;
  readonly notice: string;
  readonly failed: boolean;
  readonly onClick: () => void;
}

/**
 * The row under a message (R160): read aloud, copy, time. Styles place it in
 * the gap below the message without taking height, and show it while the
 * message is hovered, a control in it has keyboard focus, on touch screens,
 * or while it carries feedback (data-pinned). A message with no text gets a
 * row with its time only.
 */
export function MessageActions({
  text,
  at,
  speech,
  alert,
}: {
  text?: string;
  at?: string;
  speech?: MessageSpeech;
  /** A failure from the message body, such as a link that did not open. */
  alert?: string;
}) {
  const [notice, setNotice] = useNotice();
  const copied = notice !== null && !notice.failed;
  // Reading progress pins the row; a reading failure is shown in the message
  // body instead (MessageContent), where it cannot overlap the next message.
  const progress = speech && !speech.failed ? speech.notice : "";
  const failure = notice?.failed ? notice.text : (alert ?? "");
  if (text === undefined && !speech && !(at && Number.isFinite(Date.parse(at))))
    return null;
  return (
    <div
      className="message-content__actions"
      data-pinned={notice !== null || Boolean(progress || alert) || undefined}
    >
      {speech && (
        <Tooltip label={speech.title} portal>
          <button
            type="button"
            className="message-action"
            aria-label={speech.label}
            aria-disabled={speech.disabled || undefined}
            onClick={() => {
              if (!speech.disabled) speech.onClick();
            }}
          >
            <Icon name={speech.speaking ? "stop" : "speaker"} />
          </button>
        </Tooltip>
      )}
      {text !== undefined && (
        <Tooltip label={copied ? "已复制" : "复制"} portal>
          <button
            type="button"
            className="message-action"
            aria-label="复制原文"
            onClick={() => {
              void navigator.clipboard.writeText(text).then(
                () => setNotice({ text: "已复制原文", failed: false }),
                () => setNotice({ text: "复制失败", failed: true }),
              );
            }}
          >
            <Icon name={copied ? "check" : "copy"} />
          </button>
        </Tooltip>
      )}
      <MessageTime at={at} />
      {progress && (
        <span className="message-actions__note" role="status">
          {progress}
        </span>
      )}
      {failure && (
        <span className="message-actions__note is-failed" aria-hidden="true">
          {failure}
        </span>
      )}
      <span role="status" className="message-actions__status">
        {notice?.text ?? alert ?? ""}
      </span>
    </div>
  );
}

export const MessageContent = memo(function MessageContent({
  text,
  displayText = text,
  streaming = false,
  onMemory,
  memoryItems,
  downloadable = false,
  speech,
  at,
}: {
  text: string;
  /** Playback-paced view only; copying always uses the complete saved source. */
  displayText?: string;
  streaming?: boolean;
  onMemory?: (
    action: Extract<HertaChatAction, { type: "memory" }>,
  ) => Promise<string | null>;
  memoryItems?: { id: string; text: string }[];
  downloadable?: boolean;
  speech?: MessageSpeech;
  /** The message's saved time, shown in its action row. */
  at?: string;
}) {
  const { bridge } = useHertaBridge();
  const tokens = useMemo(() => messageTokens(displayText), [displayText]);
  const revealing = displayText !== text;
  const [linkNotice, setLinkNotice] = useNotice();
  function nodes(list: readonly Token[] | undefined): ReactNode {
    return list?.map((source, index) => {
      const token = source as unknown as ViewToken;
      const inner = token.tokens ? nodes(token.tokens) : token.text;
      switch (token.type) {
        case "space":
          return null;
        case "paragraph":
          return <p key={index}>{inner}</p>;
        case "heading":
          return (
            <p
              className={`message-content__heading message-content__heading-${token.depth}`}
              key={index}
            >
              {inner}
            </p>
          );
        case "strong":
          return <strong key={index}>{inner}</strong>;
        case "em":
          return <em key={index}>{inner}</em>;
        case "del":
          return <del key={index}>{inner}</del>;
        case "codespan":
          return <code key={index}>{token.text}</code>;
        case "br":
          return <br key={index} />;
        case "hr":
          return <hr key={index} />;
        case "blockquote":
          return <blockquote key={index}>{inner}</blockquote>;
        case "code":
          if (token.lang === "herta-memory" && onMemory)
            return streaming || revealing ? (
              <p key={index}>正在准备记忆建议…</p>
            ) : (
              <MemoryProposal
                key={index}
                text={token.text ?? ""}
                items={memoryItems}
                onManage={onMemory}
              />
            );
          return (
            <CodeBlock
              key={index}
              text={exactCode(token.raw ?? "", token.text ?? "")}
              language={token.lang?.split(/\s/)[0] ?? ""}
              streaming={streaming || revealing}
              downloadable={downloadable && !revealing}
            />
          );
        case "list":
          return token.ordered ? (
            <ol key={index} start={token.start}>
              {token.items?.map((item, i) => (
                <li key={i}>{nodes(item.tokens)}</li>
              ))}
            </ol>
          ) : (
            <ul key={index}>
              {token.items?.map((item, i) => (
                <li key={i}>{nodes(item.tokens)}</li>
              ))}
            </ul>
          );
        case "table":
          return (
            <div className="message-content__table" key={index}>
              <table>
                <thead>
                  <tr>
                    {token.header?.map((cell, i) => (
                      <th key={i}>{nodes(cell.tokens)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {token.rows?.map((row, i) => (
                    <tr key={i}>
                      {row.map((cell, j) => (
                        <td key={j}>{nodes(cell.tokens)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        case "link": {
          const href = safeMessageUrl(token.href ?? "");
          return href ? (
            <a
              key={index}
              href={href}
              onClick={(event) => {
                event.preventDefault();
                void bridge
                  .openExternal?.(href)
                  .catch(() =>
                    setLinkNotice({ text: "链接未能打开", failed: true }),
                  );
              }}
            >
              {inner}
            </a>
          ) : (
            <span key={index}>{inner}</span>
          );
        }
        case "image":
          return <span key={index}>[图片：{token.text || "未加载"}]</span>;
        case "html":
          return <span key={index}>{token.raw ?? token.text}</span>;
        default:
          return <span key={index}>{inner ?? token.raw}</span>;
      }
    });
  }
  return (
    <div className="message-content" data-streaming={streaming || undefined}>
      <div className="message-content__body">{nodes(tokens)}</div>
      {speech?.failed && speech.notice ? (
        <p className="message-speech-failure" role="alert">
          {speech.notice}
        </p>
      ) : null}
      <MessageActions
        text={text}
        at={at}
        speech={speech}
        alert={linkNotice?.text}
      />
    </div>
  );
});
