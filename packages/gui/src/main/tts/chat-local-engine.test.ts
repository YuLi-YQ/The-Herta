// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      stopWorker, cancel: cancelUtterance, warm, dispose: vi.fn() };
  },
}));
const stopWorker = vi.fn(), cancelUtterance = vi.fn(), warm = vi.fn();
const { CHAT_LEXICON_OVERRIDES, CHAT_LOCAL_VOICES, CHAT_MODEL_ID, createLocalChatSpeechEngine } = await import("./chat-local-engine.js");

const dirs: string[] = [];
afterEach(() => { made.length = 0; synthesize.mockClear(); stopWorker.mockClear(); cancelUtterance.mockClear(); warm.mockClear(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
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

it("R172 keeps the worker loaded between readings and restarts it only when a unit fails on its own", async () => {
  const root = tmp(), chat = engine(root);
  const unit = (utteranceId: string, signal = new AbortController().signal) =>
    chat.engine.synthesize({ utteranceId, seq: 0, text: "临时上调。", lang: "zh", voiceId: "herta-e72", rate: 1.2, effect: "none" }, signal);
  try {
    chat.engine.warm!(); expect(warm).toHaveBeenCalledOnce();
    // One reading after another, and a stop in between: the model is never unloaded.
    expect(await unit("first")).not.toBeNull();
    chat.engine.cancel("first"); expect(cancelUtterance).toHaveBeenLastCalledWith("first");
    expect(await unit("second")).not.toBeNull();
    expect(await unit("third")).not.toBeNull(); expect(cancelUtterance).toHaveBeenLastCalledWith("second");
    expect(stopWorker).not.toHaveBeenCalled();
    // A unit in flight when its job is stopped is dropped, not killed.
    const stopping = new AbortController(); let finish!: (value: null) => void;
    synthesize.mockImplementationOnce(() => new Promise<null>(resolve => { finish = resolve; }) as never);
    const pending = unit("stopped", stopping.signal);
    stopping.abort(); expect(cancelUtterance).toHaveBeenLastCalledWith("stopped");
    finish(null); expect(await pending).toBeNull();
    expect(stopWorker).not.toHaveBeenCalled();
    // No audio and nobody stopped it: the worker may be stuck, so the next unit gets a new one.
    synthesize.mockResolvedValueOnce(null as never);
    expect(await unit("stuck")).toBeNull();
    expect(stopWorker).toHaveBeenCalledOnce();
  } finally { chat.dispose(); }
});

it("R175 suspend unloads the worker and drops in-flight audio without preventing later warmup", async () => {
  const chat = engine(tmp());
  let finish!: (value: Awaited<ReturnType<typeof synthesize>>) => void;
  synthesize.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = chat.engine.synthesize({ utteranceId: "old", seq: 0, text: "测试正文。", lang: "zh", voiceId: "herta-e72", rate: 1.2, effect: "none" }, new AbortController().signal);
  chat.engine.suspend!();
  expect(stopWorker).toHaveBeenCalledOnce();
  finish({ samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 });
  expect(await pending).toBeNull();
  chat.engine.warm!(); expect(warm).toHaveBeenCalledOnce();
  expect(await chat.engine.synthesize({ utteranceId: "new", seq: 0, text: "新正文。", lang: "zh", voiceId: "herta-e72", rate: 1.2, effect: "none" }, new AbortController().signal)).not.toBeNull();
  chat.dispose();
});

/** Shape of one row the frontend can use: 1-3 phone tokens and a tone per syllable, "/" only between words,
 *  and one syllable per character (an erhua R folds 儿 into the syllable before it). */
function rowProblem(word: string, tokens: string[]): string | null {
  if (!/^\p{Script=Han}{1,10}$/u.test(word)) return "word must be 1-10 Han characters (longer rows never match)";
  if (tokens.at(-1) !== "/") return "row must end with /";
  let phones = 0, syllables = 0, erhua = 0, previous = "/";
  for (const token of tokens) {
    if (token === "/") { if (phones > 0 || previous === "/") return "misplaced /"; }
    else if (/^[1-5]$/.test(token)) { if (phones < 1 || phones > 3) return "syllable needs 1-3 phones before its tone"; syllables++; phones = 0; }
    else if ([...token].length === 1) { phones++; if (token === "R") erhua++; }
    else return `token "${token}" is not a single character`;
    previous = token;
  }
  return syllables + erhua === [...word].length ? null : "syllables do not match the characters";
}

it("R157 keeps the app's override file loadable and holds the readings chosen by ear", () => {
  const bytes = readFileSync(new URL("../../../resources/tts/herta-lexicon-overrides.txt", import.meta.url));
  // The engine admits a non-empty file of at most 64 KiB; sherpa keeps the first row of a word, so a duplicate is silently lost.
  expect(bytes.length).toBeGreaterThan(0); expect(bytes.length).toBeLessThanOrEqual(64 * 1024);
  const text = bytes.toString("utf8");
  expect(text.charCodeAt(0)).not.toBe(0xfeff); expect(text).not.toContain("\r"); expect(text.endsWith(" /\n")).toBe(true);
  const rows = text.slice(0, -1).split("\n").map(line => { const [word = "", ...tokens] = line.split(" "); return { word, tokens }; });
  expect(rows.flatMap(({ word, tokens }) => { const problem = rowProblem(word, tokens); return problem ? [`${word}: ${problem}`] : []; })).toEqual([]);
  const reading = new Map(rows.map(({ word, tokens }): [string, string] => [word, tokens.join(" ")]));
  expect(reading.size).toBe(rows.length);
  // R155/R156 fixes, the R157 cross-word third tones, and two of the rows that keep a word starting with the second character whole.
  expect(Object.fromEntries(["上调", "消息", "把你", "已准备", "给你", "我想", "我也", "我想起", "我也许"].map(word => [word, reading.get(word)]))).toEqual({
    "上调": "ㄕ ㄤ 4 ㄊ 要 2 /", "消息": "ㄒ 要 1 ㄒ ㄧ 1 /", "把你": "ㄅ ㄚ 2 ㄋ ㄧ 3 /", "已准备": "ㄧ 2 ㄓ 文 3 ㄅ ㄟ 4 /", "给你": "ㄍ ㄟ 2 ㄋ ㄧ 3 /",
    "我想": "我 2 ㄒ 阳 3 /", "我也": "我 2 ㄝ 3 /", "我想起": "我 3 / ㄒ 阳 2 ㄑ ㄧ 3 /", "我也许": "我 3 / ㄝ 2 ㄒ ㄩ 3 /",
  });
});
