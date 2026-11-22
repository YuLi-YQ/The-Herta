import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as nodePath from "node:path";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreparedModel, TtsSynthesizerOpts } from "./synthesizer.js";

/** Fake utilityProcess: one child per fork, driven by the test. */
interface FakeChild {
  readonly sent: unknown[];
  readonly killed: () => boolean;
  emit(msg: unknown): void;
  exit(code: number): void;
}
const children: FakeChild[] = [];

vi.mock("electron", () => ({
  utilityProcess: {
    fork: () => {
      const handlers = new Map<string, ((a: unknown) => void)[]>();
      const sent: unknown[] = [];
      let dead = false;
      const child = {
        on(event: string, cb: (a: unknown) => void) {
          const list = handlers.get(event) ?? [];
          list.push(cb);
          handlers.set(event, list);
          return child;
        },
        postMessage(msg: unknown) {
          if (dead) throw new Error("child is gone");
          sent.push(msg);
        },
        kill() {
          dead = true;
          return true;
        },
      };
      children.push({
        sent,
        killed: () => dead,
        emit: (msg) => {
          for (const cb of handlers.get("message") ?? []) cb(msg);
        },
        exit: (code) => {
          dead = true;
          for (const cb of handlers.get("exit") ?? []) cb(code);
        },
      });
      return child;
    },
  },
}));

const { createTtsSynthesizer, nativeLibraryDir, resolveSherpaEntry } =
  await import("./synthesizer.js");

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "herta-synth-"));
  dirs.push(d);
  return d;
}
function makeBundle(root: string): string {
  for (const rel of [
    "model.int8-81mb.onnx",
    "voices.bin",
    "frontend/tokens.txt",
    "frontend/lexicon-us-en.txt",
    "frontend/lexicon-zh.txt",
    "frontend/phone-zh.fst",
    "frontend/date-zh.fst",
    "frontend/number-zh.fst",
  ]) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, "x");
  }
  mkdirSync(join(root, "frontend", "espeak-ng-data"), { recursive: true });
  return root;
}

function setup(over: { enabled?: () => boolean; modelKind?: "kokoro" | "vits-zh"; lexiconOverrides?: readonly string[] } = {}) {
  const modelRoot = makeBundle(tmp());
  const synth = createTtsSynthesizer({
    modelRoots: [modelRoot],
    workerPath: "/fake/tts-worker.cjs",
    sherpaPath: "/fake/sherpa-onnx.js",
    enabled: over.enabled ?? (() => true),
    ...(over.modelKind === undefined ? {} : { modelKind: over.modelKind }),
    ...(over.lexiconOverrides === undefined ? {} : { lexiconOverrides: over.lexiconOverrides }),
    log: () => undefined,
  });
  return { synth, modelRoot };
}

/** Drive the newest child to ready. */
function ready(): FakeChild {
  const child = children[children.length - 1];
  if (child === undefined) throw new Error("no worker forked");
  child.emit({ type: "ready", sampleRate: 24000, numSpeakers: 174 });
  return child;
}

const REQ = {
  utteranceId: "u1",
  seq: 0,
  text: "第一句。",
  lang: "zh" as const,
};

