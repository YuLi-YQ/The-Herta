/**
 * R193: where a sealed voice pack's files live while a voice worker loads
 * them (R191, R192).
 *
 * Every worker start decrypts the pack into a fresh directory of its own,
 * `<root>/<run>/m-…`, where `<root>` is `<userData>/voice-runtime` and `<run>`
 * is this application run. The worker loads from there (it is also the
 * worker's working directory, see tts-worker.cjs). Once the worker reports
 * ready, the files the pack definition names as weights are deleted — sherpa
 * has read them whole by then; the rest (the text frontend) stays until the
 * worker is gone, then the directory goes. A crash or a killed process can
 * leave a directory behind; the next launch clears every run but its own
 * (`sweep`), which is safe because only one instance runs per profile (the
 * single-instance lock in index.ts is taken before any of this runs).
 *
 * Nothing here blocks on the main thread except the header check, one small
 * read per probe.
 */
import { randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  inspectSealedPack,
  materializeSealedPack,
  parseSealedPackKeys,
  type SealedPackExpectation,
  type SealedPackKeys,
  validPackPath,
} from "./sealed-voice-pack.js";

/** Replaced at build time by electron.vite.config.ts (HERTA_VOICE_PACK_KEYS); absent in tests. */
declare const __HERTA_VOICE_PACK_KEYS__: unknown;

/** The keys this build was made with, or null: a build without them reads no sealed pack. */
export function bundledVoicePackKeys(): SealedPackKeys | null {
  const raw =
    typeof __HERTA_VOICE_PACK_KEYS__ === "undefined"
      ? null
      : __HERTA_VOICE_PACK_KEYS__;
  if (raw === null) return null;
  try {
    return parseSealedPackKeys(raw);
  } catch {
    return null;
  }
}

/** One worker start's model directory. */
export interface PreparedVoiceModel {
  /** The directory the worker loads from. */
  readonly root: string;
  /** The worker has loaded the model: delete the weights now. Idempotent. */
  loaded(): void;
  /** The worker is gone, or never started: remove the directory. Idempotent. */
  release(): void;
}

export interface VoicePackRuntime {
  /** Whether this build can read sealed packs at all. */
  readonly enabled: boolean;
  /** The header check (`inspectSealedPack`) as a yes/no; a failure is logged once per reason. */
  check(file: string, expect: SealedPackExpectation): boolean;
  /**
   * Decrypt `file` into a fresh directory. `scrub` names the pack paths that
   * `loaded()` deletes. Rejects (leaving nothing behind) on a bad pack, a full
   * disk or `signal`.
   */
  prepare(
    file: string,
    expect: SealedPackExpectation,
    scrub: readonly string[],
    signal: AbortSignal,
  ): Promise<PreparedVoiceModel>;
  /** Clear what earlier runs left. Run once per launch. */
  sweep(): Promise<{ readonly removed: number; readonly failed: number }>;
  /** Remove this run's directory once its removals are done; best effort. */
  dispose(): Promise<void>;
}

function codeOf(error: unknown): string {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : error instanceof Error
      ? error.message
      : String(error);
}

export function createVoicePackRuntime(options: {
  readonly root: string;
  readonly keys: SealedPackKeys | null;
  readonly log?: (line: string) => void;
}): VoicePackRuntime {
  const log =
    options.log ??
    ((line: string) => console.log(`[herta-voice-pack] ${line}`));
  const keys = options.keys;
  const run = `${Date.now().toString(36)}-${process.pid.toString(36)}-${randomBytes(3).toString("hex")}`;
  const runDir = join(options.root, run);
  const pending = new Set<Promise<void>>();
  const reported = new Set<string>();
  let disposed = false;

  const track = (work: Promise<void>): void => {
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };
  const remove = (path: string, what: string): Promise<void> =>
    rm(path, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }).catch((error: unknown) =>
      log(`could not remove ${what} yet (${codeOf(error)})`),
    );
  /** Never write or sweep through a link: the root must be a plain directory. */
  const plainRoot = async (): Promise<boolean> => {
    try {
      const stat = await lstat(options.root);
      return !stat.isSymbolicLink() && stat.isDirectory();
    } catch {
      return false;
    }
  };

  return {
    enabled: keys !== null,

    check(file, expect) {
      if (keys === null) return false;
      try {
        inspectSealedPack(file, keys, expect);
        return true;
      } catch (error) {
        const reason = codeOf(error);
        const key = `${file}\n${reason}`;
        if (!reported.has(key)) {
          reported.add(key);
          log(`sealed pack ${expect.pack} not used: ${reason}`);
        }
        return false;
      }
    },

    async prepare(file, expect, scrub, signal) {
      if (keys === null)
        throw new Error("this build carries no voice pack keys");
      if (disposed) throw new Error("the voice pack runtime is closed");
      if (!scrub.every(validPackPath)) throw new Error("bad weight path");
      await mkdir(options.root, { recursive: true });
      if (!(await plainRoot())) {
        throw new Error("the voice runtime directory is not a plain directory");
      }
      await mkdir(runDir, { recursive: true });
      const dir = await mkdtemp(join(runDir, "m-"));
      try {
        await materializeSealedPack(file, keys, expect, dir, signal);
      } catch (error) {
        await remove(dir, "an unfinished model directory");
        throw error;
      }
      const weights = scrub.map((path) => join(dir, ...path.split("/")));
      let scrubbed = false;
      let released = false;
      return {
        root: dir,
        loaded() {
          if (scrubbed || released) return;
          scrubbed = true;
          track(
            Promise.all(
              weights.map((path) =>
                unlink(path).catch((error: unknown) => {
                  if (codeOf(error) !== "ENOENT") {
                    log(
                      `a loaded weight file stays until its worker exits (${codeOf(error)})`,
                    );
                  }
                }),
              ),
            ).then(() => undefined),
          );
        },
        release() {
          if (released) return;
          released = true;
          track(remove(dir, "a model directory"));
        },
      };
    },

    async sweep() {
      let removed = 0;
      let failed = 0;
      let names: string[];
      try {
        const stat = await lstat(options.root);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          log(
            "the voice runtime directory is not a plain directory; left alone",
          );
          return { removed, failed: 1 };
        }
        names = await readdir(options.root);
      } catch (error) {
        if (codeOf(error) === "ENOENT") return { removed, failed };
        log(`could not read the voice runtime directory (${codeOf(error)})`);
        return { removed, failed: 1 };
      }
      for (const name of names) {
        if (name === run) continue;
        try {
          await rm(join(options.root, name), {
            recursive: true,
            force: true,
            maxRetries: 2,
            retryDelay: 100,
          });
          removed += 1;
        } catch (error) {
          failed += 1;
          log(
            `could not clear a leftover from an earlier run (${codeOf(error)})`,
          );
        }
      }
      if (removed > 0)
        log(
          `cleared ${removed} leftover entr${removed === 1 ? "y" : "ies"} from earlier runs`,
        );
      return { removed, failed };
    },

    async dispose() {
      disposed = true;
      await Promise.allSettled([...pending]);
      await remove(runDir, "this run's model directory");
    },
  };
}
