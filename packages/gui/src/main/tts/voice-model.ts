import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { finished } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { errorMessage, isAbortError } from "@herta/core";
import { isManifest, verifyBundle } from "./bundle-verify.js";
import { extractTar } from "./tar-extract.js";
import { ttsBundleCompleteAsync } from "./tts-path.js";

/** One pinned model acquired on user request. Local import and download share
 * validation/install; no renderer model definition is accepted. */
export type VoiceModelPhase = "absent" | "downloading" | "ready" | "failed";
export type VoiceModelFailure =
  | "network"
  | "http"
  | "size"
  | "hash"
  | "archive"
  | "verify"
  | "disk"
  | "cancelled";
export interface VoiceModelArchive {
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly unpackedBytes: number;
}
export interface VoiceModelState {
  readonly phase: VoiceModelPhase;
  readonly receivedBytes: number;
  readonly totalBytes: number;
  readonly unpackedBytes: number;
  readonly error?: VoiceModelFailure;
  /** A failed replacement can still leave a usable installed model. */
  readonly installed?: boolean;
  readonly operation?: "download" | "import" | "remove";
}
export class VoiceModelError extends Error {
  constructor(
    readonly reason: VoiceModelFailure,
    message: string,
  ) {
    super(message);
    this.name = "VoiceModelError";
  }
}
export type FetchLike = (
  url: string,
  init: { readonly signal: AbortSignal },
) => Promise<Response>;
export interface DownloadVoiceModelOptions {
  readonly root: string;
  readonly bundleId: string;
  readonly archive: VoiceModelArchive;
  readonly fetch: FetchLike;
  readonly signal: AbortSignal;
  readonly onProgress: (receivedBytes: number, totalBytes: number) => void;
  /** Release worker handles immediately before moving an existing model. */
  readonly beforeReplace?: () => Promise<void> | void;
}
export interface ImportVoiceModelOptions
  extends Omit<DownloadVoiceModelOptions, "fetch"> {
  /** Trusted main-process file-picker result, never an IPC pathname. */
  readonly path: string;
}
export function voiceModelPaths(root: string, bundleId: string) {
  if (!isAbsolute(root) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(bundleId))
    throw new VoiceModelError("disk", "invalid model location");
  return {
    final: join(root, bundleId),
    installing: join(root, `${bundleId}.installing`),
    download: join(root, `${bundleId}.download`),
    previous: join(root, `${bundleId}.previous`),
    removing: join(root, `${bundleId}.removing`),
  };
}
const DISK_CODES: ReadonlySet<string> = new Set([
  "ENOSPC",
  "EDQUOT",
  "EACCES",
  "EPERM",
  "EIO",
  "EROFS",
  "EMFILE",
  "ENFILE",
  "EBUSY",
]);
function isDiskError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && DISK_CODES.has(code);
}
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}
function cancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new VoiceModelError("cancelled", "cancelled");
}
/** Refuse a storage root reached through a link/junction. */
async function plainAncestors(path: string): Promise<void> {
  let at = resolve(path);
  for (;;) {
    try {
      const st = await lstat(at);
      if (st.isSymbolicLink() || !st.isDirectory())
        throw new VoiceModelError(
          "disk",
          "model root is not a plain directory",
        );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    const parent = dirname(at);
    if (parent === at) break;
    at = parent;
  }
}
/** This check is not OS isolation against another concurrent local process. */
async function plainTree(path: string): Promise<void> {
  const st = await lstat(path);
  if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory()))
    throw new VoiceModelError("disk", "linked model entry");
  if (st.isDirectory())
    for (const name of await readdir(path)) await plainTree(join(path, name));
}
async function safeRemove(root: string, path: string): Promise<void> {
  const rel = relative(resolve(root), resolve(path));
  if (!rel || isAbsolute(rel) || rel.startsWith(".."))
    throw new VoiceModelError("disk", "model path escaped root");
  await plainAncestors(root);
  if (!(await exists(path))) return;
  await plainTree(path);
  await rm(path, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 150,
  });
}
async function complete(
  root: string,
  path: string,
  bundleId: string,
): Promise<boolean> {
  try {
    await plainAncestors(root);
    if (!(await exists(path))) return false;
    await plainTree(path);
    const manifestPath = join(path, "manifest.json"),
      st = await lstat(manifestPath);
    if (!st.isFile() || st.size === 0 || st.size > 2 * 1024 * 1024)
      return false;
    const manifest: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
    if (
      !isManifest(manifest) ||
      manifest.release !== bundleId ||
      !manifest.files.length ||
      manifest.files.length > 10000
    )
      return false;
    if (
      manifest.files.some(
        (file) =>
          /[\\:\0]/.test(file.path) ||
          file.path
            .split("/")
            .some((part) => part === "" || part === "." || part === ".."),
      )
    )
      return false;
    return await ttsBundleCompleteAsync(path);
  } catch {
    return false;
  }
}
/** Recoverable multi-step storage, not an atomic directory transaction.
 * .previous retains rollback data; .removing means removal was committed. */