beforeEach(() => {
  children.length = 0;
});
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("createTtsSynthesizer", () => {
  it("available() folds the bundle, the runtime, the setting and a dead worker into one answer", () => {
    const { synth } = setup();
    expect(synth.available()).toBe(true);

    let on = true;
    const toggled = createTtsSynthesizer({
      modelRoots: [makeBundle(tmp())],
      workerPath: "/fake/w.cjs",
      sherpaPath: "/fake/s.js",
      enabled: () => on,
      log: () => undefined,
    });
    expect(toggled.available()).toBe(true);
    on = false;
    expect(toggled.available()).toBe(false);

    // No runtime, and no bundle: both unavailable, neither throws.
    const noRuntime = createTtsSynthesizer({
      modelRoots: [makeBundle(tmp())],
      workerPath: "/fake/w.cjs",
      sherpaPath: null,
      enabled: () => true,
      log: () => undefined,
    });
    expect(noRuntime.available()).toBe(false);
    expect(noRuntime.status().runtime).toBe(false);

    const noBundle = createTtsSynthesizer({
      modelRoots: [join(tmp(), "absent")],
      workerPath: "/fake/w.cjs",
      sherpaPath: "/fake/s.js",
      enabled: () => true,
      log: () => undefined,
    });
    expect(noBundle.available()).toBe(false);
    expect(noBundle.status().bundle).toBe(false);
    expect(noBundle.status().modelRoot).toBeNull();
  });

  // ── The launch probe off the main thread (2026-09-24) ────────────────────

  it("probeInBackground: unavailable until the probe answers, then available — the same root the sync probe picks", async () => {
    const downloaded = join(tmp(), "absent-yet");
    const dev = makeBundle(tmp());
    const synth = createTtsSynthesizer({
      modelRoots: [downloaded, dev],
      workerPath: "/fake/w.cjs",
      sherpaPath: "/fake/s.js",
      enabled: () => true,
      log: () => undefined,
      probeInBackground: true,
    });
    // Constructed without touching the disk on this thread.
    expect(synth.available()).toBe(false);
    expect(synth.status().bundle).toBe(false);
    await vi.waitFor(() => expect(synth.available()).toBe(true));
    expect(synth.status().modelRoot).toBe(dev);
  });

  it("probeInBackground: a refreshBundle during the probe wins over the probe's late answer", async () => {
    const root = join(tmp(), "store", "herta-best-e72");
    const logs: string[] = [];
    const synth = createTtsSynthesizer({
      modelRoots: [root],
      workerPath: "/fake/w.cjs",
      sherpaPath: "/fake/s.js",
      enabled: () => true,
      log: (l) => logs.push(l),
      probeInBackground: true,
    });
    // The background probe started on an empty store; the download lands
    // and refreshes before that probe answers.
    makeBundle(root);
    expect(synth.refreshBundle()).toBe(true);
    // Let the stale "no bundle" answer arrive — it must not undo the refresh.
    await new Promise((r) => setTimeout(r, 150));
    expect(synth.available()).toBe(true);
    expect(synth.status().modelRoot).toBe(root);
    expect(logs.some((l) => l.includes("no model bundle"))).toBe(false);
  });

  it("probeInBackground: a missing bundle reads unavailable and is logged once the probe answers", async () => {
    const logs: string[] = [];
    const synth = createTtsSynthesizer({
      modelRoots: [join(tmp(), "absent")],
      workerPath: "/fake/w.cjs",
      sherpaPath: "/fake/s.js",
      enabled: () => true,
      log: (l) => logs.push(l),
      probeInBackground: true,
    });
    await vi.waitFor(() =>
      expect(logs.some((l) => l.includes("no model bundle"))).toBe(true),
    );
    expect(synth.available()).toBe(false);
    expect(synth.status().modelRoot).toBeNull();
  });

  // ── The bundle as a download (ADR 0061) ──────────────────────────────────

  it("the first COMPLETE root wins: a downloaded copy shadows the dev workspace's", () => {
    const downloaded = join(tmp(), "absent-yet");
    const dev = makeBundle(tmp());
    const synth = createTtsSynthesizer({
      modelRoots: [downloaded, dev],
      workerPath: "/fake/w.cjs",
      sherpaPath: "/fake/s.js",
      enabled: () => true,
      log: () => undefined,
    });
    expect(synth.status().modelRoot).toBe(dev);
    makeBundle(downloaded);
    expect(synth.refreshBundle()).toBe(true);
    expect(synth.status().modelRoot).toBe(downloaded);
  });

  it("refreshBundle turns available() on after a download lands, and off after a removal", async () => {
    const root = join(tmp(), "store", "herta-best-e72");
    const synth = createTtsSynthesizer({
      modelRoots: [root],
      workerPath: "/fake/w.cjs",
      sherpaPath: "/fake/s.js",
      enabled: () => true,
      log: () => undefined,
    });
    expect(synth.available()).toBe(false);
    await expect(synth.synthesize(REQ)).resolves.toBeNull();
    expect(children).toHaveLength(0); // no bundle, no fork

    makeBundle(root);
    expect(synth.refreshBundle()).toBe(true);
    expect(synth.available()).toBe(true);
    const p = synth.synthesize(REQ);
    const child = ready();
    expect((child.sent[0] as { modelRoot: string }).modelRoot).toBe(root);
    await Promise.resolve();
    rmSync(root, { recursive: true, force: true });
    // The worker on the vanished root is stopped; nothing answers from it.
    expect(synth.refreshBundle()).toBe(false);
    expect(child.killed()).toBe(true);
    await expect(p).resolves.toBeNull();
    expect(synth.available()).toBe(false);
  });

  it("stopWorker kills the worker without disposing or spending a restart", async () => {
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    const child = ready();
    await Promise.resolve();
    synth.stopWorker();
    expect(child.killed()).toBe(true);
    await expect(p).resolves.toBeNull();
    expect(synth.available()).toBe(true);
    expect(synth.status().running).toBe(false);
    // Still available, and the next request forks afresh — any number of
    // times, since a deliberate stop is not a failure.
    for (let i = 0; i < 4; i += 1) {
      const p2 = synth.synthesize({ ...REQ, seq: i + 1 });
      const fresh = ready();
      await Promise.resolve();
      synth.stopWorker();
      expect(fresh.killed()).toBe(true);
      await expect(p2).resolves.toBeNull();
    }
    expect(synth.available()).toBe(true);
    expect(synth.status().failed).toBe(false);
  });

  it("starts the worker lazily on the first request and reuses it after", async () => {
    const { synth, modelRoot } = setup();
    expect(children).toHaveLength(0); // nothing forked until something speaks

    const p = synth.synthesize(REQ);
    expect(children).toHaveLength(1);
    const child = ready();
    // init carries the bundle root, the graph inside it, the terminal effect
    // and the runtime path the worker requires — the bundle facts default
    // from tts-path.ts so the session service names none of them.
    expect(child.sent[0]).toEqual({
      type: "init",
      modelRoot,
      modelFile: "model.int8-81mb.onnx",
      modelKind: "kokoro",
      effect: "terminal_textured",
      sherpaPath: "/fake/sherpa-onnx.js",
    });
    await Promise.resolve();
    const synthMsg = child.sent[1] as { type: string; id: number };
    expect(synthMsg.type).toBe("synth");
    child.emit({
      type: "audio",
      id: synthMsg.id,
      samples: new Int16Array([1, 2, 3]),
      sampleRate: 24000,
      durationMs: 125,
    });
    await expect(p).resolves.toEqual({
      samples: new Int16Array([1, 2, 3]),
      sampleRate: 24000,
      durationMs: 125,
    });

    const p2 = synth.synthesize({ ...REQ, seq: 1 });
    expect(children).toHaveLength(1); // same worker
    await Promise.resolve();
    const second = child.sent[2] as { id: number };
    child.emit({ type: "synthError", id: second.id, cancelled: true });
    await expect(p2).resolves.toBeNull();
  });

  it("a synthesis failure resolves null rather than rejecting (the unit types unvoiced)", async () => {
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    const child = ready();
    await Promise.resolve();
    const msg = child.sent[1] as { id: number };
    child.emit({ type: "synthError", id: msg.id, message: "boom" });
    await expect(p).resolves.toBeNull();
  });

  it("cancel resolves that utterance's in-flight work as null and tells the worker", async () => {
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    const child = ready();
    await Promise.resolve();
    synth.cancel("u1");
    await expect(p).resolves.toBeNull();
    expect(child.sent).toContainEqual({ type: "cancel", utteranceId: "u1" });
  });

  it("audio arriving for an already-cancelled utterance is discarded", async () => {
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    const child = ready();
    await Promise.resolve();
    const msg = child.sent[1] as { id: number };
    synth.cancel("u1");
    await expect(p).resolves.toBeNull();
    // Late audio for the cancelled request must not resurrect anything.
    expect(() =>
      child.emit({
        type: "audio",
        id: msg.id,
        samples: new Int16Array([9]),
        sampleRate: 24000,
        durationMs: 1,
      }),
    ).not.toThrow();
  });

  it("a request that never answers times out and resolves null", async () => {
    vi.useFakeTimers();
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    ready();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(p).resolves.toBeNull();
  });

  it("a unit that times out abandons its utterance: siblings resolve null now, the worker drops its queue, later units answer without a request", async () => {
    vi.useFakeTimers();
    const { synth } = setup();
    const p0 = synth.synthesize(REQ);
    const child = ready();
    await Promise.resolve();
    const p1 = synth.synthesize({ ...REQ, seq: 1 });
    await Promise.resolve();
    expect(
      child.sent.filter((m) => (m as { type: string }).type === "synth"),
    ).toHaveLength(2);
    // The first deadline (the model load rides on it) passes with no audio.
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(p0).resolves.toBeNull();
    await expect(p1).resolves.toBeNull();
    expect(child.sent).toContainEqual({ type: "cancel", utteranceId: "u1" });
    // A later unit of the same utterance: null at once, nothing posted.
    const before = child.sent.length;
    await expect(synth.synthesize({ ...REQ, seq: 2 })).resolves.toBeNull();
    expect(child.sent).toHaveLength(before);
    // The next utterance is unaffected, and the worker is not restarted.
    const p3 = synth.synthesize({ ...REQ, utteranceId: "u2", seq: 0 });
    await Promise.resolve();
    expect(children).toHaveLength(1);
    const msg = child.sent[child.sent.length - 1] as { id: number };
    child.emit({
      type: "audio",
      id: msg.id,
      samples: new Int16Array([7]),
      sampleRate: 24000,
      durationMs: 10,
    });
    await expect(p3).resolves.not.toBeNull();
    expect(synth.available()).toBe(true);
  });

  it("a worker that never answers init is torn down at the deadline and counted as a failed start", async () => {
    vi.useFakeTimers();
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    const child = children[0];
    expect(child).toBeDefined();
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(p).resolves.toBeNull();
    expect(child?.killed()).toBe(true);
    expect(synth.status().running).toBe(false);
    // Still available (one failure), and the next request forks afresh.
    expect(synth.available()).toBe(true);
    const p2 = synth.synthesize({ ...REQ, seq: 1 });
    expect(children).toHaveLength(2);
    const fresh = ready();
    await Promise.resolve();
    const msg = fresh.sent[1] as { id: number };
    fresh.emit({
      type: "audio",
      id: msg.id,
      samples: new Int16Array([1]),
      sampleRate: 24000,
      durationMs: 5,
    });
    await expect(p2).resolves.not.toBeNull();
  });

  it("crashes AFTER a successful start count against the same budget as failed starts", async () => {
    const { synth } = setup();
    for (let i = 0; i < 3; i += 1) {
      const p = synth.synthesize({ ...REQ, seq: i });
      const child = ready();
      await Promise.resolve();
      child.exit(139); // the addon died on a sentence
      await expect(p).resolves.toBeNull();
    }
    expect(synth.status().failed).toBe(true);
    expect(synth.available()).toBe(false);
    const before = children.length;
    await expect(synth.synthesize({ ...REQ, seq: 9 })).resolves.toBeNull();
    expect(children).toHaveLength(before);
  });

  it("a worker crash resolves in-flight work and the NEXT request starts a fresh one", async () => {
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    const child = ready();
    await Promise.resolve();
    child.exit(1);
    await expect(p).resolves.toBeNull();
    expect(synth.status().running).toBe(false);

    const p2 = synth.synthesize({ ...REQ, seq: 1 });
    expect(children).toHaveLength(2);
    const fresh = ready();
    await Promise.resolve();
    const msg = fresh.sent[1] as { id: number };
    fresh.emit({
      type: "audio",
      id: msg.id,
      samples: new Int16Array([4]),
      sampleRate: 24000,
      durationMs: 42,
    });
    await expect(p2).resolves.not.toBeNull();
    expect(synth.available()).toBe(true);
  });

  it("gives up after repeated init failures — available() goes false for the run", async () => {
    const { synth } = setup();
    for (let i = 0; i < 3; i += 1) {
      const p = synth.synthesize({ ...REQ, seq: i });
      const child = children[children.length - 1];
      child?.emit({ type: "initError", message: "no addon" });
      await expect(p).resolves.toBeNull();
    }
    expect(synth.available()).toBe(false);
    expect(synth.status().failed).toBe(true);
    // …and it stops forking: a broken install must not pay a model load per
    // sentence forever.
    const before = children.length;
    await expect(synth.synthesize({ ...REQ, seq: 9 })).resolves.toBeNull();
    expect(children).toHaveLength(before);
  });

  it("dispose kills the worker, resolves everything in flight, and stays unavailable", async () => {
    const { synth } = setup();
    const p = synth.synthesize(REQ);
    const child = ready();
    await Promise.resolve();
    synth.dispose();
    await expect(p).resolves.toBeNull();
    expect(child.killed()).toBe(true);
    expect(synth.available()).toBe(false);
    synth.dispose(); // idempotent
    await expect(synth.synthesize(REQ)).resolves.toBeNull();
  });
});

