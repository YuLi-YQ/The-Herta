// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { TtsSynthesizerOpts } from "./synthesizer.js";

const made: TtsSynthesizerOpts[] = [];
const synthesize = vi.fn(async (_request: unknown) => ({ samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 }));
vi.mock("./synthesizer.js", () => ({
  resolveSherpaEntry: () => "/fake/sherpa-onnx.js",
  createTtsSynthesizer: (opts: TtsSynthesizerOpts) => {
    made.push(opts);
    return { status: () => ({ runtime: true, bundle: true, failed: false }), available: () => true, synthesize,
      stopWorker: vi.fn(), cancel: vi.fn(), dispose: vi.fn() };
  },
}));
const { CHAT_LEXICON_OVERRIDES, CHAT_LOCAL_VOICES, CHAT_MODEL_ID, createLocalChatSpeechEngine } = await import("./chat-local-engine.js");

const dirs: string[] = [];
afterEach(() => { made.length = 0; synthesize.mockClear(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function tmp() { const dir = mkdtempSync(join(tmpdir(), "herta-chat-engine-")); dirs.push(dir); return dir; }
function bundle(root: string) {
  mkdirSync(join(root, "frontend", "espeak-ng-data"), { recursive: true });
  for (const name of ["model.int8-81mb.onnx", "voices.bin", "frontend/tokens.txt", "frontend/lexicon-us-en.txt", "frontend/lexicon-zh.txt",
    "frontend/phone-zh.fst", "frontend/date-zh.fst", "frontend/number-zh.fst"]) writeFileSync(join(root, name), "x");
  return root;
}
const engine = (root: string, lexiconOverrides?: string) => createLocalChatSpeechEngine({ modelRoot: root, workerPath: "/fake/tts-worker.cjs",
  startDir: root, isPackaged: true, resourcesPath: root, ...(lexiconOverrides === undefined ? {} : { lexiconOverrides }) });

it("R155 offers the single upstream e72 voice from its fixed bundle and admits only a plain override file", () => {
  expect(CHAT_MODEL_ID).toBe("herta-best-e72");
  expect(CHAT_LOCAL_VOICES).toEqual([{ id: "herta-e72", label: "黑塔", language: "zh", speakerId: 0 }]);
  const root = tmp(), file = join(root, CHAT_LEXICON_OVERRIDES);
  writeFileSync(file, "上调 ㄕ ㄤ 4 ㄊ 要 2 /\n");
  engine(join(root, "bundle"), file).dispose();
  expect(made.at(-1)).toMatchObject({ modelRoots: [join(root, "bundle")], modelFile: "model.int8-81mb.onnx", effect: "none", lexiconOverrides: [file] });
  writeFileSync(join(root, "empty.txt"), "");
  for (const candidate of [join(root, "absent.txt"), root, join(root, "empty.txt"), CHAT_LEXICON_OVERRIDES, undefined]) {
    engine(join(root, "bundle"), candidate).dispose();
    expect(made.at(-1)!.lexiconOverrides).toEqual([]);
  }
});

it("R155 accepts only a complete contained bundle and checks the manifest sizes", async () => {
  const root = tmp(); engine(join(root, "bundle")).dispose();
  const { bundleComplete, bundleCompleteAsync } = made.at(-1)!;
  expect(bundleComplete!(join(root, "bundle"))).toBe(false);
  const full = bundle(join(root, "bundle"));
  expect(bundleComplete!(full)).toBe(true); expect(await bundleCompleteAsync!(full)).toBe(true);
  const manifest = (bytes: number) => JSON.stringify({ schema: 1, release: "herta-best-e72", model: "model.int8-81mb.onnx", runtime_voice: "voices.bin",
    files: [{ path: "voices.bin", bytes, sha256: "0".repeat(64) }] });
  writeFileSync(join(full, "manifest.json"), manifest(1));
  expect(bundleComplete!(full)).toBe(true); expect(await bundleCompleteAsync!(full)).toBe(true);
  writeFileSync(join(full, "manifest.json"), manifest(2));
  expect(bundleComplete!(full)).toBe(false); expect(await bundleCompleteAsync!(full)).toBe(false);
});

it("R155 sends speaker 0, the saved rate and the saved effect, and never synthesizes for an unknown voice", async () => {
  const root = tmp(), chat = engine(root);
  try {
    const signal = new AbortController().signal;
    expect(await chat.engine.synthesize({ utteranceId: "j", seq: 0, text: "临时上调。", lang: "zh", voiceId: "herta-e72", rate: 1.2, effect: "terminal_textured" }, signal)).not.toBeNull();
    expect(synthesize).toHaveBeenLastCalledWith({ utteranceId: "j", seq: 0, text: "临时上调。", lang: "zh", speakerId: 0, speed: 1.2, effect: "terminal_textured" });
    expect(await chat.engine.synthesize({ utteranceId: "j", seq: 1, text: "旧音色。", lang: "zh", voiceId: "zf_001", rate: 1, effect: "none" }, signal)).toBeNull();
    expect(synthesize).toHaveBeenCalledOnce();
  } finally { chat.dispose(); }
});
