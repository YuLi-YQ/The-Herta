import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { packTarGz } from "../../../scripts/tar-pack.mjs";
import {
  createVoiceModelService,
  downloadVoiceModel,
  importVoiceModel,
  type FetchLike,
  VoiceModelError,
  type VoiceModelState,
  voiceModelPaths,
} from "./voice-model.js";

const BUNDLE_ID = "herta-best-e72";
const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "herta-vm-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sha = (b: Uint8Array): string =>
  createHash("sha256").update(b).digest("hex");

/** A complete bundle (every file the runtime opens) as a manifest-bearing
 *  archive, plus the pins a real build would carry. */
function makeArchive(
  opts: { release?: string; corruptFile?: boolean; salt?: number } = {},
) {
  const files: Record<string, Buffer> = {
    "model.int8-81mb.onnx": Buffer.alloc(4000, opts.salt ?? 3),
    "voices.bin": Buffer.alloc(900, 5),
    "frontend/tokens.txt": Buffer.from("a 0\n"),
    "frontend/lexicon-us-en.txt": Buffer.from("x\n"),
    "frontend/lexicon-zh.txt": Buffer.from("y\n"),
    "frontend/phone-zh.fst": Buffer.from("p"),
    "frontend/date-zh.fst": Buffer.from("d"),
    "frontend/number-zh.fst": Buffer.from("n"),
    "frontend/espeak-ng-data/phontab": Buffer.from("t"),
  };
  const manifest = {
    schema: 1,
    release: opts.release ?? BUNDLE_ID,
    model: "model.int8-81mb.onnx",
    runtime_voice: "voices.bin",
    files: Object.entries(files).map(([path, data]) => ({
      path,
      bytes: data.length,
      sha256: sha(data),
    })),
  };
  if (opts.corruptFile === true) {
    files["frontend/tokens.txt"] = Buffer.from("tampered\n");
  }
  const entries = [
    ...Object.entries(files).map(([path, data]) => ({ path, data })),
    { path: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
  const gz = packTarGz(entries);
  const unpacked = entries.reduce((n, e) => n + e.data.length, 0);
  return {
    gz,
    archive: {
      url: "https://example.invalid/herta-best-e72.tar.gz",
      sha256: sha(gz),
      bytes: gz.length,
      unpackedBytes: unpacked,
    },
  };
}

/** A fetch that streams `buf` in `chunk`-byte pieces and honours the signal. */
function fetchOf(
  buf: Buffer,
  opts: { chunk?: number; status?: number; hangAfter?: number } = {},
): FetchLike {
  const chunk = opts.chunk ?? 1024;
  return async (_url, init) => {
    let offset = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        return new Promise<void>((resolve, reject) => {
          if (init.signal.aborted) {
            reject(new DOMException("aborted", "AbortError"));
            return;
          }
          if (opts.hangAfter !== undefined && offset >= opts.hangAfter) {
            // Never deliver more; only the abort signal ends this.
            init.signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
            return;
          }
          if (offset >= buf.length) {
            controller.close();
            resolve();
            return;
          }
          controller.enqueue(buf.subarray(offset, offset + chunk));
          offset += chunk;
          resolve();
        });
      },
    });
    return new Response(stream, { status: opts.status ?? 200 });
  };
}