describe("nativeLibraryDir", () => {
  it("names the staged PLATFORM package beside the wrapper, where the shared libraries are (2026-09-23)", () => {
    const entry = join(
      "/res",
      "tts-runtime",
      "sherpa-onnx-node",
      "sherpa-onnx.js",
    );
    expect(nativeLibraryDir(entry, "linux", "x64")).toBe(
      join("/res", "tts-runtime", "sherpa-onnx-linux-x64"),
    );
    expect(nativeLibraryDir(entry, "darwin", "arm64")).toBe(
      join("/res", "tts-runtime", "sherpa-onnx-darwin-arm64"),
    );
    expect(nativeLibraryDir(entry, "win32", "x64")).toBe(
      join("/res", "tts-runtime", "sherpa-onnx-win-x64"),
    );
  });
});

describe("resolveSherpaEntry", () => {
  it("packaged: prefers the staged runtime under resources", () => {
    const res = tmp();
    const staged = join(res, "tts-runtime", "sherpa-onnx-node");
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, "sherpa-onnx.js"), "x");
    expect(
      resolveSherpaEntry({
        isPackaged: true,
        resourcesPath: res,
        startDir: join(res, "app", "out", "main"),
      }),
    ).toBe(join(staged, "sherpa-onnx.js"));
  });

  it("packaged: a node_modules copy is NOT a runtime — an asar wrapper without its addon must not report the voice present", () => {
    // The app.asar layout: out/main beside a node_modules holding the JS
    // wrapper only (what electron-builder packed from the production
    // dependency), and no staged tts-runtime under resources.
    const res = tmp();
    const app = join(res, "app.asar");
    const wrapper = join(app, "node_modules", "sherpa-onnx-node");
    mkdirSync(wrapper, { recursive: true });
    writeFileSync(join(wrapper, "sherpa-onnx.js"), "x");
    const startDir = join(app, "out", "main");
    mkdirSync(startDir, { recursive: true });
    expect(
      resolveSherpaEntry({ isPackaged: true, resourcesPath: res, startDir }),
    ).toBeNull();
    // Dev, same tree: the walk-up is the intended path.
    expect(
      resolveSherpaEntry({ isPackaged: false, resourcesPath: res, startDir }),
    ).toBe(join(wrapper, "sherpa-onnx.js"));
  });

  it("dev: walks up to a node_modules that holds the package", () => {
    const root = tmp();
    const pkg = join(root, "node_modules", "sherpa-onnx-node");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "sherpa-onnx.js"), "x");
    const deep = join(root, "packages", "gui", "out", "main");
    mkdirSync(deep, { recursive: true });
    expect(
      resolveSherpaEntry({
        isPackaged: false,
        resourcesPath: "/unused",
        startDir: deep,
      }),
    ).toBe(join(pkg, "sherpa-onnx.js"));
  });

  it("null when the runtime is nowhere to be found", () => {
    expect(
      resolveSherpaEntry({
        isPackaged: false,
        resourcesPath: join(tmp(), "none"),
        startDir: join(tmp(), "a", "b"),
      }),
    ).toBeNull();
  });
});

