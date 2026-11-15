import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatVoiceModelFailure, ChatVoiceModelRequest, ChatVoiceModelSnapshot } from "../../../shared/chat-voice-model.js";
import { useHertaBridge } from "../../context/HertaBridgeContext.js";
import { Icon } from "../Icon.js";
import { SettingRow } from "./SettingRow.js";

const failures: Record<ChatVoiceModelFailure, string> = {
  network: "连接未完成，请检查网络后重试。",
  http: "音色来源暂时无法访问，请稍后重试或导入归档。",
  size: "归档大小不符，请使用指定版本的完整归档。",
  hash: "归档校验未通过，请重新取得指定版本。",
  archive: "归档无法读取，请重新下载。",
  verify: "音色文件不完整，未启用这份归档。",
  disk: "文件未能保存，请检查磁盘空间和文件占用后重试。",
  cancelled: "已取消。",
};
const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Main owns the model, its paths and pins. This row sends only fixed action names. */
export function ChatVoiceModelSettings() {
  const { bridge } = useHertaBridge();
  const supported = typeof bridge.chatVoiceModel === "function" && typeof bridge.onChatVoiceModel === "function";
  const [snapshot, setSnapshot] = useState<ChatVoiceModelSnapshot | null>(null);
  const [pending, setPending] = useState<ChatVoiceModelRequest["type"] | null>(null);
  const [error, setError] = useState("");
  const state = useRef<ChatVoiceModelSnapshot | null>(null), generation = useRef(0), request = useRef(0);
  const pendingRef = useRef<ChatVoiceModelRequest["type"] | null>(null);

  const receive = useCallback((value: ChatVoiceModelSnapshot, scope: number) => {
    if (generation.current !== scope || (state.current && value.revision <= state.current.revision)) return false;
    state.current = value; setSnapshot(value); setError(""); return true;
  }, []);

  useEffect(() => {
    const scope = ++generation.current;
    ++request.current; state.current = null; pendingRef.current = null;
    setSnapshot(null); setPending(null); setError("");
    if (!supported) return () => { ++generation.current; };
    const stop = bridge.onChatVoiceModel!((value) => { receive(value, scope); });
    const seq = ++request.current;
    void Promise.resolve().then(() => bridge.chatVoiceModel!({ type: "state" })).then(reply => {
      if (generation.current !== scope || request.current !== seq) return;
      const accepted = receive(reply.snapshot, scope);
      if (accepted && !reply.ok) setError(reply.message);
    }).catch(() => {
      if (generation.current === scope && request.current === seq && !state.current) setError("音色状态暂不可用，请重试。");
    });
    return () => { ++generation.current; ++request.current; stop(); };
  }, [bridge, supported, receive]);

  const action = async (type: ChatVoiceModelRequest["type"]) => {
    if (!supported || (pendingRef.current !== null && type !== "cancel")) return;
    if (type === "cancel" && pendingRef.current === "cancel") return;
    const scope = generation.current, seq = ++request.current;
    pendingRef.current = type; setPending(type); setError("");
    try {
      const reply = await bridge.chatVoiceModel!({ type });
      if (generation.current !== scope || request.current !== seq) return;
      const older = state.current !== null && reply.snapshot.revision < state.current.revision;
      receive(reply.snapshot, scope);
      if (!older && !reply.ok) setError(reply.message);
    } catch {
      if (generation.current === scope && request.current === seq) setError("操作未完成，请重新读取状态后重试。");
    } finally {
      if (generation.current === scope && request.current === seq) { pendingRef.current = null; setPending(null); }
    }
  };
  if (!supported) return null;

  const operation = snapshot?.operation;
  const busy = !!operation || (pending !== null && pending !== "state");
  const removing = operation === "remove" || pending === "remove";
  const cancelPending = pending === "cancel";
  const canCancel = busy && !removing && !cancelPending;
  const installed = !!snapshot && (snapshot.userInstalled || snapshot.builtInInstalled);
  const description = busy ? removing ? "正在移除用户副本…" : cancelPending ? "正在取消…" : operation === "import" || pending === "import" ? "正在导入归档…" : "正在获取音色…"
    : !snapshot ? error ? "状态未读取" : "正在读取…"
    : snapshot.source === "user" ? "使用已取得的用户副本" : snapshot.source === "built-in" ? "由当前应用提供" : "尚未安装";
  const percent = snapshot?.totalBytes ? Math.min(100, Math.max(0, Math.round(snapshot.receivedBytes / snapshot.totalBytes * 100))) : 0;
  const failure = snapshot?.error && snapshot.error !== "cancelled" ? failures[snapshot.error] : "";

  return <div className="chat-voice-model-settings">
    <SettingRow title="黑塔音色" description={description} control={<div className="chat-voice-model-actions">
      {busy ? <button type="button" disabled={!canCancel} onClick={() => void action("cancel")}>{cancelPending ? "正在取消…" : removing ? "正在移除…" : "取消"}</button>
        : !snapshot ? <button type="button" disabled={pending === "state"} onClick={() => void action("state")}>重新读取</button>
        : <>
          {!installed && <button type="button" onClick={() => void action("download")}>{snapshot.phase === "failed" ? "重试下载" : "下载音色"}</button>}
          <button type="button" onClick={() => void action("import")}>导入归档</button>
          {snapshot.userInstalled && <button type="button" onClick={() => void action("remove")}>移除用户副本</button>}
          {error && <button type="button" onClick={() => void action("state")}>重新读取</button>}
        </>}
    </div>} />
    {busy && !removing && <div className="chat-voice-model-progress" role="status">
      <progress aria-label="黑塔音色获取进度" max={100} value={percent} />
      <span>{snapshot && snapshot.receivedBytes > 0 ? `${size(snapshot.receivedBytes)} / ${size(snapshot.totalBytes)}` : "正在准备…"}</span>
    </div>}
    {installed && !snapshot?.runtimeAvailable && <p className="settings-note" role="status">音色已就绪；当前构建未包含语音运行组件。</p>}
    {failure && <p role="alert">{failure}</p>}
    {!busy && snapshot?.error === "cancelled" && <p className="settings-note" role="status">已取消。</p>}
    {error && <p role="alert">{error}</p>}
    <details className="herta-fold chat-voice-model-details">
      <summary><Icon name="chevronRight" className="herta-fold-mark" /><span className="herta-fold-text">来源与大小</span></summary>
      <div className="herta-fold-body">
        <p className="settings-note">上游 PersonaCLI/Herta · herta-best-e72。由你自行取得，仅用于个人非商业使用；本项目不随公开包分发。</p>
        {snapshot && <p className="settings-note">归档 {size(snapshot.totalBytes)}，安装约 {size(snapshot.unpackedBytes)}。导入仅接受这一固定版本。</p>}
        {snapshot?.builtInInstalled && <p className="settings-note">应用自带副本保留在安装目录；这里只能移除你另行取得的用户副本。</p>}
      </div>
    </details>
  </div>;
}
