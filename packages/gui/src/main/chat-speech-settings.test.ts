// @vitest-environment node
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CHAT_SPEECH_SETTINGS, type ChatSpeechSettings } from "../shared/chat-speech.js";
import { createChatSpeechSettingsStore } from "./chat-speech-settings.js";

const roots: string[] = [];
const ownedLinks: string[] = [];
const selected: ChatSpeechSettings = { enabled: true, voiceId: "fixture-mandarin", rate: 1.1, volume: 0.35, effect: "none" };

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), "herta-chat-speech-settings-"));
  roots.push(root);
  const file = join(root, "settings", "chat-speech.json");
  return { root, file, store: createChatSpeechSettingsStore(file) };
}

afterEach(async () => {
  // Remove only the link entries we created, before recursively cleaning our fixture.
  for (const link of ownedLinks.splice(0)) {
    if ((await fs.lstat(link)).isSymbolicLink()) await fs.unlink(link);
  }
  for (const root of roots.splice(0)) {
    const absolute = resolve(root), rel = relative(resolve(tmpdir()), absolute);
    if (!rel || isAbsolute(rel) || rel.startsWith("..") || !basename(absolute).startsWith("herta-chat-speech-settings-")
      || (await fs.lstat(absolute)).isSymbolicLink()) throw new Error("Unsafe speech fixture cleanup");
    await fs.rm(absolute, { recursive: true, force: true });
  }
});

describe("chat speech settings persistence", () => {
  it("reads enabled defaults without creating storage and persists an explicit save across restart", async () => {
    const f = await fixture();
    expect(await f.store.read()).toEqual({ revision: 0, value: DEFAULT_CHAT_SPEECH_SETTINGS });
    expect(await fs.readdir(f.root)).toEqual([]);
    expect(DEFAULT_CHAT_SPEECH_SETTINGS).toMatchObject({ enabled: true, voiceId: "herta-e72" });

    const saved = await f.store.write(0, selected);
    expect(saved).toEqual({ revision: 1, value: selected });
    expect(JSON.parse(await fs.readFile(f.file, "utf8"))).toEqual({ schemaVersion: 1, revision: 1, value: selected });
    expect(await createChatSpeechSettingsStore(f.file).read()).toEqual(saved);
    expect(await fs.readdir(dirname(f.file))).toEqual(["chat-speech.json"]);
  });

  it("keeps an explicitly disabled setting across restart despite enabled defaults", async () => {
    const f = await fixture();
    const value = { ...selected, enabled: false };
    await f.store.write(0, value);
    expect((await createChatSpeechSettingsStore(f.file).read()).value).toEqual(value);
  });

  it("rejects a stale save after an external edit even when the on-disk revision was not incremented", async () => {
    const f = await fixture();
    await f.store.read();
    const saved = await f.store.write(0, selected);
    const external = { ...selected, voiceId: "external-voice", rate: 0.9 };
    const original = JSON.stringify({ schemaVersion: 1, revision: saved.revision, value: external });
    await fs.writeFile(f.file, original);

    await expect(f.store.write(saved.revision, { ...selected, volume: 1 })).rejects.toThrow("已变化");
    expect(await fs.readFile(f.file, "utf8")).toBe(original);
    const fresh = await f.store.read();
    expect(fresh.revision).toBeGreaterThan(saved.revision);
    expect(fresh.value).toEqual(external);
    expect(await fs.readdir(dirname(f.file))).toEqual(["chat-speech.json"]);
  });

  it("preserves corrupt bytes untouched on read and archives them before an explicit valid save", async () => {
    const f = await fixture(), original = Buffer.from("{broken synthetic settings\r\n\0", "utf8");
    await fs.mkdir(dirname(f.file));
    await fs.writeFile(f.file, original);
    const damaged = await f.store.read();
    expect(damaged.error).toBeTruthy();
    expect(damaged.value).toEqual(DEFAULT_CHAT_SPEECH_SETTINGS);
    expect(await fs.readFile(f.file)).toEqual(original);
    expect(await fs.readdir(dirname(f.file))).toEqual(["chat-speech.json"]);

    const saved = await f.store.write(damaged.revision, selected);
    expect(saved.error).toBeUndefined();
    expect(await createChatSpeechSettingsStore(f.file).read()).toEqual(saved);
    const files = await fs.readdir(dirname(f.file));
    const archives = files.filter(name => /^chat-speech\.corrupt-[\da-f-]+\.json$/.test(name));
    expect(archives).toHaveLength(1);
    expect(await fs.readFile(join(dirname(f.file), archives[0]!))).toEqual(original);
    expect(files.filter(name => name.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses a linked settings file and a linked parent directory without changing their targets", async () => {
    const f = await fixture(), target = join(f.root, "target");
    await fs.mkdir(target);
    const targetFile = join(target, "chat-speech.json");
    const original = JSON.stringify({ schemaVersion: 1, revision: 4, value: selected });
    await fs.writeFile(targetFile, original);
    await fs.mkdir(dirname(f.file));
    await fs.symlink(targetFile, f.file, "file");
    ownedLinks.push(f.file);

    expect((await f.store.read()).error).toBeTruthy();
    await expect(f.store.write(0, selected)).rejects.toThrow("unsafe-settings-file");
    expect(await fs.readFile(targetFile, "utf8")).toBe(original);

    const linkedParent = join(f.root, "linked-parent");
    await fs.symlink(target, linkedParent, process.platform === "win32" ? "junction" : "dir");
    ownedLinks.push(linkedParent);
    const throughDirectory = createChatSpeechSettingsStore(join(linkedParent, "chat-speech.json"));
    expect((await throughDirectory.read()).error).toBeTruthy();
    await expect(throughDirectory.write(0, selected)).rejects.toThrow("unsafe-settings-root");
    expect(await fs.readFile(targetFile, "utf8")).toBe(original);
    expect(await fs.readdir(target)).toEqual(["chat-speech.json"]);
  });

  it("R156 starts a profile without saved settings at the chosen 1.2 rate and keeps a saved rate", async () => {
    const f = await fixture();
    expect((await f.store.read()).value.rate).toBe(1.2);
    await fs.mkdir(dirname(f.file), { recursive: true });
    await fs.writeFile(f.file, JSON.stringify({ schemaVersion: 1, revision: 2, value: { ...selected, rate: 1 } }));
    expect((await f.store.read()).value.rate).toBe(1);
  });

  it("R155 reads a file saved before the effect field as the dry voice, adds it on the next save and rejects an unknown effect", async () => {
    const f = await fixture();
    await fs.mkdir(dirname(f.file), { recursive: true });
    const legacy = { enabled: true, voiceId: "herta-e72", rate: 1, volume: 0.5 };
    await fs.writeFile(f.file, JSON.stringify({ schemaVersion: 1, revision: 3, value: legacy }));
    const read = await f.store.read();
    expect(read).toEqual({ revision: 3, value: { ...legacy, effect: "none" } });
    const saved = await f.store.write(3, { ...legacy, effect: "terminal_textured" });
    expect(saved).toEqual({ revision: 4, value: { ...legacy, effect: "terminal_textured" } });
    expect(JSON.parse(await fs.readFile(f.file, "utf8")).value).toEqual({ ...legacy, effect: "terminal_textured" });
    const unknown = JSON.stringify({ schemaVersion: 1, revision: 5, value: { ...legacy, effect: "reverb" } });
    await fs.writeFile(f.file, unknown);
    expect((await createChatSpeechSettingsStore(f.file).read()).error).toBeTruthy();
    expect(await fs.readFile(f.file, "utf8")).toBe(unknown);
  });
});