describe("createTtsSynthesizer — the toggle mid-reply (ADR 0042 §7c)", () => {
  it("a request while 实时语音 is off answers null without asking the worker", async () => {
    const flag = { on: false };
    const { synth } = setup({ enabled: () => flag.on });
    await expect(synth.synthesize(REQ)).resolves.toBeNull();
    expect(children).toHaveLength(0);
  });
});

describe("R151 worker ownership", () => {
  it("a retired worker exit cannot settle the replacement worker's pending audio", async () => {
    const { synth } = setup();
    const first = synth.synthesize(REQ), retired = ready();
    await Promise.resolve(); synth.stopWorker();
    await expect(first).resolves.toBeNull();
    const next = synth.synthesize({ ...REQ, utteranceId: "replacement" }), replacement = ready();
    await Promise.resolve();
    let settled = false; void next.then(() => { settled = true; });
    retired.exit(0); await Promise.resolve();
    expect(settled).toBe(false); expect(replacement.killed()).toBe(false);
    const request = replacement.sent.find((value) => (value as {type?:string}).type === "synth") as {id:number};
    replacement.emit({ type: "audio", id: request.id, samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 });
    expect(await next).not.toBeNull(); synth.dispose();
  });
  it("a rejected old init cannot tear down a new start and selected voice parameters survive dispatch", async () => {
    const { synth } = setup();
    const first = synth.synthesize(REQ), retired = children.at(-1)!;
    retired.emit({ type: "initError", message: "old initialization failed" });
    synth.stopWorker();
    const next = synth.synthesize({ ...REQ, utteranceId: "replacement", speakerId: 3, speed: 0.75 }), replacement = ready();
    await expect(first).resolves.toBeNull(); await Promise.resolve();
    retired.exit(1);
    expect(replacement.killed()).toBe(false); expect(synth.status().running).toBe(true);
    const request = replacement.sent.find((value) => (value as {type?:string}).type === "synth") as {id:number;speakerId:number;speed:number};
    expect(request).toMatchObject({ speakerId: 3, speed: 0.75 });
    replacement.emit({ type: "audio", id: request.id, samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 });
    expect(await next).not.toBeNull(); synth.dispose();
  });
});

