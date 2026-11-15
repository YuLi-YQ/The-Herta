import type { ChatVoiceModelReply, ChatVoiceModelRequest, ChatVoiceModelSnapshot } from "../shared/chat-voice-model.js";
import { createVoiceModelService, type FetchLike, type VoiceModelArchive, type VoiceModelService, type VoiceModelState } from "./tts/voice-model.js";

export interface ChatVoiceModelControllerOptions {
  readonly root: string;
  readonly bundleId: string;
  readonly archive: VoiceModelArchive;
  readonly fetch: FetchLike;
  /** Main-owned selector. Renderer never supplies a file path. */
  readonly pickArchive: () => Promise<string | null>;
  readonly builtInInstalled: () => Promise<boolean>;
  readonly runtimeAvailable: () => boolean;
  readonly beforeChange: () => void | Promise<void>;
  readonly afterChange: () => void;
  readonly emit: (snapshot: ChatVoiceModelSnapshot) => void;
  readonly legacyState?: (state: VoiceModelState) => void;
  readonly log?: (line: string) => void;
}

function requestOf(input: unknown): ChatVoiceModelRequest | null {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const prototype = Object.getPrototypeOf(input), keys = Reflect.ownKeys(input);
    if ((prototype !== Object.prototype && prototype !== null) || keys.length !== 1 || keys[0] !== "type") return null;
    const descriptor = Object.getOwnPropertyDescriptor(input, "type");
    if (!descriptor || !("value" in descriptor)) return null;
    const type: unknown = descriptor.value;
    return type === "state" || type === "download" || type === "import" || type === "cancel" || type === "remove" ? { type } : null;
  } catch { return null; }
}

/** Separate from the dormant realtime/cloud voice settings. No operation starts at construction. */
export function createChatVoiceModelController(options: ChatVoiceModelControllerOptions) {
  let service: VoiceModelService | null = null;
  let disposed = false, revision = 0, pickerPending = false, pickerGeneration = 0;
  let builtIn: Promise<boolean> | null = null;
  let last: ChatVoiceModelSnapshot = { revision: 0, phase: "absent", receivedBytes: 0, totalBytes: options.archive.bytes,
    unpackedBytes: options.archive.unpackedBytes, source: "none", userInstalled: false, builtInInstalled: false, runtimeAvailable: false };
  const readBuiltIn = () => builtIn ??= options.builtInInstalled().catch(() => false);
  const read = async (state?: VoiceModelState): Promise<ChatVoiceModelSnapshot> => {
    const issued = ++revision;
    const value = state ?? await getService().state();
    const builtin = await readBuiltIn();
    const user = value.installed ?? value.phase === "ready";
    const operation = value.operation ?? (pickerPending ? "import" as const : undefined);
    const snapshot: ChatVoiceModelSnapshot = {
      revision: issued, phase: operation ? "downloading" : value.phase === "absent" && builtin ? "ready" : value.phase,
      receivedBytes: value.receivedBytes, totalBytes: value.totalBytes, unpackedBytes: value.unpackedBytes,
      ...(operation ? { operation } : {}), ...(value.error ? { error: value.error } : {}),
      source: user ? "user" : builtin ? "built-in" : "none", userInstalled: user, builtInInstalled: builtin,
      runtimeAvailable: options.runtimeAvailable(),
    };
    if (issued > last.revision) last = snapshot;
    return snapshot;
  };
  const publish = (state?: VoiceModelState) => {
    if (disposed) return;
    void read(state).then(snapshot => { if (!disposed && snapshot.revision === last.revision) options.emit(snapshot); }).catch(() => { /* Next state request can retry. */ });
  };
  function getService(): VoiceModelService {
    if (service) return service;
    service = createVoiceModelService({
      root: options.root, bundleId: options.bundleId, archive: options.archive, fetch: options.fetch,
      onChange: state => { if (!disposed) { options.legacyState?.(state); publish(state); } },
      beforeRemove: options.beforeChange,
      afterChange: () => { if (!disposed) { options.afterChange(); publish(); } },
      ...(options.log ? { log: options.log } : {}),
    });
    return service;
  }
  const rejected = async (message: string): Promise<ChatVoiceModelReply> => ({ ok: false, message, snapshot: await read() });
  return {
    /** Legacy realtime voice, if enabled, shares this same disk owner instead of racing it. */
    service: getService,
    async request(input: unknown): Promise<ChatVoiceModelReply> {
      if (disposed) return { ok: false, message: "音色管理已关闭。", snapshot: last };
      const request = requestOf(input);
      if (!request) return { ok: false, message: "无效的音色操作。", snapshot: last };
      try {
        if (request.type === "state") return { ok: true, snapshot: await read() };
        if (request.type === "cancel") {
          ++pickerGeneration; service?.cancel();
          return { ok: true, snapshot: await read() };
        }
        if (pickerPending) return rejected("请先完成或取消文件选择。");
        if (request.type === "import") {
          // The picker itself owns the slot. A cancel/dispose while it is open invalidates its result.
          pickerPending = true;
          const generation = ++pickerGeneration;
          try {
            const current = await getService().state();
            if (current.operation || current.phase === "downloading") return rejected("音色操作正在进行，请稍后重试。");
            if (generation !== pickerGeneration) return { ok: true, pickerCancelled: true, snapshot: await read(current) };
            publish(current);
            const path = await options.pickArchive();
            if (disposed) return { ok: false, message: "音色管理已关闭。", snapshot: last };
            pickerPending = false;
            if (path === null || generation !== pickerGeneration) return { ok: true, pickerCancelled: true, snapshot: await read() };
            return { ok: true, snapshot: await read(await getService().importArchive(path)) };
          } finally { pickerPending = false; publish(); }
        }
        if (request.type === "remove") {
          const current = await read();
          if (!current.userInstalled && !current.operation) return rejected("没有可移除的用户音色副本；安装包内置文件会保留。");
          return { ok: true, snapshot: await read(await getService().remove()) };
        }
        return { ok: true, snapshot: await read(await getService().download()) };
      } catch {
        return { ok: false, message: "音色操作未完成，请重试。", snapshot: await read().catch(() => last) };
      }
    },
    dispose() { disposed = true; ++pickerGeneration; service?.cancel(); },
  };
}
