import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { SynthesizedAudio } from "@herta/app-server";
import type { ChatSpeechVoice } from "../shared/chat-speech.js";
import {
  type ChatSpeechServiceConfig,
  type ChatSpeechServiceKeyState,
  type ChatSpeechServiceReply,
  type ChatSpeechServiceSnapshot,
  chatSpeechServiceOrigin,
  checkChatSpeechServiceConfig,
  checkChatSpeechServiceKey,
  CHAT_SPEECH_SERVICE_VOICE_ID as VOICE_ID,
} from "../shared/chat-speech-service.js";
import {
  type ChatSpeechControllerOptions,
  type ChatSpeechSynthesisInput,
  ChatSpeechUnitError,
} from "./chat-speech-controller.js";
import {
  requestServiceSpeech,
  SPEECH_SERVICE_LIMITS,
  SpeechServiceError,
  type SpeechServiceRequest,
  toInt16,
} from "./tts/speech-service.js";

/**
 * R194: the external speech service (see shared/chat-speech-service.ts). One small file in the
 * profile holds the address, model, voice and the key, the key encrypted by the OS
 * (`chat-speech-service.json`), so they always change together: a key saved for one service is
 * never paired with another's address, not even after a failed write. Nothing here runs until the
 * user saves a service, and nothing is sent until the user picks it as the reading voice.
 */
const LIMIT = 16 * 1024;
const PRESERVED = 8;
const damaged =
  "外部朗读服务设置无法读取，已停用外部服务。重新保存时会先保留原文件。";
const unsafe = "外部朗读服务设置的位置无法安全读取，原文件未改动。";
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === "ENOENT";
type Engine = ChatSpeechControllerOptions["engine"];
interface Stored {
  readonly revision: number;
  readonly config: ChatSpeechServiceConfig | null;
  readonly key: Buffer | null;
}
export interface ChatSpeechServiceOptions {
  readonly file: string;
  /** OS encryption that really protects (see key-store.ts); a key is never written without it. */
  readonly secrets: {
    protects(): boolean;
    encrypt(text: string): Buffer;
    decrypt(data: Buffer): string;
  };
  readonly fetch: SpeechServiceRequest["fetch"];
  /** The comm-channel treatment the local worker applies; absent or failing, the service plays dry. */
  readonly effect?: (
    samples: Float32Array,
    sampleRate: number,
    preset: string,
  ) => Float32Array;
  /** The service was saved, changed or removed: stop what is reading and publish the voice list. */
  readonly changed: () => void;
  readonly timeoutMs?: number;
}
export type ChatSpeechService = ReturnType<typeof createChatSpeechService>;

function plain(value: unknown): Record<string, unknown> | null {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return null;
    const fields = Object.getOwnPropertyDescriptors(value),
      keys = Reflect.ownKeys(value),
      out: Record<string, unknown> = {};
    if (keys.length > 8) return null;
    for (const key of keys) {
      const entry = typeof key === "string" ? fields[key] : undefined;
      if (!entry || !("value" in entry)) return null;
      out[key as string] = entry.value;
    }
    return out;
  } catch {
    return null;
  }
}
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const isRevision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const failureText = (error: SpeechServiceError): string => {
  const status = error.status === undefined ? "" : `（HTTP ${error.status}）`;
  switch (error.failure) {
    case "network":
      return "无法连接外部朗读服务，请检查网络和服务地址。";
    case "timeout":
      return `外部朗读服务在 ${Math.round(SPEECH_SERVICE_LIMITS.timeoutMs / 1000)} 秒内没有返回音频，已停止。`;
    case "redirect":
      return "外部朗读服务要求跳转到其他地址，已拒绝。请填写最终的 API 地址。";
    case "auth":
      return `外部朗读服务拒绝了访问${status}，请检查 API Key。`;
    case "not-found":
      return `外部朗读服务找不到语音接口${status}，请检查服务地址和模型名称。`;
    case "rate":
      return `外部朗读服务暂不可用${status}：额度不足或请求过于频繁。`;
    case "server":
      return `外部朗读服务出错${status}，请稍后重试。`;
    case "format":
      return "外部朗读服务返回的不是可播放的 WAV 音频。";
    case "size":
      return "外部朗读服务返回的音频过大，已停止。";
    default:
      return `外部朗读服务不接受这次请求${status}，请检查模型和声音名称。`;
  }
};

