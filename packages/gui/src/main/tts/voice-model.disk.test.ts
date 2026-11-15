import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { packTarGz } from "../../../scripts/tar-pack.mjs";

/**
 * A full disk during the download (2026-09-10). Its own file: the hoisted
 * mock of `node:fs/promises` must not reach the sibling suite, whose
 * downloads write real files. Same shape as the persister's fuse test:
 * `vi.hoisted` state, `importOriginal` for everything but `open`.
 */
const state = vi.hoisted(() => ({
  failWrite: false,
  failCommit: false,
  failRollback: false,
  afterMoveOld: null as (() => void) | null,
  afterCommit: null as (() => void) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    default: real,
    rename: async (...args: Parameters<typeof real.rename>) => {
      if (state.failCommit && String(args[0]).endsWith(".installing"))
        throw Object.assign(new Error("commit failure"), { code: "EIO" });
      if (state.failRollback && String(args[0]).endsWith(".previous"))
        throw Object.assign(new Error("rollback failure"), { code: "EIO" });
      await real.rename(...args);
      if (String(args[1]).endsWith(".previous")) state.afterMoveOld?.();
      if (String(args[0]).endsWith(".installing")) state.afterCommit?.();
    },
    open: async (...args: Parameters<typeof real.open>) => {
      const fh = await real.open(...args);
      if (!state.failWrite) return fh;
      return new Proxy(fh, {
        get(target, prop, receiver) {
          if (prop === "write") {
            return async () => {
              const err = new Error(
                "ENOSPC: no space left on device, write",
              ) as NodeJS.ErrnoException;
              err.code = "ENOSPC";
              throw err;
            };
          }
          const v = Reflect.get(target, prop, receiver);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
    },
  };
});

const {
  downloadVoiceModel,
  importVoiceModel,
  recoverVoiceModel,
  voiceModelPaths,
} = await import("./voice-model.js");

const dirs: string[] = [];
afterEach(() => {
  state.failWrite = false;
  state.failCommit = false;
  state.failRollback = false;
  state.afterMoveOld = null;
  state.afterCommit = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("R183 replacement commit and rollback", () => {
  const bundleId = "herta-best-e72";
  const sha = (bytes: Buffer) =>
    createHash("sha256").update(bytes).digest("hex");
  const tmp = () => {
    const root = mkdtempSync(join(tmpdir(), "herta-vm-swap-"));
    dirs.push(root);
    return root;
  };
  function archive(salt: number) {
    const files: Record<string, Buffer> = {
      "model.int8-81mb.onnx": Buffer.alloc(32, salt),
      "voices.bin": Buffer.from("v"),
      "frontend/tokens.txt": Buffer.from("t"),
      "frontend/lexicon-us-en.txt": Buffer.from("e"),
      "frontend/lexicon-zh.txt": Buffer.from("c"),
      "frontend/phone-zh.fst": Buffer.from("p"),
      "frontend/date-zh.fst": Buffer.from("d"),
      "frontend/number-zh.fst": Buffer.from("n"),
      "frontend/espeak-ng-data/phontab": Buffer.from("s"),
    };
    const manifest = {
      schema: 1,
      release: bundleId,
      model: "model.int8-81mb.onnx",
      runtime_voice: "voices.bin",
      files: Object.entries(files).map(([path, data]) => ({
        path,
        bytes: data.length,
        sha256: sha(data),
      })),
    };
    const entries = [
      ...Object.entries(files).map(([path, data]) => ({ path, data })),
      { path: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
    ];
    const bytes = packTarGz(entries);
    return {
      bytes,
      pin: {
        url: "https://example.invalid/model",
        sha256: sha(bytes),
        bytes: bytes.length,
        unpackedBytes: entries.reduce(
          (sum, entry) => sum + entry.data.length,
          0,
        ),
      },
    };
  }
  async function scenario() {
    const root = tmp(),
      old = archive(3),
      next = archive(9),
      ac = new AbortController();
    await downloadVoiceModel({
      root,
      bundleId,
      archive: old.pin,
      fetch: async () => new Response(new Uint8Array(old.bytes)),
      signal: ac.signal,
      onProgress: () => undefined,
    });
    const path = join(tmp(), "next.tar.gz");
    writeFileSync(path, next.bytes);
    return {
      root,
      p: voiceModelPaths(root, bundleId),
      ac,
      options: {
        root,
        bundleId,
        archive: next.pin,
        path,
        signal: ac.signal,
        onProgress: () => undefined,
      },
    };
  }
  it("restores the previous directory when the new directory rename fails", async () => {
    const { p, options } = await scenario();
    state.failCommit = true;
    await expect(importVoiceModel(options)).rejects.toMatchObject({
      reason: "disk",
    });
    expect(readFileSync(join(p.final, "model.int8-81mb.onnx"))[0]).toBe(3);
    expect(existsSync(p.previous)).toBe(false);
    expect(existsSync(p.installing)).toBe(false);
  });
  it("preserves rollback data if restoration also fails, then recovers it on restart", async () => {
    const { root, p, options } = await scenario();
    state.failCommit = true;
    state.failRollback = true;
    await expect(importVoiceModel(options)).rejects.toMatchObject({
      reason: "disk",
    });
    expect(existsSync(p.final)).toBe(false);
    expect(readFileSync(join(p.previous, "model.int8-81mb.onnx"))[0]).toBe(3);
    state.failCommit = false;
    state.failRollback = false;
    await recoverVoiceModel(root, bundleId);
    expect(readFileSync(join(p.final, "model.int8-81mb.onnx"))[0]).toBe(3);
    expect(existsSync(p.previous)).toBe(false);
  });
  it("rolls back cancellation after moving the old directory but before commit", async () => {
    const { p, ac, options } = await scenario();
    state.afterMoveOld = () => ac.abort();
    await expect(importVoiceModel(options)).rejects.toMatchObject({
      reason: "cancelled",
    });
    expect(readFileSync(join(p.final, "model.int8-81mb.onnx"))[0]).toBe(3);
    expect(existsSync(p.previous)).toBe(false);
  });
  it("a cancel after the commit does not uninstall the committed model", async () => {
    const { p, ac, options } = await scenario();
    state.afterCommit = () => ac.abort();
    await expect(importVoiceModel(options)).resolves.toMatchObject({
      files: 10,
    });
    expect(readFileSync(join(p.final, "model.int8-81mb.onnx"))[0]).toBe(9);
    expect(existsSync(p.previous)).toBe(false);
  });
});

describe("downloadVoiceModel — the local disk saying no", () => {
  it("a write that fails with ENOSPC is reported as `disk`, not `network`", async () => {
    const root = mkdtempSync(join(tmpdir(), "herta-vm-disk-"));
    dirs.push(root);
    state.failWrite = true;
    const body = Buffer.alloc(4096, 1);
    await expect(
      downloadVoiceModel({
        root,
        bundleId: "herta-best-e72",
        archive: {
          url: "https://example.invalid/x.tar.gz",
          sha256: "0".repeat(64),
          bytes: body.length,
          unpackedBytes: 1 << 20,
        },
        fetch: async () => new Response(body, { status: 200 }),
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toMatchObject({ reason: "disk" });
  });
});
