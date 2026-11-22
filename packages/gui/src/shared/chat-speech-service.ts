/** R194: an optional speech service the user sets up and then picks as the reading voice. It is
 *  asked over the OpenAI-compatible `POST {baseURL}/audio/speech` and must answer with WAV. Main
 *  owns the address, the key and every request; the renderer sees the key only as saved or not and,
 *  for a long key, its last four characters. Only the reply text being read is sent. */
export const CHAT_SPEECH_SERVICE_VOICE_ID = "external-service";
export const CHAT_SPEECH_SERVICE_LIMITS = Object.freeze({
  baseURL: 2048,
  model: 128,
  voice: 128,
  key: 4096,
});
export interface ChatSpeechServiceConfig {
  readonly baseURL: string;
  readonly model: string;
  readonly voice: string;
}
/** `unreadable`: a key is saved but this computer cannot decrypt it (a copied profile, say). */
export type ChatSpeechServiceKeyState = "none" | "saved" | "unreadable";
export interface ChatSpeechServiceSnapshot {
  readonly revision: number;
  /** null: no service is set up, so the voice list has no service entry. */
  readonly config: ChatSpeechServiceConfig | null;
  readonly key: ChatSpeechServiceKeyState;
  readonly keyHint: string | null;
  readonly error?: string;
}
export type ChatSpeechServiceRequest =
  | { readonly type: "state" }
  /** Without `key` the saved key stays; a service on another host needs its key entered again. */
  | {
      readonly type: "save";
      readonly expectedRevision: number;
      readonly config: ChatSpeechServiceConfig;
      readonly key?: string;
    }
  | { readonly type: "clear-key"; readonly expectedRevision: number }
  | { readonly type: "remove"; readonly expectedRevision: number };
export type ChatSpeechServiceReply =
  | { readonly ok: true; readonly snapshot: ChatSpeechServiceSnapshot }
  | {
      readonly ok: false;
      readonly code: "invalid" | "conflict" | "storage" | "disposed";
      readonly message: string;
      readonly snapshot: ChatSpeechServiceSnapshot;
    };

type Checked<T> =
  | { readonly value: T; readonly message?: undefined }
  | { readonly value?: undefined; readonly message: string };
const loopback = (host: string) =>
  host === "localhost" ||
  host === "[::1]" ||
  /^127(?:\.\d{1,3}){3}$/.test(host);
const field = (value: unknown, limit: number): string | null => {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return null;
  const text = value.trim();
  return text && text.length <= limit ? text : null;
};
/** The address, model and voice as main stores them; the renderer checks the same rules before asking. */
export function checkChatSpeechServiceConfig(
  raw: unknown,
): Checked<ChatSpeechServiceConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { message: "外部朗读服务设置无效。" };
  const record = raw as Record<string, unknown>,
    keys = Object.keys(record);
  if (
    keys.length !== 3 ||
    !["baseURL", "model", "voice"].every((key) => Object.hasOwn(record, key))
  )
    return { message: "外部朗读服务设置无效。" };
  const address = field(record.baseURL, CHAT_SPEECH_SERVICE_LIMITS.baseURL);
  if (!address) return { message: "请填写服务地址。" };
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { message: "服务地址格式无效。" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { message: "服务地址需以 https:// 开头。" };
  if (url.username || url.password || url.search || url.hash)
    return { message: "服务地址不能带用户名、密码、查询参数或 # 片段。" };
  if (url.protocol === "http:" && !loopback(url.hostname))
    return {
      message:
        "远程服务请使用 HTTPS；HTTP 只用于本机服务（localhost、127.0.0.1、[::1]）。",
    };
  if (/\/audio\/speech\/?$/i.test(url.pathname))
    return {
      message:
        "请填写 API 根地址（例如 https://api.openai.com/v1），不要包含 /audio/speech。",
    };
  const model = field(record.model, CHAT_SPEECH_SERVICE_LIMITS.model);
  if (!model) return { message: "请填写模型名称。" };
  const voice = field(record.voice, CHAT_SPEECH_SERVICE_LIMITS.voice);
  if (!voice) return { message: "请填写声音名称。" };
  return {
    value: { baseURL: url.toString().replace(/\/+$/, ""), model, voice },
  };
}
/** Printable ASCII only: the key travels in an HTTP header. */
export function checkChatSpeechServiceKey(raw: unknown): Checked<string> {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (
    !key ||
    key.length > CHAT_SPEECH_SERVICE_LIMITS.key ||
    !/^[\x21-\x7e]+$/.test(key)
  )
    return {
      message:
        "API Key 不能为空，只能包含英文字母、数字和符号，不能有空格或换行。",
    };
  return { value: key };
}
/** Scheme, host and port: a key saved for one origin is never sent to another. */
export const chatSpeechServiceOrigin = (baseURL: string): string =>
  new URL(baseURL).origin;
