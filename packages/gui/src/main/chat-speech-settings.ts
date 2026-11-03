import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { DEFAULT_CHAT_SPEECH_SETTINGS, type ChatSpeechSettings, type ChatSpeechSettingsRecord } from "../shared/chat-speech.js";
import { parseChatSpeechSettings } from "./chat-speech-controller.js";

const LIMIT = 16 * 1024;
const damaged = "语音设置无法读取，已暂停朗读。保存有效设置时会先保留损坏原件。";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const same = (a: import("node:fs").Stats, b: import("node:fs").Stats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.nlink === b.nlink;

/** Small local preference file. No provider keys, source text or generated audio. */
export function createChatSpeechSettingsStore(file: string) {
  let tail: Promise<unknown> = Promise.resolve();
  let fingerprint: string | undefined, revision = 0;
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work); tail = result.catch(() => undefined); return result;
  };
  async function capture(): Promise<Buffer | undefined> {
    let root: import("node:fs").Stats;
    try { root = await fs.lstat(dirname(file)); } catch (e) { if (missing(e)) return undefined; throw e; }
    if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("unsafe-settings-root");
    let before: import("node:fs").Stats;
    try { before = await fs.lstat(file); } catch (e) { if (missing(e)) return undefined; throw e; }
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > LIMIT) throw new Error("unsafe-settings-file");
    const handle = await fs.open(file, "r");
    try {
      const opened = await handle.stat(); if (!same(before, opened)) throw new Error("settings-changed");
      const bytes = Buffer.alloc(LIMIT + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      const after = await handle.stat(), named = await fs.lstat(file);
      if (bytesRead !== before.size || bytesRead > LIMIT || !same(opened, after) || !same(after, named) || named.isSymbolicLink()) throw new Error("settings-changed");
      return bytes.subarray(0, bytesRead);
    } finally { await handle.close(); }
  }
  function decode(bytes: Buffer | undefined): ChatSpeechSettingsRecord {
    const nextFingerprint = bytes ? digest(bytes) : "missing";
    if (fingerprint !== undefined && nextFingerprint !== fingerprint) revision++;
    fingerprint = nextFingerprint;
    if (!bytes) return { revision, value: { ...DEFAULT_CHAT_SPEECH_SETTINGS } };
    try {
      const data: unknown = JSON.parse(bytes.toString("utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
      const record = data as Record<string, unknown>, value = parseChatSpeechSettings(record.value);
      if (record.schemaVersion !== 1 || !value || !Number.isSafeInteger(record.revision) || (record.revision as number) < 0) throw Error();
      revision = Math.max(revision, record.revision as number);
      return { revision, value };
    } catch { return { revision, value: { ...DEFAULT_CHAT_SPEECH_SETTINGS }, error: damaged }; }
  }
  return {
    read: () => serial(async (): Promise<ChatSpeechSettingsRecord> => {
      try { return decode(await capture()); }
      catch { return { revision, value: { ...DEFAULT_CHAT_SPEECH_SETTINGS }, error: "语音设置位置无法安全读取，原文件未改动。" }; }
    }),
    write: (expectedRevision: number, raw: ChatSpeechSettings) => serial(async (): Promise<ChatSpeechSettingsRecord> => {
      const value = parseChatSpeechSettings(raw); if (!value) throw new Error("语音设置不符合要求。");
      const before = await capture(), current = decode(before);
      if (!Number.isSafeInteger(expectedRevision) || current.revision !== expectedRevision) throw new Error("语音设置已变化，请重新读取后保存。");
      await fs.mkdir(dirname(file), { recursive: true });
      const root = await fs.lstat(dirname(file)); if (root.isSymbolicLink() || !root.isDirectory()) throw Error("语音设置位置不可用。");
      if (current.error && before) {
        const old = (await fs.readdir(dirname(file))).filter(name => name.startsWith("chat-speech.corrupt-") && name.endsWith(".json"));
        if (old.length >= 8) throw Error("损坏语音设置的保留记录已达上限，请先整理。");
        await fs.writeFile(join(dirname(file), `chat-speech.corrupt-${randomUUID()}.json`), before, { flag: "wx", mode: 0o600 });
      }
      const next = { schemaVersion: 1, revision: revision + 1, value };
      const bytes = Buffer.from(JSON.stringify(next));
      const temporary = join(dirname(file), `.chat-speech-${randomUUID()}.tmp`);
      try {
        const handle = await fs.open(temporary, "wx", 0o600);
        try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
        const latest = await capture();
        if ((latest ? digest(latest) : "missing") !== fingerprint) throw Error("语音设置已变化，未覆盖新内容。");
        await fs.rename(temporary, file);
        revision = next.revision; fingerprint = digest(bytes);
        return { revision, value };
      } finally { await fs.unlink(temporary).catch(() => undefined); }
    }),
  };
}