describe("downloadVoiceModel", () => {
  it("downloads, verifies, extracts and swaps the bundle into place", async () => {
    const root = tmp();
    const { gz, archive } = makeArchive();
    const progress: number[] = [];
    const res = await downloadVoiceModel({
      root,
      bundleId: BUNDLE_ID,
      archive,
      fetch: fetchOf(gz, { chunk: 700 }),
      signal: new AbortController().signal,
      onProgress: (r) => progress.push(r),
    });
    expect(res.files).toBe(10);
    const p = voiceModelPaths(root, BUNDLE_ID);
    expect(existsSync(join(p.final, "model.int8-81mb.onnx"))).toBe(true);
    expect(existsSync(join(p.final, "manifest.json"))).toBe(true);
    expect(existsSync(p.installing)).toBe(false);
    expect(existsSync(p.download)).toBe(false);
    expect(progress[progress.length - 1]).toBe(archive.bytes);
  });

  it("refuses an archive whose hash is not the pinned one, leaving nothing behind", async () => {
    const root = tmp();
    const { gz, archive } = makeArchive();
    await expect(
      downloadVoiceModel({
        root,
        bundleId: BUNDLE_ID,
        archive: { ...archive, sha256: "0".repeat(64) },
        fetch: fetchOf(gz),
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toMatchObject({ reason: "hash" });
    expect(readdirSync(root)).toEqual([]);
  });

  it("cuts a download that grows past the pinned size", async () => {
    const root = tmp();
    const { gz, archive } = makeArchive();
    await expect(
      downloadVoiceModel({
        root,
        bundleId: BUNDLE_ID,
        archive: { ...archive, bytes: archive.bytes - 10 },
        fetch: fetchOf(gz, { chunk: 64 }),
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toMatchObject({ reason: "size" });
    expect(readdirSync(root)).toEqual([]);
  });

  it("reports an HTTP failure as such", async () => {
    const root = tmp();
    const { gz, archive } = makeArchive();
    await expect(
      downloadVoiceModel({
        root,
        bundleId: BUNDLE_ID,
        archive,
        fetch: fetchOf(gz, { status: 404 }),
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toMatchObject({ reason: "http" });
  });

  it("a cancel mid-stream ends as `cancelled` with the temp file gone", async () => {
    const root = tmp();
    const { gz, archive } = makeArchive();
    const ac = new AbortController();
    const p = downloadVoiceModel({
      root,
      bundleId: BUNDLE_ID,
      archive,
      fetch: fetchOf(gz, { chunk: 256, hangAfter: 512 }),
      signal: ac.signal,
      onProgress: (r) => {
        if (r >= 512) ac.abort(new DOMException("cancelled", "AbortError"));
      },
    });
    await expect(p).rejects.toMatchObject({ reason: "cancelled" });
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuses a bundle whose files do not match its own manifest", async () => {
    const root = tmp();
    const { gz, archive } = makeArchive({ corruptFile: true });
    await expect(
      downloadVoiceModel({
        root,
        bundleId: BUNDLE_ID,
        archive,
        fetch: fetchOf(gz),
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toMatchObject({ reason: "verify" });
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuses a bundle for another release", async () => {
    const root = tmp();
    const { gz, archive } = makeArchive({ release: "herta-best-e30" });
    await expect(
      downloadVoiceModel({
        root,
        bundleId: BUNDLE_ID,
        archive,
        fetch: fetchOf(gz),
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toBeInstanceOf(VoiceModelError);
  });

  it("a previously installed bundle survives a failed download", async () => {
    const root = tmp();
    const good = makeArchive();
    const base = {
      root,
      bundleId: BUNDLE_ID,
      signal: new AbortController().signal,
      onProgress: () => undefined,
    };
    await downloadVoiceModel({
      ...base,
      archive: good.archive,
      fetch: fetchOf(good.gz),
    });
    const bad = makeArchive({ corruptFile: true });
    await expect(
      downloadVoiceModel({
        ...base,
        archive: bad.archive,
        fetch: fetchOf(bad.gz),
      }),
    ).rejects.toMatchObject({ reason: "verify" });
    expect(
      existsSync(join(voiceModelPaths(root, BUNDLE_ID).final, "voices.bin")),
    ).toBe(true);
  });
});

describe("createVoiceModelService", () => {
  function service(
    fetch: FetchLike,
    archive: ReturnType<typeof makeArchive>["archive"],
    extra: { beforeRemove?: () => void; afterChange?: () => void } = {},
  ) {
    const root = tmp();
    const changes: VoiceModelState[] = [];
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive,
      fetch,
      onChange: (s) => changes.push(s),
      log: () => undefined,
      progressEveryMs: 0,
      ...extra,
    });
    return { svc, root, changes };
  }

  it("absent → downloading (with progress) → ready, then remove → absent", async () => {
    const { gz, archive } = makeArchive();
    let after = 0;
    let before = 0;
    const { svc, changes, root } = service(
      fetchOf(gz, { chunk: 500 }),
      archive,
      {
        afterChange: () => {
          after += 1;
        },
        beforeRemove: () => {
          before += 1;
        },
      },
    );
    expect((await svc.state()).phase).toBe("absent");
    const end = await svc.download();
    expect(end.phase).toBe("ready");
    expect(changes[0]?.phase).toBe("downloading");
    expect(
      changes.some((c) => c.phase === "downloading" && c.receivedBytes > 0),
    ).toBe(true);
    expect(changes[changes.length - 1]?.phase).toBe("ready");
    expect(after).toBe(1);
    // A second download is a no-op on a ready bundle.
    expect((await svc.download()).phase).toBe("ready");
    const gone = await svc.remove();
    expect(gone.phase).toBe("absent");
    expect(before).toBe(1);
    expect(after).toBe(2);
    expect(existsSync(voiceModelPaths(root, BUNDLE_ID).final)).toBe(false);
  });

  it("a failed download reports its reason and a retry can succeed", async () => {
    const { gz, archive } = makeArchive();
    let calls = 0;
    const fetch: FetchLike = (url, init) => {
      calls += 1;
      return fetchOf(gz, { status: calls === 1 ? 500 : 200 })(url, init);
    };
    const { svc } = service(fetch, archive);
    const first = await svc.download();
    expect(first.phase).toBe("failed");
    expect(first.error).toBe("http");
    expect((await svc.state()).phase).toBe("failed");
    const second = await svc.download();
    expect(second.phase).toBe("ready");
  });

  it("cancel ends the download as absent, not failed", async () => {
    const { gz, archive } = makeArchive();
    const { svc, changes } = service(
      fetchOf(gz, { chunk: 256, hangAfter: 512 }),
      archive,
    );
    const p = svc.download();
    // Let the first chunks land, then cancel.
    await new Promise((r) => setTimeout(r, 30));
    svc.cancel();
    const end = await p;
    expect(end.phase).toBe("absent");
    expect(end.error).toBe("cancelled");
    expect(changes[changes.length - 1]?.phase).toBe("absent");
  });

  it("concurrent download() calls share one run", async () => {
    const { gz, archive } = makeArchive();
    const { svc } = service(fetchOf(gz), archive);
    const [a, b] = await Promise.all([svc.download(), svc.download()]);
    expect(a.phase).toBe("ready");
    expect(b.phase).toBe("ready");
  });

  // The bundle is looked at asynchronously now (the service runs on the
  // app's main thread, ADR 0068), inside the download's own slot: a remove
  // that lands during that look stops the download before any fetch.
  it("a remove during download()'s first look fetches nothing", async () => {
    const { gz, archive } = makeArchive();
    let fetched = 0;
    const fetch: FetchLike = (url, init) => {
      fetched += 1;
      return fetchOf(gz)(url, init);
    };
    const { svc, changes } = service(fetch, archive);
    const started = svc.download();
    const gone = await svc.remove();
    expect((await started).phase).toBe("absent");
    expect(gone.phase).toBe("absent");
    expect(fetched).toBe(0);
    expect(changes.some((c) => c.phase === "downloading")).toBe(false);
  });
});

describe("createVoiceModelService — leftovers are swept at start (ADR 0061 §4.4)", () => {
  it("removes a crashed install's .installing and .download when the service is made, and leaves the bundle alone", async () => {
    const root = tmp();
    const p = voiceModelPaths(root, BUNDLE_ID);
    mkdirSync(p.installing, { recursive: true });
    writeFileSync(join(p.installing, "part"), "1");
    writeFileSync(p.download, "partial");
    mkdirSync(p.final, { recursive: true });
    writeFileSync(join(p.final, "keep"), "k");
    const { archive } = makeArchive();
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive,
      fetch: fetchOf(Buffer.alloc(0)),
      onChange: () => undefined,
      log: () => undefined,
    });
    await svc.sweep();
    expect(existsSync(p.installing)).toBe(false);
    expect(existsSync(p.download)).toBe(false);
    expect(existsSync(join(p.final, "keep"))).toBe(true);
  });
});

describe("R183 local archive and recoverable replacement", () => {
  const base = (
    root: string,
    archive: ReturnType<typeof makeArchive>["archive"],
  ) => ({
    root,
    bundleId: BUNDLE_ID,
    archive,
    signal: new AbortController().signal,
    onProgress: () => undefined,
  });
  async function installed(root: string) {
    const first = makeArchive();
    await downloadVoiceModel({
      ...base(root, first.archive),
      fetch: fetchOf(first.gz),
    });
    return voiceModelPaths(root, BUNDLE_ID);
  }
  function localArchive(gz: Buffer): string {
    const path = join(tmp(), "selected.tar.gz");
    writeFileSync(path, gz);
    return path;
  }
  it("imports the exact local archive without fetching or modifying the selected file", async () => {
    const root = tmp(),
      good = makeArchive(),
      path = localArchive(good.gz),
      progress: number[] = [];
    const result = await importVoiceModel({
      ...base(root, good.archive),
      path,
      onProgress: (received) => progress.push(received),
    });
    expect(result.files).toBe(10);
    expect(readFileSync(path)).toEqual(good.gz);
    expect(
      readFileSync(
        join(voiceModelPaths(root, BUNDLE_ID).final, "model.int8-81mb.onnx"),
      )[0],
    ).toBe(3);
    expect(progress.at(-1)).toBe(good.archive.bytes);
  });
  it("rejects wrong local size and same-size wrong hash without replacing an existing model", async () => {
    const root = tmp(),
      p = await installed(root),
      good = makeArchive();
    await expect(
      importVoiceModel({
        ...base(root, good.archive),
        path: localArchive(Buffer.alloc(1)),
      }),
    ).rejects.toMatchObject({ reason: "size" });
    await expect(
      importVoiceModel({
        ...base(root, good.archive),
        path: localArchive(Buffer.alloc(good.archive.bytes)),
      }),
    ).rejects.toMatchObject({ reason: "hash" });
    expect(readFileSync(join(p.final, "model.int8-81mb.onnx"))[0]).toBe(3);
    expect(existsSync(p.previous)).toBe(false);
  });
  it("checks a late cancel after validation and worker release, keeping the old model", async () => {
    const root = tmp(),
      p = await installed(root),
      next = makeArchive({ salt: 9 }),
      ac = new AbortController();
    let released = 0;
    await expect(
      importVoiceModel({
        ...base(root, next.archive),
        path: localArchive(next.gz),
        signal: ac.signal,
        beforeReplace: () => {
          released++;
          ac.abort();
        },
      }),
    ).rejects.toMatchObject({ reason: "cancelled" });
    expect(released).toBe(1);
    expect(readFileSync(join(p.final, "model.int8-81mb.onnx"))[0]).toBe(3);
    expect(existsSync(p.installing)).toBe(false);
    expect(existsSync(p.previous)).toBe(false);
  });
  it("keeps a valid old model and exposes the import failure independently", async () => {
    const root = tmp();
    await installed(root);
    const good = makeArchive();
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: fetchOf(good.gz),
      onChange: () => undefined,
      log: () => undefined,
    });
    const end = await svc.importArchive(
      localArchive(Buffer.alloc(good.archive.bytes)),
    );
    expect(end).toMatchObject({
      phase: "ready",
      installed: true,
      error: "hash",
    });
    expect(end.operation).toBeUndefined();
  });
  it("exposes cancelled replacement while keeping the old model and refreshing its engine", async () => {
    const root = tmp();
    await installed(root);
    const next = makeArchive({ salt: 9 });
    let release!: () => void,
      entered!: () => void,
      refreshed = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: next.archive,
      fetch: fetchOf(next.gz),
      beforeRemove: () => {
        entered();
        return gate;
      },
      afterChange: () => {
        refreshed++;
      },
      onChange: () => undefined,
      log: () => undefined,
    });
    const pending = svc.importArchive(localArchive(next.gz));
    await reached;
    svc.cancel();
    release();
    expect(await pending).toMatchObject({
      phase: "ready",
      installed: true,
      error: "cancelled",
    });
    expect(refreshed).toBe(1);
    expect(
      readFileSync(
        join(voiceModelPaths(root, BUNDLE_ID).final, "model.int8-81mb.onnx"),
      )[0],
    ).toBe(3);
  });
  it("recovers a crash between the two commit renames before sweeping the candidate", async () => {
    const root = tmp(),
      p = await installed(root),
      good = makeArchive();
    renameSync(p.final, p.previous);
    mkdirSync(p.installing);
    writeFileSync(join(p.installing, "partial"), "next");
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: fetchOf(good.gz),
      onChange: () => undefined,
      log: () => undefined,
    });
    await svc.sweep();
    expect(await svc.state()).toMatchObject({
      phase: "ready",
      installed: true,
    });
    expect(readFileSync(join(p.final, "model.int8-81mb.onnx"))[0]).toBe(3);
    expect(existsSync(p.previous)).toBe(false);
    expect(existsSync(p.installing)).toBe(false);
  });
  it("restores the rollback copy when a post-crash final directory is incomplete", async () => {
    const root = tmp(),
      p = await installed(root),
      good = makeArchive();
    renameSync(p.final, p.previous);
    mkdirSync(p.final);
    writeFileSync(join(p.final, "partial"), "bad");
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: fetchOf(good.gz),
      onChange: () => undefined,
      log: () => undefined,
    });
    await svc.sweep();
    expect((await svc.state()).phase).toBe("ready");
    expect(existsSync(join(p.final, "partial"))).toBe(false);
    expect(existsSync(p.previous)).toBe(false);
  });
  it("releases a worker before startup recovery and notifies the engine after restoring final", async () => {
    const root = tmp(),
      p = await installed(root),
      good = makeArchive(),
      calls: string[] = [];
    renameSync(p.final, p.previous);
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: fetchOf(good.gz),
      beforeRemove: () => {
        expect(existsSync(p.final)).toBe(false);
        expect(existsSync(p.previous)).toBe(true);
        calls.push("released");
      },
      afterChange: () => {
        expect(existsSync(p.final)).toBe(true);
        calls.push("refreshed");
      },
      onChange: () => undefined,
      log: () => undefined,
    });
    await svc.sweep();
    expect((await svc.state()).installed).toBe(true);
    expect(calls).toEqual(["released", "refreshed"]);
  });
  it("does not interrupt a healthy engine when startup only discards stale staging data", async () => {
    const root = tmp(),
      p = await installed(root),
      good = makeArchive();
    let interruptions = 0;
    mkdirSync(p.installing);
    writeFileSync(join(p.installing, "partial"), "partial");
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: fetchOf(good.gz),
      beforeRecover: () => {
        interruptions++;
      },
      afterChange: () => {
        interruptions++;
      },
      onChange: () => undefined,
      log: () => undefined,
    });
    await svc.sweep();
    expect((await svc.state()).installed).toBe(true);
    expect(interruptions).toBe(0);
    expect(existsSync(p.installing)).toBe(false);
  });
  it("finishes an already committed remove on startup", async () => {
    const root = tmp(),
      p = await installed(root),
      good = makeArchive();
    renameSync(p.final, p.removing);
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: fetchOf(good.gz),
      onChange: () => undefined,
      log: () => undefined,
    });
    await svc.sweep();
    expect((await svc.state()).phase).toBe("absent");
    expect(existsSync(p.removing)).toBe(false);
  });
  it("refuses a junction as the model root without touching its target", async () => {
    const container = tmp(),
      outside = tmp(),
      root = join(container, "linked"),
      good = makeArchive();
    writeFileSync(join(outside, "keep.txt"), "keep");
    symlinkSync(outside, root, "junction");
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: fetchOf(good.gz),
      onChange: () => undefined,
      log: () => undefined,
    });
    expect(await svc.download()).toMatchObject({
      phase: "failed",
      error: "disk",
      installed: false,
    });
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
  });
  it("refuses an imported file reached through a directory junction", async () => {
    const container = tmp(),
      source = tmp(),
      root = tmp(),
      good = makeArchive();
    writeFileSync(join(source, "voice.tar.gz"), good.gz);
    symlinkSync(source, join(container, "linked"), "junction");
    await expect(
      importVoiceModel({
        ...base(root, good.archive),
        path: join(container, "linked", "voice.tar.gz"),
      }),
    ).rejects.toMatchObject({ reason: "disk" });
    expect(readFileSync(join(source, "voice.tar.gz"))).toEqual(good.gz);
    expect(readdirSync(root)).toEqual([]);
  });
  it("reserves removal across its asynchronous worker release so a new download cannot race", async () => {
    const root = tmp();
    await installed(root);
    const good = makeArchive();
    let fetched = 0,
      release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const svc = createVoiceModelService({
      root,
      bundleId: BUNDLE_ID,
      archive: good.archive,
      fetch: async (...args) => {
        fetched++;
        return fetchOf(good.gz)(...args);
      },
      beforeRemove: () => gate,
      onChange: () => undefined,
      log: () => undefined,
    });
    const removing = svc.remove(),
      joined = svc.download();
    expect(joined).toBe(removing);
    release();
    expect((await joined).phase).toBe("absent");
    expect(fetched).toBe(0);
  });
});