/** Execute the real worker protocol with a fake native addon; no model/network. */
function workerHarness(metadata = { sampleRate: 22050, numSpeakers: 174 }, fixture: { files?: readonly string[]; presets?: Record<string, unknown> } = {}) {
  const replies: Record<string, unknown>[] = [], configs: Record<string, unknown>[] = [];
  const applyCommChannel = vi.fn((samples: Float32Array, _sampleRate?: number, _options?: unknown) => samples);
  const files = new Set(fixture.files ?? []);
  const statSync = vi.fn((file: string) => (files.has(file) ? { isFile: () => true } : undefined));
  const generate = vi.fn((_request: unknown) => ({ samples: new Float32Array([0.1, -0.2]), sampleRate: metadata.sampleRate }));
  const mapText = vi.fn((text: string) => `mapped:${text}`);
  const makeMapper = vi.fn(() => ({ punctuation: true, english: true, toSherpaText: mapText }));
  const readText = vi.fn(() => "fixture");
  let dispatch!: (event: { data: Record<string, unknown> }) => void;
  let cwd = join(tmpdir(), "herta-vits-virtual-only");
  runInNewContext(readFileSync(join(__dirname, "tts-worker.cjs"), "utf8"), {
    __dirname: cwd, Int16Array, Float32Array, setImmediate,
    process: { cwd: () => cwd, chdir: (next: string) => { cwd = next; }, exit: vi.fn(), parentPort: {
      postMessage: (value: Record<string, unknown>) => replies.push(value),
      on: (_name: string, handler: typeof dispatch) => { dispatch = handler; },
    } },
    require: (name: string) => {
      if (name === "node:path") return nodePath;
      if (name === "node:os") return { availableParallelism: () => 2 };
      if (name === "node:fs") return { readFileSync: readText, statSync };
      if (name.endsWith("comm-channel-effect.cjs")) return { COMM_CHANNEL_PRESETS: fixture.presets ?? {}, applyCommChannel };
      if (name.endsWith("sherpa-punctuation.cjs")) return { createSherpaTextMapper: makeMapper };
      if (name === "fake-sherpa") return {
        OfflineTts: class { sampleRate = metadata.sampleRate; numSpeakers = metadata.numSpeakers; generate = generate;
          constructor(config: Record<string, unknown>) { configs.push(config); } },
        GenerationConfig: class { constructor(options: Record<string, unknown>) { Object.assign(this, options); } },
      };
      throw Error("Unexpected worker dependency");
    },
  });
  return { replies, configs, generate, makeMapper, mapText, readText, applyCommChannel, statSync, root: () => cwd,
    send: (data: Record<string, unknown>) => dispatch({ data }),
    init: (extra: Record<string, unknown> = {}) => dispatch({ data: { type: "init", modelRoot: cwd, modelFile: "model.onnx", sherpaPath: "fake-sherpa", effect: "none", ...extra } }),
  };
}

