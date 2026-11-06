import { useCallback, useEffect, useRef, useState } from "react";
import { useHertaBridge } from "../context/HertaBridgeContext.js";
import { SettingRow } from "./Settings/SettingRow.js";
import type { ChatStorageUsage, HertaChatAction, HertaChatSnapshot } from "../../shared/herta-chat.js";

const size = (bytes: number) => bytes === 0 ? "0 B" : bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(2)} MiB`;
/** Image cleanup messages the main process may show as-is; anything else stays generic. */
function cleanupError(error: unknown): string {
  const value = String(error);
  return [
    "部分记录或文件无法检查，暂不能清理图片。",
    "清理预览已过期，请重新预览。",
    "隔离批次无效。",
    "隔离批次不存在。",
    "恢复后图片库会超过 256 MB 上限，请先备份或清理其他图片。",
    "图片目录无效，暂不能清理。",
    "请等待回复结束或先停止，再管理聊天。",
  ].find((text) => value.includes(text)) ??
    "图片整理未完成，请刷新存储空间查看当前状态；已移入隔离区的图片可以恢复。";
}
/** The chat's storage usage and image cleanup (R43). Since R161 it is a page of
 *  Settings instead of a dialog in the chat header; `refreshOnOpen` reads the
 *  usage once the chat is idle, as opening the dialog used to. */
export function ChatStorage({ usage, cleanup, busy, onRefresh, onCleanup, refreshOnOpen = false, note }: {
  usage?: ChatStorageUsage; cleanup?: HertaChatSnapshot["imageCleanup"]; busy: boolean;
  onRefresh: () => Promise<boolean>; onCleanup: (action: HertaChatAction) => Promise<string | null>;
  refreshOnOpen?: boolean; note?: string;
}) {
  const pending = useRef(false);
  const opened = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState<string | null>(null);
  async function refresh() {
    if (pending.current) return;
    pending.current = true;
    setFailed(false);
    setRefreshing(true);
    try { setFailed(!(await onRefresh())); }
    catch { setFailed(true); }
    finally { pending.current = false; setRefreshing(false); }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: one read per opening, as soon as the chat is idle; `refresh` is a new function every render.
  useEffect(() => {
    if (!refreshOnOpen || busy || opened.current) return;
    opened.current = true;
    void refresh();
  }, [refreshOnOpen, busy]);
  async function act(action: HertaChatAction, rescan = true) {
    if (working) return;
    setWorking(true);
    setProblem(null);
    setDiscarding(null);
    try {
      const error = await onCleanup(action);
      setProblem(error);
      if (!error && rescan) await refresh();
    } finally { setWorking(false); }
  }
  const preview = cleanup?.preview && cleanup.preview.token !== dismissed ? cleanup.preview : undefined;
  const locked = busy || working || refreshing;
  // R165: the page is card rows like the other Settings pages. Every sentence
  // about scope, safety and what an action does stays; the explanations sit
  // behind a row's "?", what you must know before acting stays on the page.
  const refreshButton = <button type="button" disabled={busy || refreshing} onClick={() => void refresh()}>{refreshing ? "刷新中…" : "刷新用量"}</button>;
  const scope = "统计聊天记录与图片库，不含记忆和备份；回收区的聊天也占空间。清理图片时先移入隔离区，可以恢复。";
  return <div className="herta-chat-storage">
      {note && <p role="status">{note}</p>}
      {failed && <p role="alert">暂时无法读取用量，请稍后刷新。</p>}
      {problem && <p role="alert">{problem}</p>}
      {cleanup?.notice && !problem && <p role="status">{cleanup.notice}</p>}
      {usage ? <>
        {[
          { label: "聊天记录", bytes: usage.historyBytes, limit: usage.historyLimitBytes, hint: undefined },
          { label: "图片库", bytes: usage.images.bytes, limit: usage.images.limitBytes, hint: usage.images.invalid ? undefined : `图片库保存了 ${usage.images.files} 个独立图片文件，相同内容只计一份。` },
        ].map(item => <SettingRow key={item.label} title={item.label} hint={item.hint}
          description={`${size(item.bytes)} / ${size(item.limit)} · 剩余 ${size(Math.max(0, item.limit - item.bytes))}`}
          control={<progress className="herta-storage-meter" aria-label={`${item.label}用量`} value={Math.min(item.bytes, item.limit)} max={item.limit} />} />)}
        <SettingRow title="统计时间" hint={scope} description={new Date(usage.checkedAt).toLocaleString()} control={refreshButton} />
        {[
          { label: "聊天记录", bytes: usage.historyBytes, limit: usage.historyLimitBytes },
          { label: "图片库", bytes: usage.images.bytes, limit: usage.images.limitBytes },
        ].filter(item => item.limit * 0.9 <= item.bytes).map(item => <p key={item.label} role="status">{item.label}接近容量上限，请先备份数据。</p>)}
        {!!usage.images.others && <p role="status">图片库中另有 {usage.images.others} 个项目不是图片文件（例如文件夹），没有计入用量，也不会被清理或删除。</p>}
        {usage.images.invalid && <p role="alert">图片库的位置不是普通文件夹（可能是同名文件，或文件夹移到别处后留下的链接）。为安全起见不跟随链接，所以聊天图片暂时无法保存或显示，用量也无法统计；它不会被删除或改动。</p>}
        {usage.audit && <section aria-label="图片引用检查">
          <SettingRow title="图片引用检查"
            hint={`已检查 ${usage.audit.checkedBackups} 份相邻自动备份。不含移到其他位置的备份，也未校验图片内容。`}
            description={`聊天记录使用 ${usage.audit.current} 张 · 仅自动备份使用 ${usage.audit.backupOnly} 张`}
            control={usage.audit.complete && usage.audit.unreferenced > 0 && !preview
              ? <button type="button" disabled={locked} onClick={() => void act({ type: "image-preview" }, false)}>预览可清理图片</button>
              : null} />
          {usage.audit.complete
            ? <p>本目录已检查的记录中未找到引用：{usage.audit.unreferenced} 张（{size(usage.audit.unreferencedBytes)}）</p>
            : <p role="status">部分记录或文件无法检查，暂不能判断哪些图片可清理。</p>}
          {usage.audit.missing > 0 && <p role="status">当前记录引用的 {usage.audit.missing} 张图片在图片库中缺失。</p>}
        </section>}
        {preview && <section aria-label="清理预览">
          <SettingRow title="清理预览"
            description={`将移入隔离区：${preview.files} 张（${size(preview.bytes)}）。只包含当前记录和相邻自动备份都没有引用的图片。`}
            control={<div className="herta-chat-actions">
              <button type="button" disabled={locked} onClick={() => void act({ type: "image-isolate", token: preview.token })}>移入隔离区</button>
              <button type="button" disabled={working} onClick={() => setDismissed(preview.token)}>取消</button>
            </div>} />
          <small>先移入隔离区，随时可以恢复；执行前会再检查一次引用。</small>
        </section>}
        {!!usage.quarantine?.length && <section aria-label="图片隔离区">
          <p className="herta-storage-group">隔离区</p>
          {usage.quarantine.map(batch => <SettingRow key={batch.id} title={new Date(batch.at).toLocaleString()}
            description={discarding === batch.id ? <span role="status">永久删除后无法恢复。</span> : `${batch.files} 张 · ${size(batch.bytes)}`}
            control={discarding === batch.id
              ? <div className="herta-chat-actions">
                <button type="button" disabled={locked} onClick={() => void act({ type: "image-discard", id: batch.id })}>确认永久删除</button>
                <button type="button" disabled={working} onClick={() => setDiscarding(null)}>取消</button>
              </div>
              : <div className="herta-chat-actions">
                <button type="button" disabled={locked} onClick={() => void act({ type: "image-restore", id: batch.id })}>恢复</button>
                <button type="button" disabled={locked} onClick={() => setDiscarding(batch.id)}>永久删除</button>
              </div>} />)}
        </section>}
      </> : <SettingRow title="用量" hint={scope} description={refreshing ? "正在查看存储空间…" : "尚未读取用量。"} control={refreshButton} />}
  </div>;
}

/** How often the settings page re-reads the chat while open: it only needs
 *  the busy flag and the storage facts, not every streamed token. */
const POLL_MS = 1000;
/** One storage read per bridge at a time, also across leaving and reopening
 *  the page (the dialog guarded the same with its own pending flag); whoever
 *  waits on it gets its answer. */
const reading = new WeakMap<object, Promise<HertaChatSnapshot>>();

/** The Settings page "聊天存储": the same usage panel and host actions the chat
 *  header's dialog had (R161). The main process still refuses image cleanup
 *  while a reply runs. Opening Settings already takes the speech lane from the
 *  chat (R156), so no reading is left to stop here. */
export function ChatStorageSection() {
  const { bridge } = useHertaBridge();
  const [snapshot, setSnapshot] = useState<HertaChatSnapshot | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const latest = useRef<HertaChatSnapshot | null>(null);
  const receive = useCallback((value: HertaChatSnapshot) => {
    if (latest.current && value.revision < latest.current.revision) return;
    latest.current = value;
    setSnapshot(value);
  }, []);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        if (!bridge.getHertaChat) throw new Error();
        const value = await bridge.getHertaChat();
        if (alive) {
          receive(value);
          setUnavailable(false);
        }
      } catch {
        if (alive) setUnavailable(true);
      }
      if (alive) timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [bridge, receive]);
  const onRefresh = async () => {
    if (!bridge.manageHertaChat) return false;
    let running = reading.get(bridge);
    if (!running) {
      running = bridge
        .manageHertaChat({ type: "storage" })
        .finally(() => reading.delete(bridge));
      reading.set(bridge, running);
    }
    try {
      receive(await running);
      return true;
    } catch {
      return false;
    }
  };
  const onCleanup = async (action: HertaChatAction): Promise<string | null> => {
    if (latest.current?.busy || !bridge.manageHertaChat) return "请等待回复结束或先停止，再管理聊天。";
    try {
      receive(await bridge.manageHertaChat(action));
      return null;
    } catch (e) {
      return cleanupError(e);
    }
  };
  if (!snapshot)
    return unavailable
      ? <p role="alert">聊天记录暂不可用，无法读取存储空间。</p>
      : <p>正在查看存储空间…</p>;
  return <ChatStorage usage={snapshot.storage} cleanup={snapshot.imageCleanup} busy={snapshot.busy}
    refreshOnOpen note={snapshot.busy ? "正在回复，结束后可以刷新或整理。" : undefined}
    onRefresh={onRefresh} onCleanup={onCleanup} />;
}
