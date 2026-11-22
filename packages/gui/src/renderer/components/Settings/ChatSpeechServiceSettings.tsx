import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ChatSpeechServiceConfig,
  type ChatSpeechServiceRequest,
  type ChatSpeechServiceSnapshot,
  checkChatSpeechServiceConfig,
  checkChatSpeechServiceKey,
} from "../../../shared/chat-speech-service.js";
import { useHertaBridge } from "../../context/HertaBridgeContext.js";
import { Icon } from "../Icon.js";

/** What the speech page needs to guard unsaved service edits like its own. */
export interface ChatSpeechServiceControl {
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly save: () => Promise<boolean>;
}
const blank: ChatSpeechServiceConfig = { baseURL: "", model: "", voice: "" };

/** R194: the optional external speech service. Main checks, stores and uses everything; this form
 *  sends what the user typed and shows only whether a key is saved. */
export function ChatSpeechServiceSettings({
  onControl,
}: {
  readonly onControl?: (control: ChatSpeechServiceControl) => void;
}) {
  const { bridge } = useHertaBridge();
  const supported = typeof bridge.chatSpeechService === "function";
  const [snapshot, setSnapshot] = useState<ChatSpeechServiceSnapshot | null>(
    null,
  );
  const [draft, setDraft] = useState<ChatSpeechServiceConfig>(blank);
  const [key, setKey] = useState("");
  const [pending, setPending] = useState<
    ChatSpeechServiceRequest["type"] | null
  >(null);
  const [notice, setNotice] = useState(""),
    [error, setError] = useState("");
  const mounted = useRef(true),
    busy = useRef(false);
  const saved = snapshot?.config ?? blank;
  const dirty =
    !!snapshot &&
    (key !== "" ||
      (["baseURL", "model", "voice"] as const).some(
        (name) => draft[name].trim() !== saved[name],
      ));

  const adopt = useCallback((value: ChatSpeechServiceSnapshot) => {
    setSnapshot(value);
    setDraft(value.config ?? blank);
    setKey("");
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const send = useCallback(
    async (
      request: ChatSpeechServiceRequest,
      done: string,
    ): Promise<boolean> => {
      const call = bridge.chatSpeechService;
      if (!call || busy.current) return false;
      busy.current = true;
      setPending(request.type);
      setError("");
      setNotice("");
      try {
        const reply = await call(request);
        if (!mounted.current) return false;
        if (request.type === "state" || reply.ok) adopt(reply.snapshot);
        if (!reply.ok) {
          setError(reply.message);
          return false;
        }
        setNotice(done);
        return true;
      } catch {
        if (mounted.current)
          setError(
            request.type === "state"
              ? "外部朗读服务的设置暂时读不到，请重试。"
              : "外部朗读服务设置未保存，请重试。",
          );
        return false;
      } finally {
        busy.current = false;
        if (mounted.current) setPending(null);
      }
    },
    [bridge, adopt],
  );
  useEffect(() => {
    if (supported) void send({ type: "state" }, "");
  }, [supported, send]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!snapshot) return false;
    const checked = checkChatSpeechServiceConfig({ ...draft });
    if (!checked.value) {
      setError(checked.message);
      setNotice("");
      return false;
    }
    if (key) {
      const entered = checkChatSpeechServiceKey(key);
      if (entered.value === undefined) {
        setError(entered.message);
        setNotice("");
        return false;
      }
    }
    return send(
      {
        type: "save",
        expectedRevision: snapshot.revision,
        config: checked.value,
        ...(key ? { key } : {}),
      },
      "外部服务已保存。",
    );
  }, [snapshot, draft, key, send]);
  useEffect(() => {
    onControl?.({ dirty, busy: pending !== null, save });
  }, [onControl, dirty, pending, save]);
  useEffect(
    () => () =>
      onControl?.({ dirty: false, busy: false, save: async () => true }),
    [onControl],
  );
  if (!supported) return null;

  const edit = (change: Partial<ChatSpeechServiceConfig>) => {
    setDraft((current) => ({ ...current, ...change }));
    setNotice("");
    setError("");
  };
  const disabled = !snapshot || pending !== null;
  const keyNote =
    snapshot?.key === "saved"
      ? snapshot.keyHint
        ? `已保存 API Key（末四位 ${snapshot.keyHint}）；留空则不变。`
        : "已保存 API Key；留空则不变。"
      : snapshot?.key === "unreadable"
        ? "已保存的 API Key 在这台电脑上无法读取，请重新填写或清除。"
        : "未保存 API Key。本机服务不需要时可留空。";
  return (
    <form
      className="chat-speech-settings chat-speech-service"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <details className="herta-fold chat-speech-service-fold">
        <summary>
          <Icon name="chevronRight" className="herta-fold-mark" />
          <span className="herta-fold-text">外部朗读服务（可选）</span>
        </summary>
        <div className="herta-fold-body">
          <p className="settings-note">
            保存后，音色列表会多出“外部服务”。只有把它选为音色时，要朗读的黑塔正文才会逐句发送到这个地址；执行器、代码和思考不会发送。本机音色出问题时不会自动改用外部服务，外部服务出错时也不会自动改回本机音色。
          </p>
          <p className="settings-note">
            需兼容 OpenAI 语音接口（/audio/speech）并返回 WAV。远程服务只接受
            HTTPS；本机服务也可用 HTTP。
          </p>
          {snapshot?.error && (
            <p className="settings-note" role="status">
              {snapshot.error}
            </p>
          )}
          <label className="chat-speech-service-field">
            服务地址
            <input
              type="url"
              inputMode="url"
              spellCheck={false}
              autoComplete="off"
              placeholder="https://api.example.com/v1"
              value={draft.baseURL}
              disabled={disabled}
              onChange={(event) => edit({ baseURL: event.target.value })}
            />
          </label>
          <label className="chat-speech-service-field">
            模型
            <input
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={draft.model}
              disabled={disabled}
              onChange={(event) => edit({ model: event.target.value })}
            />
          </label>
          <label className="chat-speech-service-field">
            声音
            <input
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={draft.voice}
              disabled={disabled}
              onChange={(event) => edit({ voice: event.target.value })}
            />
          </label>
          <label className="chat-speech-service-field">
            API Key
            <input
              type="password"
              spellCheck={false}
              autoComplete="new-password"
              value={key}
              disabled={disabled}
              onChange={(event) => {
                setKey(event.target.value);
                setNotice("");
                setError("");
              }}
            />
            <small>{snapshot ? keyNote : "正在读取…"}</small>
          </label>
          <div className="chat-speech-buttons">
            <button type="submit" disabled={disabled || !dirty}>
              {pending === "save" ? "正在保存…" : "保存服务"}
            </button>
            {snapshot && snapshot.key !== "none" && (
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  void send(
                    { type: "clear-key", expectedRevision: snapshot.revision },
                    "API Key 已清除。",
                  )
                }
              >
                清除密钥
              </button>
            )}
            {snapshot?.config && (
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  void send(
                    { type: "remove", expectedRevision: snapshot.revision },
                    "外部服务已移除。",
                  )
                }
              >
                移除服务
              </button>
            )}
          </div>
          {notice && <p role="status">{notice}</p>}
          {error && (
            <div role="alert">
              <p>{error}</p>
              <button
                type="button"
                disabled={pending !== null}
                onClick={() =>
                  void send({ type: "state" }, "已重新读取外部服务设置。")
                }
              >
                重新读取并放弃本次修改
              </button>
            </div>
          )}
        </div>
      </details>
    </form>
  );
}
