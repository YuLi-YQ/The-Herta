import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { stageImageSource } from "./attachments.js";
import { makePng } from "./testing/image-fixtures.js";
import { removeTmpDir } from "./testing/tmp-workspace.js";

const delayed = vi.hoisted(() => ({
  wait: false, opened: "", entered: undefined as undefined | (() => void),
}));
vi.mock("node:fs/promises", async load => {
  const actual = await load<typeof import("node:fs/promises")>();
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    if (!delayed.wait || args[1] !== "wx") return handle;
    delayed.opened = String(args[0]);
    return new Proxy(handle, { get(target, key, receiver) {
      if (key === "writeFile") return async (data: Uint8Array, options: { signal: AbortSignal }) => {
        // Keep a real, partial file open; cancellation must reach this signal and close it
        // before the production cleanup can remove it on Windows.
        await target.writeFile(data.subarray(0, 8));
        delayed.entered?.();
        await new Promise<never>((_resolve, reject) => {
          const abort = () => reject(new DOMException("aborted", "AbortError"));
          if (options.signal.aborted) abort();
          else options.signal.addEventListener("abort", abort, { once: true });
        });
      };
      const value = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
});

const dirs: string[] = [];
afterEach(async () => {
  delayed.wait = false; delayed.opened = ""; delayed.entered = undefined;
  for (const dir of dirs.splice(0)) await removeTmpDir(dir);
});

it("R184 staging write receives cancellation and removes only its partial copy after closing the handle", async () => {
  const root = mkdtempSync(join(tmpdir(), "herta-stage-write-")); dirs.push(root);
  delayed.wait = true;
  const entered = new Promise<void>(resolve => { delayed.entered = resolve; });
  const controller = new AbortController();
  const pending = stageImageSource({ bytes: makePng(8, 8), displayName: "test.png", workspaceRoot: root,
    sessionId: "task", disambiguator: "unique", signal: controller.signal });
  try {
    await entered;
    expect(existsSync(delayed.opened)).toBe(true);
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, reason: "cancelled" });
    expect(existsSync(delayed.opened)).toBe(false);
    expect(readdirSync(join(root, ".herta", "attachments", "task"))).toEqual([]);
  } finally { controller.abort(); await pending; }
});

it("R184 an exclusive staging collision cannot overwrite or delete an existing picture", async () => {
  const root = mkdtempSync(join(tmpdir(), "herta-stage-write-")); dirs.push(root);
  const bytes = makePng(8, 8), common = { bytes, displayName: "test.png", workspaceRoot: root, sessionId: "task", disambiguator: "same" };
  const first = await stageImageSource(common);
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error("fixture first copy failed");
  const path = join(root, first.stored.relPath);
  expect(await stageImageSource({ ...common, signal: new AbortController().signal })).toMatchObject({ ok: false, reason: "not_saved" });
  expect(readFileSync(path)).toEqual(bytes);
});
