import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip/Tooltip.js";
import type {
  HertaChatAction,
  HertaChatSnapshot,
} from "../../shared/herta-chat.js";

type Action = Extract<HertaChatAction, { type: "memory" }>;
/** Resolves to null once saved, or to the message to show where the change was made. */
type ManageMemory = (action: Action) => Promise<string | null>;
export function ChatMemory({
  memory,
  onManage,
  triggerSlot,
}: {
  memory: HertaChatSnapshot["memory"];
  onManage: ManageMemory;
  /** R161: where the opening button goes. Omitted, it sits in place; null
   *  (the top bar slot is not mounted yet, or the chat is hidden), it is not
   *  drawn; an element, it is portaled there. The dialog itself always stays
   *  in the chat panel, under the panel's own styles. */
  triggerSlot?: Element | null;
}) {
  const [text, setText] = useState(""),
    [id, setId] = useState<string>(),
    [pending, setPending] = useState(false),
    [failure, setFailure] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  if (!memory) return null;
  // The dialog is modal, so a failure is shown inside it, not in the chat footer behind it (R62).
  const run = async (action: Action) => {
    setPending(true);
    setFailure(null);
    const result = await onManage(action);
    setPending(false);
    setFailure(result);
    return result === null;
  };
  const count = memory.items.length;
  const trigger = (
    <Tooltip label="黑塔的记忆" portal>
      <button
        type="button"
        className="herta-topbar-icon herta-memory-button"
        aria-label={`黑塔的记忆 · ${count}`}
        onClick={() => {
          setFailure(null);
          dialog.current?.showModal();
        }}
      >
        <Icon name="memory" />
        {0 < count && (
          <span className="herta-topbar-badge" aria-hidden="true">
            {99 < count ? "99+" : count}
          </span>
        )}
      </button>
    </Tooltip>
  );
  return (
    <>
      {triggerSlot === undefined
        ? trigger
        : triggerSlot && createPortal(trigger, triggerSlot)}
      <dialog
        ref={dialog}
        aria-label="黑塔的记忆"
        className="herta-chat-memory"
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <header>
          <strong>黑塔的记忆</strong>
          <button
            type="button"
            aria-label="关闭记忆"
            onClick={() => dialog.current?.close()}
          >
            <Icon name="close" />
          </button>
        </header>
        <label>
          <input
            type="checkbox"
            checked={memory.enabled}
            disabled={pending}
            onChange={(e) =>
              void run({
                type: "memory",
                operation: "enable",
                enabled: e.target.checked,
              })
            }
          />
          使用记忆与空闲整理
        </label>
        <small>
          {memory.status} · 空闲整理使用默认黑塔模型，会消耗少量 API 用量
        </small>
        <ul>
          {memory.items.map((item) => (
            <li key={item.id}>
              <span>{item.text}</span>
              <small>
                {item.source === "idle" ? "从聊天整理" : "由你确认"}
              </small>
              <button
                type="button"
                onClick={() => {
                  setId(item.id);
                  setText(item.text);
                }}
              >
                修改
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={async () => {
                  if (
                    (await run({
                      type: "memory",
                      operation: "delete",
                      id: item.id,
                    })) &&
                    id === item.id
                  ) {
                    setId(undefined);
                    setText("");
                  }
                }}
              >
                忘记
              </button>
            </li>
          ))}
        </ul>
        <label>
          {" "}
          {id ? "更正这条记忆" : "告诉黑塔要记住什么"}
          <textarea
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={pending || !text.trim()}
          onClick={async () => {
            if (await run({ type: "memory", operation: "save", id, text })) {
              setText("");
              setId(undefined);
            }
          }}
        >
          保存记忆
        </button>
        {id && (
          <button
            type="button"
            onClick={() => {
              setId(undefined);
              setText("");
            }}
          >
            取消修改
          </button>
        )}
        {failure && <p role="alert">{failure}</p>}
      </dialog>
    </>
  );
}

export function MemoryProposal({
  text,
  items = [],
  onManage,
}: {
  text: string;
  items?: { id: string; text: string }[];
  onManage: ManageMemory;
}) {
  const [saved, setSaved] = useState(false),
    [pending, setPending] = useState(false),
    [failure, setFailure] = useState<string | null>(null);
  let action: Action;
  try {
    const raw = JSON.parse(text);
    if (
      !raw ||
      !["save", "delete"].includes(raw.operation) ||
      (raw.id !== undefined && typeof raw.id !== "string") ||
      (raw.operation === "save" &&
        (typeof raw.text !== "string" ||
          !raw.text.trim() ||
          raw.text.length > 500)) ||
      (raw.operation === "delete" && !raw.id)
    )
      throw new Error();
    action = {
      type: "memory",
      operation: raw.operation,
      id: raw.id,
      text: raw.text,
    };
  } catch {
    return <p>记忆建议格式不完整，请在“黑塔的记忆”中手动整理。</p>;
  }
  const target = action.id
    ? items.find((item) => item.id === action.id)
    : undefined;
  const stale = Boolean(action.id && !target);
  return (
    <section className="herta-memory-proposal">
      <strong>待确认的记忆更改</strong>
      {target && <p>原记忆：{target.text}</p>}
      <p>{action.operation === "delete" ? "忘记这条记忆" : action.text}</p>
      <button
        type="button"
        disabled={saved || stale || pending}
        onClick={async () => {
          setPending(true);
          setFailure(null);
          const result = await onManage(action);
          setPending(false);
          setFailure(result);
          if (result === null) setSaved(true);
        }}
      >
        {saved
          ? "已保存"
          : stale
            ? "原记忆已不存在"
            : action.operation === "delete"
              ? "确认忘记"
              : "确认记住"}
      </button>
      {failure && <p role="alert">{failure}</p>}
    </section>
  );
}
