// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generateSealedPackKeys,
  parseSealedPackKeys,
  parseSealedPackSigningKeys,
  sealVoicePack,
} from "./sealed-voice-pack.js";
import {
  bundledVoicePackKeys,
  createVoicePackRuntime,
} from "./voice-pack-runtime.js";

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "herta-voice-runtime-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const EXPECT = {
  pack: "test-voice",
  kind: "kokoro",
  files: ["model.onnx", "voices.bin"],
} as const;
const WEIGHTS = ["model.onnx", "voices.bin"] as const;

async function pack() {
  const { app, build } = generateSealedPackKeys();
  const model = tmp();
  for (const [path, text] of [
    ["model.onnx", "weights"],
    ["voices.bin", "speakers"],
    ["frontend/tokens.txt", "a 1"],
    ["frontend/espeak-ng-data/phontab", "data"],
  ] as const) {
    const at = join(model, ...path.split("/"));
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
  }
  const out = join(tmp(), "test.hvpack");
  await sealVoicePack({
    dir: model,
    out,
    pack: "test-voice",
    kind: "kokoro",
    keys: parseSealedPackSigningKeys(build),
  });
  return { keys: parseSealedPackKeys(app), out };
}

function runtimeAt(
  root: string,
  keys: ReturnType<typeof parseSealedPackKeys> | null,
) {
  const log = vi.fn();
  return { log, runtime: createVoicePackRuntime({ root, keys, log }) };
}

/** Every file under `dir`, as "/"-joined paths relative to it. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(dir, join(entry.parentPath, entry.name)).split("\\").join("/"),
    )
    .sort();
}

describe("R193 voice pack runtime", () => {
  it("prepares a fresh directory per start, deletes the weights once loaded and the rest on release", async () => {
    const { keys, out } = await pack();
    const root = join(tmp(), "voice-runtime");
    const { runtime } = runtimeAt(root, keys);
    expect(runtime.enabled).toBe(true);
    expect(runtime.check(out, EXPECT)).toBe(true);
    const first = await runtime.prepare(
      out,
      EXPECT,
      WEIGHTS,
      new AbortController().signal,
    );
    const second = await runtime.prepare(
      out,
      EXPECT,
      WEIGHTS,
      new AbortController().signal,
    );
    expect(first.root).not.toBe(second.root);
    expect(relative(root, first.root).split(/[\\/]/)).toHaveLength(2);
    expect(readFileSync(join(first.root, "model.onnx"), "utf8")).toBe(
      "weights",
    );
    first.loaded();
    await vi.waitFor(() =>
      expect(filesUnder(first.root)).toEqual([
        "frontend/espeak-ng-data/phontab",
        "frontend/tokens.txt",
      ]),
    );
    first.release();
    await vi.waitFor(() => expect(existsSync(first.root)).toBe(false));
    first.loaded();
    first.release();
    expect(filesUnder(second.root)).toContain("model.onnx");
    second.release();
    await vi.waitFor(() => expect(existsSync(second.root)).toBe(false));
    await runtime.dispose();
    expect(readdirSync(root)).toEqual([]);
    await expect(
      runtime.prepare(out, EXPECT, WEIGHTS, new AbortController().signal),
    ).rejects.toThrow("closed");
  });

  it("leaves nothing behind when a pack fails its checks or the start is stopped", async () => {
    const { keys, out } = await pack();
    const root = join(tmp(), "voice-runtime");
    const { runtime } = runtimeAt(root, keys);
    const bytes = readFileSync(out);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    const changed = join(tmp(), "changed.hvpack");
    writeFileSync(changed, bytes);
    await expect(
      runtime.prepare(changed, EXPECT, WEIGHTS, new AbortController().signal),
    ).rejects.toThrow("changed after signing");
    const stopped = new AbortController();
    stopped.abort();
    await expect(
      runtime.prepare(out, EXPECT, WEIGHTS, stopped.signal),
    ).rejects.toThrow();
    await expect(
      runtime.prepare(
        out,
        { ...EXPECT, pack: "other" },
        WEIGHTS,
        new AbortController().signal,
      ),
    ).rejects.toThrow("a different pack");
    await expect(
      runtime.prepare(
        out,
        EXPECT,
        ["../model.onnx"],
        new AbortController().signal,
      ),
    ).rejects.toThrow("bad weight path");
    expect(filesUnder(root)).toEqual([]);
  });

  it("without keys reads no sealed pack, and logs each failed check once", async () => {
    const { keys, out } = await pack();
    const none = runtimeAt(join(tmp(), "voice-runtime"), null);
    expect(none.runtime.enabled).toBe(false);
    expect(none.runtime.check(out, EXPECT)).toBe(false);
    await expect(
      none.runtime.prepare(out, EXPECT, WEIGHTS, new AbortController().signal),
    ).rejects.toThrow("no voice pack keys");
    const { runtime, log } = runtimeAt(join(tmp(), "voice-runtime"), keys);
    const missing = join(tmp(), "absent.hvpack");
    expect(runtime.check(missing, EXPECT)).toBe(false);
    expect(runtime.check(missing, EXPECT)).toBe(false);
    expect(runtime.check(out, { ...EXPECT, kind: "vits-zh" })).toBe(false);
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      "sealed pack test-voice not used: ENOENT",
      "sealed pack test-voice not used: sealed voice pack: a different model kind",
    ]);
    // Tests are not built by electron-vite: no keys are defined.
    expect(bundledVoicePackKeys()).toBeNull();
  });

  it("sweeps what earlier runs left, never this run's directory, and never through a link", async () => {
    const { keys, out } = await pack();
    const root = join(tmp(), "voice-runtime");
    mkdirSync(join(root, "old-run", "m-1", "frontend"), { recursive: true });
    writeFileSync(
      join(root, "old-run", "m-1", "model.onnx"),
      "leftover weights",
    );
    writeFileSync(join(root, "stray.tmp"), "x");
    const outside = tmp();
    writeFileSync(join(outside, "keep.txt"), "not ours");
    symlinkSync(outside, join(root, "linked"), "junction");
    const { runtime } = runtimeAt(root, keys);
    const current = await runtime.prepare(
      out,
      EXPECT,
      WEIGHTS,
      new AbortController().signal,
    );
    expect(await runtime.sweep()).toEqual({ removed: 3, failed: 0 });
    expect(readdirSync(root)).toHaveLength(1);
    expect(existsSync(join(current.root, "model.onnx"))).toBe(true);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("not ours");
    expect(await runtime.sweep()).toEqual({ removed: 0, failed: 0 });
    expect(
      await runtimeAt(join(tmp(), "absent"), keys).runtime.sweep(),
    ).toEqual({ removed: 0, failed: 0 });
  });

  it("refuses a runtime directory that is itself a link", async () => {
    const { keys, out } = await pack();
    const target = tmp();
    writeFileSync(join(target, "keep.txt"), "not ours");
    const root = join(tmp(), "voice-runtime");
    symlinkSync(target, root, "junction");
    const { runtime, log } = runtimeAt(root, keys);
    expect(await runtime.sweep()).toEqual({ removed: 0, failed: 1 });
    await expect(
      runtime.prepare(out, EXPECT, WEIGHTS, new AbortController().signal),
    ).rejects.toThrow("not a plain directory");
    expect(readdirSync(target)).toEqual(["keep.txt"]);
    expect(log).toHaveBeenCalledWith(
      "the voice runtime directory is not a plain directory; left alone",
    );
  });
});