export function createChatSpeechService(options: ChatSpeechServiceOptions) {
  const { file, secrets } = options;
  let stored: Stored = { revision: 0, config: null, key: null };
  /** Set when the file cannot be used: the service is off until a save replaces it. */
  let error: string | undefined,
    corrupt: Buffer | undefined,
    blocked = false,
    disposed = false;
  let tail: Promise<unknown> = Promise.resolve();
  const inflight = new Map<string, AbortController>();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  };

  // The file is a few hundred bytes and the voice list is read synchronously, so it is read once, here.
  (function load() {
    let bytes: Buffer;
    try {
      const root = fs.lstatSync(dirname(file));
      if (!root.isDirectory() || root.isSymbolicLink())
        throw new Error("unsafe");
      const entry = fs.lstatSync(file);
      if (
        !entry.isFile() ||
        entry.isSymbolicLink() ||
        entry.nlink !== 1 ||
        entry.size > LIMIT
      )
        throw new Error("unsafe");
      bytes = fs.readFileSync(file);
      if (bytes.length > LIMIT) throw new Error("unsafe");
    } catch (e) {
      if (!missing(e)) {
        error = unsafe;
        blocked = true;
      }
      return;
    }
    try {
      const data = plain(JSON.parse(bytes.toString("utf8")));
      if (
        !data ||
        !exact(data, ["schemaVersion", "revision", "value", "key"]) ||
        data.schemaVersion !== 1 ||
        !isRevision(data.revision)
      )
        throw Error();
      const config =
        data.value === null
          ? null
          : checkChatSpeechServiceConfig(data.value).value;
      if (config === undefined) throw Error();
      let key: Buffer | null = null;
      if (data.key !== null) {
        if (
          config === null ||
          typeof data.key !== "string" ||
          data.key.length > 16384 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(data.key)
        )
          throw Error();
        key = Buffer.from(data.key, "base64");
        if (!key.length) throw Error();
      }
      stored = { revision: data.revision, config, key };
    } catch {
      error = damaged;
      corrupt = bytes;
    }
  })();

  const readKey = (): {
    state: ChatSpeechServiceKeyState;
    key: string | null;
  } => {
    if (!stored.key) return { state: "none", key: null };
    try {
      const key = checkChatSpeechServiceKey(secrets.decrypt(stored.key)).value;
      if (key) return { state: "saved", key };
    } catch {
      /* below */
    }
    return { state: "unreadable", key: null };
  };
  /** What the lists and snapshots show, worked out once per saved key: the voice list is read on
   *  every reading update, and the key itself is decrypted only for a request. */
  let keyView: {
    readonly state: ChatSpeechServiceKeyState;
    readonly hint: string | null;
  } | null = null;
  const keyStatus = () =>
    (keyView ??= (({ state, key }) => ({
      state,
      hint: key && key.length >= 8 ? key.slice(-4) : null,
    }))(readKey()));
  const snapshot = (): ChatSpeechServiceSnapshot => {
    const { state, hint } = keyStatus();
    return {
      revision: stored.revision,
      config: stored.config ? { ...stored.config } : null,
      key: state,
      keyHint: hint,
      ...(error ? { error } : {}),
    };
  };
  const ok = (): ChatSpeechServiceReply => ({ ok: true, snapshot: snapshot() });
  const bad = (
    code: Extract<ChatSpeechServiceReply, { ok: false }>["code"],
    message: string,
  ): ChatSpeechServiceReply => ({
    ok: false,
    code,
    message,
    snapshot: snapshot(),
  });

  async function commit(
    config: ChatSpeechServiceConfig | null,
    key: Buffer | null,
  ) {
    const root = dirname(file);
    await fsp.mkdir(root, { recursive: true });
    const entry = await fsp.lstat(root);
    if (entry.isSymbolicLink() || !entry.isDirectory())
      throw new Error("unsafe-root");
    if (corrupt) {
      const kept = (await fsp.readdir(root)).filter(
        (name) =>
          name.startsWith("chat-speech-service.corrupt-") &&
          name.endsWith(".json"),
      );
      if (kept.length >= PRESERVED) throw new Error("preserved-limit");
      await fsp.writeFile(
        join(root, `chat-speech-service.corrupt-${randomUUID()}.json`),
        corrupt,
        { flag: "wx", mode: 0o600 },
      );
    }
    const revision = stored.revision + 1;
    const bytes = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        revision,
        value: config,
        key: key ? key.toString("base64") : null,
      }),
    );
    const temporary = join(root, `.chat-speech-service-${randomUUID()}.tmp`);
    try {
      const handle = await fsp.open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fsp.rename(temporary, file);
    } finally {
      await fsp.unlink(temporary).catch(() => undefined);
    }
    stored = { revision, config, key };
    keyView = null;
    error = undefined;
    corrupt = undefined;
  }
  /** A write that committed is reported as saved even if the listener throws. */
  const announce = () => {
    try {
      options.changed();
    } catch {
      /* The voice list is read again on the next snapshot. */
    }
  };

  const treat = (
    samples: Float32Array,
    sampleRate: number,
    effect: string,
  ): Float32Array => {
    if (effect === "none" || !options.effect || sampleRate < 16_000)
      return samples;
    try {
      const wet = options.effect(samples, sampleRate, effect);
      return wet instanceof Float32Array && wet.length === samples.length
        ? wet
        : samples;
    } catch {
      return samples;
    }
  };

  return {
    /** The service entry of the voice list: none until a service is saved. It reads only when picked. */
    voices(): ChatSpeechVoice[] {
      if (disposed || !stored.config) return [];
      const usable = !error && keyStatus().state !== "unreadable";
      return [
        {
          id: VOICE_ID,
          label: `外部服务 · ${new URL(stored.config.baseURL).host}`.slice(
            0,
            100,
          ),
          remote: true,
          ...(usable ? {} : { available: false, installed: true }),
        },
      ];
    },
    usable: () =>
      !disposed &&
      !error &&
      stored.config !== null &&
      keyStatus().state !== "unreadable",
    async synthesize(
      input: ChatSpeechSynthesisInput,
      signal: AbortSignal,
    ): Promise<SynthesizedAudio | null> {
      if (disposed || signal.aborted) return null;
      const config = stored.config,
        revision = stored.revision;
      if (!config || error)
        throw new ChatSpeechUnitError(
          "外部朗读服务尚未设置，请在语音设置中检查。",
        );
      const { state, key } = readKey();
      if (state === "unreadable")
        throw new ChatSpeechUnitError(
          "已保存的 API Key 无法读取，请在语音设置中重新填写。",
        );
      const own = new AbortController(),
        stop = () => own.abort();
      signal.addEventListener("abort", stop, { once: true });
      inflight.get(input.utteranceId)?.abort();
      inflight.set(input.utteranceId, own);
      try {
        const audio = await requestServiceSpeech({
          fetch: options.fetch,
          ...config,
          key,
          text: input.text,
          speed: input.rate,
          signal: own.signal,
          ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        });
        // A stop, or a service changed while this unit was out: its audio is not played.
        if (
          !audio ||
          own.signal.aborted ||
          disposed ||
          stored.revision !== revision
        )
          return null;
        const samples = toInt16(
          treat(audio.samples, audio.sampleRate, input.effect),
        );
        return {
          samples,
          sampleRate: audio.sampleRate,
          durationMs: (samples.length / audio.sampleRate) * 1000,
        };
      } catch (e) {
        if (own.signal.aborted || disposed) return null;
        throw new ChatSpeechUnitError(
          e instanceof SpeechServiceError
            ? failureText(e)
            : "外部朗读服务未能完成这次朗读，请稍后重试。",
        );
      } finally {
        signal.removeEventListener("abort", stop);
        if (inflight.get(input.utteranceId) === own)
          inflight.delete(input.utteranceId);
      }
    },
    cancel(jobId: string) {
      inflight.get(jobId)?.abort();
      inflight.delete(jobId);
    },
    async request(raw: unknown): Promise<ChatSpeechServiceReply> {
      const input = plain(raw);
      if (!input || typeof input.type !== "string")
        return bad("invalid", "外部朗读服务请求无效。");
      if (disposed) return bad("disposed", "朗读服务已关闭。");
      if (input.type === "state")
        return exact(input, ["type"])
          ? ok()
          : bad("invalid", "外部朗读服务请求无效。");
      if (!["save", "clear-key", "remove"].includes(input.type))
        return bad("invalid", "外部朗读服务请求无效。");
      return serial(async (): Promise<ChatSpeechServiceReply> => {
        if (disposed) return bad("disposed", "朗读服务已关闭。");
        const save = input.type === "save";
        if (
          !(save
            ? exact(input, ["type", "expectedRevision", "config"]) ||
              exact(input, ["type", "expectedRevision", "config", "key"])
            : exact(input, ["type", "expectedRevision"])) ||
          !isRevision(input.expectedRevision)
        )
          return bad("invalid", "外部朗读服务请求无效。");
        let config: ChatSpeechServiceConfig | null = null,
          key: Buffer | null = null;
        if (save) {
          const checked = checkChatSpeechServiceConfig(input.config);
          if (!checked.value) return bad("invalid", checked.message);
          config = checked.value;
          if (Object.hasOwn(input, "key")) {
            const entered = checkChatSpeechServiceKey(input.key);
            if (entered.value === undefined)
              return bad("invalid", entered.message);
            if (!secrets.protects())
              return bad(
                "storage",
                "系统安全存储不可用，未保存 API Key；原有设置保持不变。",
              );
            try {
              key = secrets.encrypt(entered.value);
            } catch {
              return bad("storage", "API Key 未能加密保存；原有设置保持不变。");
            }
          } else if (
            stored.key &&
            stored.config &&
            chatSpeechServiceOrigin(stored.config.baseURL) !==
              chatSpeechServiceOrigin(config.baseURL)
          ) {
            return bad(
              "invalid",
              "服务地址换了主机：请重新填写 API Key，或先清除已保存的密钥。",
            );
          } else key = stored.key;
        } else if (input.type === "clear-key") config = stored.config; // `remove` keeps both null.
        if (input.expectedRevision !== stored.revision)
          return bad(
            "conflict",
            "外部朗读服务设置已变化，请重新读取后再保存。",
          );
        if (blocked) return bad("storage", unsafe);
        try {
          await commit(config, key);
        } catch {
          return bad("storage", "外部朗读服务设置未能保存，请检查磁盘后重试。");
        }
        announce();
        return ok();
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const own of inflight.values()) own.abort();
      inflight.clear();
    },
  };
}