describe("VITS fixed worker layout", () => {
  it("nativeFloatNaN rejects corrupt native audio instead of emitting silent PCM", async () => {
    const worker = workerHarness({ sampleRate: 24000, numSpeakers: 1 }); worker.init();
    const invalid = [
      { samples: new Float32Array([0.2, NaN]), sampleRate: 24000 },
      { samples: new Float32Array([Infinity]), sampleRate: 24000 },
      { samples: new Float32Array([-Infinity]), sampleRate: 24000 },
      { samples: new Float32Array(), sampleRate: 24000 },
      { samples: new Float32Array([0.2]), sampleRate: 22050 },
    ];
    for (const [index, audio] of invalid.entries()) {
      worker.generate.mockReturnValueOnce(audio);
      worker.send({ type: "synth", id: index, utteranceId: `invalid-${index}`, text: "检查音频", lang: "zh", speakerId: 0 });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(worker.replies.at(-1)).toMatchObject({ type: "synthError", id: index,
        message: index < 3 ? "non-finite native audio output" : "invalid native audio output" });
    }
    expect(worker.replies.some(reply => reply.type === "audio")).toBe(false);
    worker.generate.mockReturnValueOnce({ samples: new Float32Array([-1, 0, 1]), sampleRate: 24000 });
    worker.send({ type: "synth", id: 9, utteranceId: "valid", text: "正常音频", lang: "zh", speakerId: 0 });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(worker.replies.at(-1)).toMatchObject({ type: "audio", id: 9, sampleRate: 24000, samples: new Int16Array([-32768, 0, 32767]) });
  });
  it("VITS branch uses its fixed Chinese frontend and original text while default Kokoro retains its mapper", async () => {
    const vits = workerHarness(); vits.init({ modelKind: "vits-zh" });
    expect(vits.configs[0]).toMatchObject({ model: { vits: { model: "model.onnx", tokens: "frontend/tokens.txt", lexicon: "frontend/lexicon.txt" }, provider: "cpu" },
      ruleFsts: "frontend/phone.fst,frontend/date.fst,frontend/number.fst" });
    expect((vits.configs[0]!.model as Record<string, unknown>).kokoro).toBeUndefined();
    expect(vits.makeMapper).not.toHaveBeenCalled(); expect(vits.readText).not.toHaveBeenCalled();
    expect(vits.replies[0]).toMatchObject({ type: "ready", sampleRate: 22050, numSpeakers: 174, placeholders: false });
    vits.send({ type: "synth", id: 1, utteranceId: "vits", seq: 0, text: "你好，世界。", lang: "zh", speakerId: 173, speed: 0.8 });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(vits.generate).toHaveBeenCalledWith(expect.objectContaining({ text: "你好，世界。", generationConfig: expect.objectContaining({ sid: 173, speed: 0.8 }), enableExternalBuffer: false }));
    expect(vits.replies.at(-1)).toMatchObject({ type: "audio", sampleRate: 22050 });
    const kokoro = workerHarness(); kokoro.init();
    expect(kokoro.configs[0]!.model).toHaveProperty("kokoro"); expect(kokoro.makeMapper).toHaveBeenCalledOnce();
    kokoro.send({ type: "synth", id: 2, utteranceId: "old", seq: 0, text: "旧模式。", lang: "zh" });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(kokoro.generate).toHaveBeenCalledWith(expect.objectContaining({ text: "mapped:旧模式。" }));
  });
  it("VITS branch rejects out-of-model speakers in both coordinator and worker before native generation", async () => {
    const worker = workerHarness(); worker.init({ modelKind: "vits-zh" });
    for (const speakerId of [-1, 174, 1.5]) worker.send({ type: "synth", id: speakerId, utteranceId: "invalid", text: "不应合成", lang: "zh", speakerId });
    expect(worker.generate).not.toHaveBeenCalled(); expect(worker.replies.slice(1).every(reply => reply.type === "synthError")).toBe(true);
    const { synth } = setup({ modelKind: "vits-zh" });
    try {
      const invalid = synth.synthesize({ ...REQ, speakerId: 174 }); const child = ready();
      expect(child.sent[0]).toMatchObject({ type: "init", modelKind: "vits-zh" });
      await expect(invalid).resolves.toBeNull();
      expect(child.sent.some(value => (value as { type: string }).type === "synth")).toBe(false);
      const valid = synth.synthesize({ ...REQ, speakerId: 173 }); await Promise.resolve();
      const request = child.sent.at(-1) as { id: number; speakerId: number };
      expect(request.speakerId).toBe(173); child.emit({ type: "synthError", id: request.id, cancelled: true });
      await expect(valid).resolves.toBeNull();
    } finally { synth.dispose(); }
  });
  it("VITS branch refuses unknown kinds and invalid model metadata without a usable worker", async () => {
    for (const modelKind of ["script", null]) {
      const unknown = workerHarness(); unknown.init({ modelKind });
      expect(unknown.configs).toHaveLength(0); expect(unknown.replies[0]).toMatchObject({ type: "initError" });
      const invalidKind = setup({ modelKind: modelKind as "vits-zh" }).synth;
      try { expect(invalidKind.available()).toBe(false); await expect(invalidKind.synthesize(REQ)).resolves.toBeNull(); expect(children).toHaveLength(0); }
      finally { invalidKind.dispose(); }
    }
    for (const metadata of [{ sampleRate: 0, numSpeakers: 174 }, { sampleRate: 22050, numSpeakers: 0 }]) {
      const worker = workerHarness(metadata); worker.init({ modelKind: "vits-zh" });
      expect(worker.replies[0]).toMatchObject({ type: "initError" });
      worker.send({ type: "synth", id: 1, utteranceId: "invalid", speakerId: 0 }); expect(worker.generate).not.toHaveBeenCalled();
      const { synth } = setup({ modelKind: "vits-zh" });
      try { const pending = synth.synthesize(REQ); const child = children.at(-1)!; child.emit({ type: "ready", ...metadata });
        await expect(pending).resolves.toBeNull(); expect(child.killed()).toBe(true); }
      finally { synth.dispose(); }
    }
  });
});