export async function recoverVoiceModel(
  root: string,
  bundleId: string,
  beforeRecover?: () => Promise<void> | void,
): Promise<boolean> {
  const p = voiceModelPaths(root, bundleId);
  await plainAncestors(root);
  if (!(await exists(root))) return false;
  let restored = false;
  for (const path of [
    p.final,
    p.previous,
    p.installing,
    p.download,
    p.removing,
  ])
    if (await exists(path)) await plainTree(path);
  if (await exists(p.previous)) {
    if (!(await exists(p.final))) {
      await beforeRecover?.();
      await rename(p.previous, p.final);
      restored = true;
    } else {
      const valid = await complete(root, p.final, bundleId);
      const verdict = valid
        ? await verifyBundle(p.final, bundleId)
        : { ok: false };
      if (verdict.ok) await safeRemove(root, p.previous);
      else {
        await beforeRecover?.();
        await safeRemove(root, p.installing);
        await rename(p.final, p.installing);
        await rename(p.previous, p.final);
        restored = true;
      }
    }
  }
  await safeRemove(root, p.installing);
  await safeRemove(root, p.download);
  await safeRemove(root, p.removing);
  return restored;
}
async function* abortable(
  source: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  for await (const chunk of source) {
    cancelled(signal);
    yield chunk;
  }
}
async function prepare(
  opts: Pick<
    DownloadVoiceModelOptions,
    "root" | "bundleId" | "signal" | "beforeReplace"
  >,
): Promise<void> {
  cancelled(opts.signal);
  await recoverVoiceModel(opts.root, opts.bundleId, opts.beforeReplace);
  cancelled(opts.signal);
  await mkdir(opts.root, { recursive: true });
  await plainAncestors(opts.root);
}
async function storeArchive(
  source: AsyncIterable<Uint8Array>,
  opts: Omit<DownloadVoiceModelOptions, "fetch">,
): Promise<void> {
  const p = voiceModelPaths(opts.root, opts.bundleId),
    hash = createHash("sha256");
  let received = 0;
  const fh = await open(p.download, "wx");
  try {
    for await (const chunk of source) {
      cancelled(opts.signal);
      received += chunk.length;
      if (received > opts.archive.bytes)
        throw new VoiceModelError("size", "archive larger than pinned");
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await fh.write(
          chunk,
          offset,
          chunk.length - offset,
        );
        if (bytesWritten === 0)
          throw new VoiceModelError("disk", "empty archive write");
        offset += bytesWritten;
      }
      opts.onProgress(received, opts.archive.bytes);
    }
  } finally {
    await fh.close();
  }
  cancelled(opts.signal);
  if (received !== opts.archive.bytes)
    throw new VoiceModelError("size", "archive size mismatch");
  if (hash.digest("hex") !== opts.archive.sha256)
    throw new VoiceModelError("hash", "archive hash mismatch");
}
async function installStoredArchive(
  opts: Omit<DownloadVoiceModelOptions, "fetch">,
): Promise<{ readonly files: number; readonly bytes: number }> {
  const p = voiceModelPaths(opts.root, opts.bundleId);
  cancelled(opts.signal);
  let extracted: { files: number; bytes: number };
  const file = createReadStream(p.download),
    source = createGunzip();
  file.on("error", (err) => source.destroy(err));
  file.pipe(source);
  const abort = () =>
    source.destroy(new VoiceModelError("cancelled", "cancelled"));
  opts.signal.addEventListener("abort", abort, { once: true });
  try {
    extracted = await extractTar(abortable(source, opts.signal), p.installing, {
      maxBytes: opts.archive.unpackedBytes + (1 << 20),
    });
  } catch (err) {
    if (err instanceof VoiceModelError) throw err;
    throw new VoiceModelError(
      isDiskError(err) ? "disk" : "archive",
      errorMessage(err),
    );
  } finally {
    opts.signal.removeEventListener("abort", abort);
    file.destroy();
    source.destroy();
    await Promise.all([
      finished(file).catch(() => undefined),
      finished(source).catch(() => undefined),
    ]);
  }
  if (!(await complete(opts.root, p.installing, opts.bundleId)))
    throw new VoiceModelError("verify", "bundle incomplete");
  const verdict = await verifyBundle(p.installing, opts.bundleId);
  if (!verdict.ok) throw new VoiceModelError("verify", verdict.reason);
  cancelled(opts.signal);
  let movedOld = false;
  try {
    if (await exists(p.final)) {
      await opts.beforeReplace?.();
      cancelled(opts.signal);
      await plainAncestors(opts.root);
      await plainTree(p.final);
      await rename(p.final, p.previous);
      movedOld = true;
    }
    // Once this rename has happened, later cancel does not uninstall a commit.
    cancelled(opts.signal);
    await rename(p.installing, p.final);
  } catch (err) {
    if (movedOld) {
      try {
        await rename(p.previous, p.final);
      } catch {
        throw new VoiceModelError(
          "disk",
          "rollback pending; previous model preserved",
        );
      }
    }
    if (err instanceof VoiceModelError) throw err;
    throw new VoiceModelError("disk", errorMessage(err));
  }
  await safeRemove(opts.root, p.previous).catch(() => undefined);
  await safeRemove(opts.root, p.download).catch(() => undefined);
  return { files: extracted.files, bytes: verdict.bytes };
}
async function cleanupFailed(root: string, bundleId: string): Promise<void> {
  const p = voiceModelPaths(root, bundleId);
  await safeRemove(root, p.download).catch(() => undefined);
  await safeRemove(root, p.installing).catch(() => undefined);
  // .previous is never deleted here: a failed rollback must stay recoverable.
}
export async function downloadVoiceModel(
  opts: DownloadVoiceModelOptions,
): Promise<{ readonly files: number; readonly bytes: number }> {
  try {
    await prepare(opts);
    let response: Response;
    try {
      response = await opts.fetch(opts.archive.url, { signal: opts.signal });
    } catch (err) {
      throw new VoiceModelError(
        isAbortError(err) || opts.signal.aborted ? "cancelled" : "network",
        errorMessage(err),
      );
    }
    if (!response.ok)
      throw new VoiceModelError("http", `HTTP ${response.status}`);
    if (!response.body) throw new VoiceModelError("network", "empty body");
    try {
      await storeArchive(
        response.body as unknown as AsyncIterable<Uint8Array>,
        opts,
      );
    } catch (err) {
      if (err instanceof VoiceModelError) throw err;
      throw new VoiceModelError(
        isAbortError(err) || opts.signal.aborted
          ? "cancelled"
          : isDiskError(err)
            ? "disk"
            : "network",
        errorMessage(err),
      );
    }
    return await installStoredArchive(opts);
  } catch (err) {
    await cleanupFailed(opts.root, opts.bundleId);
    if (err instanceof VoiceModelError) throw err;
    throw new VoiceModelError("disk", errorMessage(err));
  }
}
export async function importVoiceModel(
  opts: ImportVoiceModelOptions,
): Promise<{ readonly files: number; readonly bytes: number }> {
  try {
    if (!isAbsolute(opts.path))
      throw new VoiceModelError(
        "archive",
        "import needs an absolute file path",
      );
    await plainAncestors(dirname(opts.path));
    const sourceStat = await lstat(opts.path);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink())
      throw new VoiceModelError("archive", "import is not a plain file");
    if (sourceStat.size !== opts.archive.bytes)
      throw new VoiceModelError("size", "archive size mismatch");
    await prepare(opts);
    const handle = await open(opts.path, "r");
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== sourceStat.dev ||
        opened.ino !== sourceStat.ino ||
        opened.size !== sourceStat.size
      )
        throw new VoiceModelError("archive", "import file changed");
      await storeArchive(handle.createReadStream({ autoClose: false }), opts);
    } finally {
      await handle.close();
    }
    return await installStoredArchive(opts);
  } catch (err) {
    await cleanupFailed(opts.root, opts.bundleId);
    if (err instanceof VoiceModelError) throw err;
    throw new VoiceModelError(
      isAbortError(err) || opts.signal.aborted ? "cancelled" : "disk",
      errorMessage(err),
    );
  }
}
export async function removeVoiceModel(
  root: string,
  bundleId: string,
  signal?: AbortSignal,
): Promise<void> {
  const p = voiceModelPaths(root, bundleId);
  await recoverVoiceModel(root, bundleId);
  if (await exists(p.final)) {
    await plainTree(p.final);
    if (signal) cancelled(signal);
    await rename(p.final, p.removing);
  }
  await safeRemove(root, p.removing);
}
export interface VoiceModelServiceOptions {
  readonly root: string;
  readonly bundleId: string;
  readonly archive: VoiceModelArchive;
  readonly fetch: FetchLike;
  readonly onChange: (state: VoiceModelState) => void;
  readonly beforeRemove?: () => Promise<void> | void;
  /** Release worker handles before startup recovery moves a model directory.
   * Defaults to beforeRemove, but no hook runs for a cleanup-only sweep. */
  readonly beforeRecover?: () => Promise<void> | void;
  readonly afterChange?: () => void;
  readonly log?: (line: string) => void;
  readonly progressEveryMs?: number;
  readonly now?: () => number;
}
export interface VoiceModelService {
  state(): Promise<VoiceModelState>;
  sweep(): Promise<void>;
  download(): Promise<VoiceModelState>;
  importArchive(path: string): Promise<VoiceModelState>;
  cancel(): void;
  remove(): Promise<VoiceModelState>;
}
export function createVoiceModelService(
  opts: VoiceModelServiceOptions,
): VoiceModelService {
  const log =
    opts.log ?? ((line: string) => console.log(`[herta-tts] ${line}`));
  const now = opts.now ?? (() => Date.now()),
    every = opts.progressEveryMs ?? 200;
  const paths = voiceModelPaths(opts.root, opts.bundleId);
  type Operation = NonNullable<VoiceModelState["operation"]>;
  type Slot = {
    operation: Operation;
    controller: AbortController;
    promise: Promise<VoiceModelState>;
  };
  let slot: Slot | null = null,
    live: VoiceModelState | null = null;
  let lastError: VoiceModelFailure | null = null,
    sweepFailed = false;
  let recoveryReleased = false;
  const notifyRecovery = () => {
    try {
      opts.afterChange?.();
    } catch {
      log("voice model recovery refresh failed");
    }
  };
  const swept = recoverVoiceModel(opts.root, opts.bundleId, async () => {
    await (opts.beforeRecover ?? opts.beforeRemove)?.();
    recoveryReleased = true;
  })
    .then((restored) => {
      if (restored) notifyRecovery();
    })
    .catch(() => {
      sweepFailed = true;
      lastError = "disk";
      log("voice model recovery requires attention");
      // A restore may have succeeded before unrelated stale-file cleanup
      // failed. Re-probe after releasing a worker even on that partial failure.
      if (recoveryReleased) notifyRecovery();
    });
  const base = (
    phase: VoiceModelPhase,
    installed: boolean,
  ): VoiceModelState => ({
    phase,
    installed,
    receivedBytes: 0,
    totalBytes: opts.archive.bytes,
    unpackedBytes: opts.archive.unpackedBytes,
  });
  const state = async (): Promise<VoiceModelState> => {
    await swept;
    if (live) return live;
    const installed = await complete(opts.root, paths.final, opts.bundleId);
    if (live) return live;
    return {
      ...base(
        installed
          ? "ready"
          : lastError && lastError !== "cancelled"
            ? "failed"
            : "absent",
        installed,
      ),
      ...(lastError ? { error: lastError } : {}),
    };
  };
  const begin = (
    operation: Operation,
    path?: string,
    previous?: Promise<VoiceModelState>,
  ): Promise<VoiceModelState> => {
    const ac = new AbortController();
    let owned: Slot;
    const promise = Promise.resolve()
      .then(async () => {
        if (previous) await previous;
        await swept;
        const installed = await complete(opts.root, paths.final, opts.bundleId);
        if (ac.signal.aborted) {
          lastError = "cancelled";
          return state();
        }
        if (operation === "download" && installed) return state();
        lastError = null;
        live = {
          ...base(
            operation === "remove"
              ? installed
                ? "ready"
                : "absent"
              : "downloading",
            installed,
          ),
          operation,
        };
        opts.onChange(live);
        let lastPush = now();
        try {
          if (sweepFailed) {
            await recoverVoiceModel(
              opts.root,
              opts.bundleId,
              opts.beforeRecover ?? opts.beforeRemove,
            );
            sweepFailed = false;
          }
          if (operation === "remove") {
            await opts.beforeRemove?.();
            cancelled(ac.signal);
            await removeVoiceModel(opts.root, opts.bundleId, ac.signal);
          } else {
            const common = {
              root: opts.root,
              bundleId: opts.bundleId,
              archive: opts.archive,
              signal: ac.signal,
              beforeReplace: opts.beforeRemove,
              onProgress(receivedBytes: number) {
                if (ac.signal.aborted) return;
                live = {
                  ...base("downloading", installed),
                  operation,
                  receivedBytes,
                };
                const t = now();
                if (
                  t - lastPush >= every ||
                  receivedBytes === opts.archive.bytes
                ) {
                  lastPush = t;
                  opts.onChange(live);
                }
              },
            };
            if (operation === "import")
              await importVoiceModel({ ...common, path: path! });
            else await downloadVoiceModel({ ...common, fetch: opts.fetch });
          }
        } catch (err) {
          const reason = err instanceof VoiceModelError ? err.reason : "disk";
          lastError = reason;
          if (reason !== "cancelled") {
            log(`voice model ${operation} failed (${reason})`);
          }
        } finally {
          live = null;
        }
        const finished = await state();
        opts.onChange(finished);
        opts.afterChange?.();
        return finished;
      })
      .finally(() => {
        if (slot === owned) slot = null;
      });
    owned = { operation, controller: ac, promise };
    slot = owned;
    return promise;
  };
  return {
    state,
    sweep: () => swept,
    download: () => slot?.promise ?? begin("download"),
    importArchive: (path) => slot?.promise ?? begin("import", path),
    cancel: () => {
      slot?.controller.abort(new DOMException("cancelled", "AbortError"));
    },
    remove() {
      if (slot?.operation === "remove") return slot.promise;
      const previous = slot?.promise;
      slot?.controller.abort(new DOMException("cancelled", "AbortError"));
      return begin("remove", undefined, previous);
    },
  };
}