/** The local voices and the service as one engine for the controller. Each voice reads with its own
 *  engine only: the controller never lets the service stand in for a local voice, nor the reverse. */
export function withChatSpeechService(
  local: { readonly engine: Engine; voices(): readonly ChatSpeechVoice[] },
  service: ChatSpeechService,
) {
  const remote = (voiceId: string | undefined) => voiceId === VOICE_ID;
  const engine: Engine = {
    availability: () => {
      const own = local.engine.availability();
      return own.available || !service.usable() ? own : { available: true };
    },
    synthesize: (input, signal) =>
      remote(input.voiceId)
        ? service.synthesize(input, signal)
        : local.engine.synthesize(input, signal),
    cancel: (jobId) => {
      local.engine.cancel(jobId);
      service.cancel(jobId);
    },
    // The service has nothing to load; warming it would only load a local model it will not use.
    warm: (voiceId) => {
      if (!remote(voiceId)) local.engine.warm?.(voiceId);
    },
    suspend: () => local.engine.suspend?.(),
  };
  return {
    engine,
    voices: (): ChatSpeechVoice[] => [...local.voices(), ...service.voices()],
  };
}

/** The vendored comm-channel effect (the worker requires the same file), or none. */
export function loadSpeechEffect(
  path: string,
): ChatSpeechServiceOptions["effect"] {
  try {
    const mod = createRequire(path)(path) as {
      applyCommChannel(
        samples: Float32Array,
        sampleRate: number,
        options: { preset: string },
      ): Float32Array;
    };
    if (typeof mod.applyCommChannel !== "function") return undefined;
    return (samples, sampleRate, preset) =>
      mod.applyCommChannel(samples, sampleRate, { preset });
  } catch {
    return undefined;
  }
}