describe("R155 chat voice: lexicon overrides and per-unit effect", () => {
  it("worker loads host overrides before the bundle lexicons and refuses unsafe lists before native init", () => {
    const override = join(tmpdir(), "herta-lexicon-overrides.txt");
    const worker = workerHarness({ sampleRate: 24000, numSpeakers: 1 }, { files: [override] });
    worker.init({ lexiconOverrides: [override] });
    expect(worker.replies[0]).toMatchObject({ type: "ready" });
    expect((worker.configs[0]!.model as { kokoro: { lexicon: string } }).kokoro.lexicon)
      .toBe("../herta-lexicon-overrides.txt,frontend/lexicon-us-en.txt,frontend/lexicon-zh.txt");
    const plain = workerHarness({ sampleRate: 24000, numSpeakers: 1 }); plain.init();
    expect((plain.configs[0]!.model as { kokoro: { lexicon: string } }).kokoro.lexicon).toBe("frontend/lexicon-us-en.txt,frontend/lexicon-zh.txt");
    const missing = join(tmpdir(), "absent-overrides.txt");
    const refusals: readonly (readonly [unknown, "kokoro" | "vits-zh"])[] = [
      [["relative.txt"], "kokoro"], [[missing], "kokoro"], [Array(5).fill(override), "kokoro"],
      [override, "kokoro"], [[7], "kokoro"], [[override], "vits-zh"],
    ];
    for (const [lexiconOverrides, modelKind] of refusals) {
      const refused = workerHarness({ sampleRate: 24000, numSpeakers: 1 }, { files: [override] });
      refused.init({ lexiconOverrides, modelKind });
      expect(refused.replies[0]).toMatchObject({ type: "initError" });
      expect(refused.configs).toHaveLength(0);
    }
  });
  it("worker applies a requested preset to that unit only and refuses an unknown one before generation", async () => {
    const worker = workerHarness({ sampleRate: 24000, numSpeakers: 1 }, { presets: { terminal_textured: {} } });
    worker.init({ effect: "none" });
    const tick = () => new Promise<void>(resolve => setImmediate(resolve));
    worker.send({ type: "synth", id: 1, utteranceId: "u", seq: 0, text: "一。", lang: "zh", effect: "terminal_textured" }); await tick();
    expect(worker.applyCommChannel).toHaveBeenCalledOnce();
    expect(worker.applyCommChannel.mock.calls[0]![2]).toEqual({ preset: "terminal_textured" });
    worker.send({ type: "synth", id: 2, utteranceId: "u", seq: 1, text: "二。", lang: "zh" }); await tick();
    worker.send({ type: "synth", id: 3, utteranceId: "u", seq: 2, text: "三。", lang: "zh", effect: "none" }); await tick();
    expect(worker.applyCommChannel).toHaveBeenCalledOnce();
    expect(worker.replies.filter(reply => reply.type === "audio").map(reply => reply.id)).toEqual([1, 2, 3]);
    for (const effect of ["reverb", "__proto__", "toString", 7]) {
      worker.send({ type: "synth", id: 9, utteranceId: "u", seq: 3, text: "四。", lang: "zh", effect }); await tick();
      expect(worker.replies.at(-1)).toMatchObject({ type: "synthError", id: 9, message: "invalid voice parameters" });
    }
    expect(worker.generate).toHaveBeenCalledTimes(3);
  });
  it("coordinator forwards overrides at init and the unit effect at dispatch; a malformed effect never reaches the worker", async () => {
    const override = join(tmpdir(), "herta-lexicon-overrides.txt");
    const { synth } = setup({ lexiconOverrides: [override] });
    try {
      const first = synth.synthesize({ ...REQ, effect: "terminal_textured" }); const child = ready(); await Promise.resolve();
      expect(child.sent[0]).toMatchObject({ type: "init", lexiconOverrides: [override] });
      const request = child.sent.at(-1) as { type: string; id: number; effect?: string };
      expect(request).toMatchObject({ type: "synth", effect: "terminal_textured" });
      child.emit({ type: "audio", id: request.id, samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 });
      expect(await first).not.toBeNull();
      const plain = synth.synthesize({ ...REQ, utteranceId: "u2" }); await Promise.resolve(); await Promise.resolve();
      const second = child.sent.at(-1) as { id: number; effect?: string };
      expect(second).not.toHaveProperty("effect");
      child.emit({ type: "audio", id: second.id, samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 });
      expect(await plain).not.toBeNull();
      const sent = child.sent.length;
      for (const effect of ["Bad Effect!", "", "x".repeat(41)])
        await expect(synth.synthesize({ ...REQ, utteranceId: `bad-${effect.length}`, effect })).resolves.toBeNull();
      expect(child.sent).toHaveLength(sent);
    } finally { synth.dispose(); }
    const bare = setup().synth;
    try { void bare.synthesize(REQ); expect(children.at(-1)!.sent[0]).not.toHaveProperty("lexiconOverrides"); }
    finally { bare.dispose(); }
  });
});

