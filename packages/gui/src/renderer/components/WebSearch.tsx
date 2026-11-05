import { useEffect, useState } from "react";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip/Tooltip.js";
import {
  boundedSearchEvents,
  webSearchSupport,
  type WebSearchEvent,
} from "@herta/providers/web-search";
import type { ProviderReadiness } from "../../shared/provider-settings-ipc.js";
import { useHertaBridge } from "../context/HertaBridgeContext.js";

function statusText(
  item: WebSearchEvent,
  running: boolean,
  anyResults: boolean,
): string {
  const fetch = item.kind === "fetch";
  if (item.status === "searching")
    return fetch
      ? running
        ? "读取网页中"
        : "读取未完成"
      : running
        ? "搜索中"
        : "搜索未完成";
  if (item.status === "failed")
    return fetch
      ? "读取网页失败"
      : anyResults
        ? "搜索失败"
        : "搜索失败，本次回答未使用联网结果";
  return fetch ? "已读取全文" : "搜索完成";
}

export function SearchResults({
  events,
  running = false,
}: {
  events?: WebSearchEvent[];
  running?: boolean;
}) {
  const { bridge } = useHertaBridge();
  const [error, setError] = useState("");
  const items = boundedSearchEvents(events);
  if (!items.length) return null;
  // A failure only means "no live results" when nothing else in this answer succeeded.
  const anyResults = items.some(
    (item) => item.status === "completed" && (item.sources?.length ?? 0) > 0,
  );
  // R162: one closed line by default. What it says is the outcome, so a
  // failure stays readable without opening it.
  const sources = new Set(
    items.flatMap((item) => (item.sources ?? []).map((source) => source.url)),
  ).size;
  const searching = running && items.some((item) => item.status === "searching");
  const failed = items.some((item) => item.status === "failed");
  const outcome = searching
    ? "联网搜索中"
    : failed && !anyResults
      ? "联网搜索失败，本次回答未使用联网结果"
      : `联网来源 · ${sources}${failed ? " · 部分失败" : ""}`;
  return (
    <details
      className={`herta-search-results${failed ? " has-failure" : ""}`}
    >
      <summary>
        <Icon name="globe" />
        <span>{outcome}</span>
      </summary>
      {items.map((item) => (
        <div
          key={item.id}
          className={item.status === "failed" ? "round-failed" : ""}
        >
          {item.status !== "citation" && (
            <p>
              {statusText(item, running, anyResults)}
              {item.query ? ` · ${item.query}` : ""}
            </p>
          )}
          {item.sources?.map((source) => (
            <a
              key={source.url}
              href={source.url}
              onClick={(e) => {
                e.preventDefault();
                void bridge
                  .openExternal?.(source.url)
                  .catch(() => setError("链接未能打开"));
              }}
            >
              {source.title || source.url}
            </a>
          ))}
        </div>
      ))}
      {error && <p role="status">{error}</p>}
    </details>
  );
}

export function SearchToggle({
  supported,
  enabled,
  disabled,
  onChange,
}: {
  supported: boolean;
  enabled: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  // R162: an icon switch; on is drawn pressed, and the hint says which.
  const on = supported && enabled;
  return (
    <Tooltip
      label={supported ? (on ? "联网搜索：开" : "联网搜索：关") : "联网搜索不可用"}
      sub={
        supported
          ? "允许服务端搜索，可能产生额外用量；关闭不限制工作台命令联网。"
          : "当前连接或模型的服务端搜索尚未适配。"
      }
      placement="top"
      portal
    >
      <button
        type="button"
        className="herta-search-toggle herta-composer-tool"
        aria-label="允许联网搜索"
        aria-pressed={on}
        disabled={disabled || !supported}
        onClick={() => onChange(!enabled)}
      >
        <Icon name="globe" />
      </button>
    </Tooltip>
  );
}

export function WorkbenchSearch({
  readiness,
  sessionId,
  busy,
  refresh,
}: {
  readiness: ProviderReadiness | null;
  sessionId: string | null;
  busy: boolean;
  refresh: () => Promise<void>;
}) {
  const { bridge } = useHertaBridge();
  const [supported, setSupported] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const binding = readiness?.bindings?.persona;
  useEffect(() => {
    let active = true;
    setSupported(false);
    void bridge
      .getProviderSettings?.()
      .then((view) => {
        const provider = view.settings.providers.find(
          (p) => p.id === binding?.providerId,
        );
        if (active)
          setSupported(
            !!provider &&
              !!binding &&
              provider.models.some(m => m.id === binding.modelId && m.validation?.state === "tools-available") &&
              webSearchSupport(provider, binding.modelId),
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    bridge,
    binding?.providerId,
    binding?.modelId,
    readiness?.ready,
    sessionId,
  ]);
  return (
    <>
      <SearchToggle
        supported={supported}
        enabled={binding?.webSearch === true}
        disabled={busy || saving || !sessionId || !readiness?.ready}
        onChange={(value) => {
          if (!readiness?.bindings || !sessionId || !bridge.setProviderBindings)
            return;
          setSaving(true);
          setError("");
          void bridge
            .setProviderBindings({
              sessionId,
              bindings: {
                ...readiness.bindings,
                persona: { ...binding!, webSearch: value },
              },
            })
            .then(refresh)
            .catch(() => setError("联网设置未保存"))
            .finally(() => setSaving(false));
        }}
      />
      {error && <span role="status">{error}</span>}
    </>
  );
}