describe("R193 model preparation before the worker starts", () => {
  /** A prepareModel the test settles by hand; each directory records when it is loaded and released. */
  function manualPrep() {
    const calls: { root: string; signal: AbortSignal; resolve: (model: PreparedModel) => void }[] = [];
    const events: string[] = [];
    const prepareModel = (root: string, signal: AbortSignal) =>
      new Promise<PreparedModel>((resolve) => { calls.push({ root, signal, resolve }); });
    const model = (name: string): PreparedModel => ({
      root: `/prepared/${name}`,
      loaded: () => { events.push(`loaded ${name}`); },
      release: () => { events.push(`release ${name}`); },
    });
    return { calls, events, prepareModel, model };
  }
  function setupPrep(prepareModel: TtsSynthesizerOpts["prepareModel"], log: (line: string) => void = () => undefined) {
    const modelRoot = makeBundle(tmp());
    const synth = createTtsSynthesizer({ modelRoots: [modelRoot], workerPath: "/fake/tts-worker.cjs", sherpaPath: "/fake/sherpa-onnx.js",
      enabled: () => true, log, prepareModel });
    return { synth, modelRoot };
  }
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };

  it("forks only once the model is prepared, loads from that directory, and reports it loaded at ready and released at exit", async () => {
    const prep = manualPrep();
    const { synth, modelRoot } = setupPrep(prep.prepareModel);
    const p = synth.synthesize(REQ);
    await flush();
    expect(children).toHaveLength(0);
    expect(prep.calls.map((call) => call.root)).toEqual([modelRoot]);
    expect(synth.status().running).toBe(true);
    prep.calls[0]!.resolve(prep.model("a"));
    await flush();
    expect(children).toHaveLength(1);
    const child = children[0]!;
    expect(child.sent[0]).toMatchObject({ type: "init", modelRoot: "/prepared/a" });
    expect(prep.events).toEqual([]);
    ready();
    await flush();
    expect(prep.events).toEqual(["loaded a"]);
    const request = child.sent[1] as { type: string; id: number };
    expect(request.type).toBe("synth");
    child.emit({ type: "audio", id: request.id, samples: new Int16Array([1]), sampleRate: 24000, durationMs: 1 });
    await expect(p).resolves.toMatchObject({ sampleRate: 24000 });
    synth.stopWorker();
    // Released when the worker has gone, not when it was asked to.
    expect(prep.events).toEqual(["loaded a"]);
    child.exit(0);
    expect(prep.events).toEqual(["loaded a", "release a"]);
    expect(prep.calls[0]!.signal.aborted).toBe(false);
    const next = synth.synthesize({ ...REQ, seq: 1 });
    await flush();
    expect(prep.calls).toHaveLength(2);
    synth.dispose();
    expect(prep.calls[1]!.signal.aborted).toBe(true);
    await expect(next).resolves.toBeNull();
  });

  it("a stop during preparation aborts it, forks nothing, and hands a late directory straight back", async () => {
    const prep = manualPrep();
    const { synth } = setupPrep(prep.prepareModel);
    synth.warm();
    await flush();
    expect(synth.status().running).toBe(true);
    synth.stopWorker();
    expect(prep.calls[0]!.signal.aborted).toBe(true);
    expect(synth.status().running).toBe(false);
    prep.calls[0]!.resolve(prep.model("late"));
    await flush();
    expect(children).toHaveLength(0);
    expect(prep.events).toEqual(["release late"]);
    // A stop is not a failure: the next request prepares again.
    expect(synth.available()).toBe(true);
    const p = synth.synthesize(REQ);
    await flush();
    prep.calls[1]!.resolve(prep.model("b"));
    await flush();
    expect(children).toHaveLength(1);
    synth.dispose();
    await expect(p).resolves.toBeNull();
    children[0]!.exit(0);
    expect(prep.events).toEqual(["release late", "release b"]);
  });

  it("a failed preparation is a failed start: the request types unvoiced and the restart budget still ends it", async () => {
    const logs: string[] = [];
    const prepareModel = vi.fn(async (): Promise<PreparedModel> => { throw new Error("sealed voice pack: changed after signing"); });
    const { synth } = setupPrep(prepareModel, (line) => logs.push(line));
    for (let i = 0; i < 3; i += 1) {
      await expect(synth.synthesize({ ...REQ, seq: i })).resolves.toBeNull();
      await flush();
    }
    expect(prepareModel).toHaveBeenCalledTimes(3);
    expect(children).toHaveLength(0);
    expect(synth.available()).toBe(false);
    expect(synth.status().failed).toBe(true);
    expect(logs).toContain("model preparation failed: sealed voice pack: changed after signing");
  });

  it("the init deadline covers the preparation: one that never finishes is aborted and counted", async () => {
    vi.useFakeTimers();
    const prep = manualPrep();
    const { synth } = setupPrep(prep.prepareModel);
    const p = synth.synthesize(REQ);
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(p).resolves.toBeNull();
    expect(prep.calls[0]!.signal.aborted).toBe(true);
    prep.calls[0]!.resolve(prep.model("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(children).toHaveLength(0);
    expect(prep.events).toEqual(["release late"]);
    expect(synth.status().running).toBe(false);
  });

  it("a worker that exits after ready releases its directory, and the next request prepares a new one", async () => {
    const prep = manualPrep();
    const { synth } = setupPrep(prep.prepareModel);
    const p = synth.synthesize(REQ);
    await flush();
    prep.calls[0]!.resolve(prep.model("a"));
    await flush();
    ready();
    await flush();
    children[0]!.exit(1);
    await expect(p).resolves.toBeNull();
    expect(prep.events).toEqual(["loaded a", "release a"]);
    const next = synth.synthesize({ ...REQ, seq: 1 });
    await flush();
    expect(prep.calls).toHaveLength(2);
    synth.dispose();
    await expect(next).resolves.toBeNull();
  });

  it("a bundle that changes during preparation stops that start", async () => {
    const prep = manualPrep();
    const first = makeBundle(tmp());
    const second = makeBundle(tmp());
    let complete = new Set([first, second]);
    const synth = createTtsSynthesizer({ modelRoots: [first, second], bundleComplete: (root) => complete.has(root),
      workerPath: "/fake/tts-worker.cjs", sherpaPath: "/fake/sherpa-onnx.js", enabled: () => true, log: () => undefined, prepareModel: prep.prepareModel });
    synth.warm();
    await flush();
    complete = new Set([second]);
    expect(synth.refreshBundle()).toBe(true);
    expect(prep.calls[0]!.signal.aborted).toBe(true);
    expect(synth.status().modelRoot).toBe(second);
    synth.warm();
    await flush();
    expect(prep.calls[1]!.root).toBe(second);
    synth.dispose();
  });
});
