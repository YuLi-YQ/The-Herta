// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSpeechEvent } from "../../shared/chat-speech.js";
import { createChatSpeechController } from "../chat-speech-controller.js";
import type { TtsSynthesizerOpts } from "./synthesizer.js";

const made: TtsSynthesizerOpts[] = [];
const synthesize = vi.fn(async (_request: unknown) => ({ samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 }));
vi.mock("./synthesizer.js", () => ({
  resolveSherpaEntry: () => "/fake/sherpa-onnx.js",
  createTtsSynthesizer: (opts: TtsSynthesizerOpts) => {
    made.push(opts);
    const own = fakes.get(opts.modelFile ?? ""); if (own) return own;
    return { status: () => ({ runtime: true, bundle: true, failed: false }), available: () => true, synthesize,
      stopWorker, cancel: cancelUtterance, warm, refreshBundle: vi.fn(() => true), dispose: vi.fn() };
  },
}));
const stopWorker = vi.fn(), cancelUtterance = vi.fn(), warm = vi.fn();
/** R180: a synthesizer of its own for the pack with this model file; the others share the mocks above. */
const fakes = new Map<string, ReturnType<typeof fake>>();
function fake(initial: { runtime?: boolean; bundle?: boolean; failed?: boolean; running?: boolean } = {}) {
  const state = { runtime: true, bundle: true, failed: false, running: false, ...initial };
  return { state, status: () => ({ ...state }), available: () => state.runtime && state.bundle && !state.failed,
    synthesize: vi.fn(async (_request: unknown) => { state.running = true; return { samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 }; }),
    stopWorker: vi.fn(() => { state.running = false; }), cancel: vi.fn(), warm: vi.fn(() => { state.running = true; }), refreshBundle: vi.fn(() => state.bundle), dispose: vi.fn() };
}
const { CHAT_GENERIC_PACK, CHAT_HERTA_PACK, CHAT_LEXICON_OVERRIDES, CHAT_LOCAL_VOICES, CHAT_MODEL_ID, chatVoicePackInstalled, chatVoicePackSources, createLocalChatSpeechEngine } = await import("./chat-local-engine.js");

const dirs: string[] = [];
afterEach(() => { made.length = 0; fakes.clear(); synthesize.mockClear(); stopWorker.mockClear(); cancelUtterance.mockClear(); warm.mockClear(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function tmp() { const dir = mkdtempSync(join(tmpdir(), "herta-chat-engine-")); dirs.push(dir); return dir; }
function bundle(root: string, modelFile = "model.int8-81mb.onnx") {
  mkdirSync(join(root, "frontend", "espeak-ng-data"), { recursive: true });
  for (const name of [modelFile, "voices.bin", "frontend/tokens.txt", "frontend/lexicon-us-en.txt", "frontend/lexicon-zh.txt",
    "frontend/phone-zh.fst", "frontend/date-zh.fst", "frontend/number-zh.fst"]) writeFileSync(join(root, name), "x");
  return root;
}
const engine = (root: string, lexiconOverrides?: string) => createLocalChatSpeechEngine({ packs: [{ pack: CHAT_HERTA_PACK, roots: [{ path: root }] }], workerPath: "/fake/tts-worker.cjs",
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
  expect(await chatVoicePackInstalled(full)).toBe(true);
  expect(await chatVoicePackInstalled(full, CHAT_HERTA_PACK, true)).toBe(false);
  const manifest = (bytes: number) => JSON.stringify({ schema: 1, release: "herta-best-e72", model: "model.int8-81mb.onnx", runtime_voice: "voices.bin",
    files: [{ path: "voices.bin", bytes, sha256: "0".repeat(64) }] });
  writeFileSync(join(full, "manifest.json"), manifest(1));
  expect(bundleComplete!(full)).toBe(true); expect(await bundleCompleteAsync!(full)).toBe(true);
  writeFileSync(join(full, "manifest.json"), manifest(2));
  expect(bundleComplete!(full)).toBe(false); expect(await bundleCompleteAsync!(full)).toBe(false);
  expect(await chatVoicePackInstalled(full)).toBe(false);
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

/** Both packs, each with a synthesizer of its own. */
function twoPacks(herta: Parameters<typeof fake>[0] = {}, generic: Parameters<typeof fake>[0] = {}) {
  const root = tmp(), h = fake(herta), g = fake(generic);
  fakes.set(CHAT_HERTA_PACK.modelFile, h); fakes.set(CHAT_GENERIC_PACK.modelFile, g);
  const chat = createLocalChatSpeechEngine({ packs: chatVoicePackSources({ builtIn: join(root, "app"), user: join(root, "user") }),
    workerPath: "/fake/tts-worker.cjs", startDir: root, isPackaged: true, resourcesPath: root });
  return { root, chat, herta: h, generic: g };
}
const unitFor = (voiceId: string, utteranceId = "j") => ({ utteranceId, seq: 0, text: "测试正文。", lang: "zh" as const, voiceId, rate: 1.2, effect: "none" as const });

it("R180 looks for the Herta voice in the user's directory first and for the built-in voice only beside the application", () => {
  expect(CHAT_HERTA_PACK).toMatchObject({ id: "herta-best-e72", modelFile: "model.int8-81mb.onnx", listedWhenMissing: true, voices: CHAT_LOCAL_VOICES });
  expect(CHAT_GENERIC_PACK).toMatchObject({ modelFile: "model.onnx", listedWhenMissing: false });
  expect(CHAT_GENERIC_PACK.voices.map(voice => voice.id)).toEqual(["generic-zh"]);
  const all = [...CHAT_HERTA_PACK.voices, ...CHAT_GENERIC_PACK.voices].map(voice => voice.id);
  expect(new Set(all).size).toBe(all.length);
  expect(chatVoicePackSources({ builtIn: join("app", "tts"), user: join("profile", "tts") })).toEqual([
    { pack: CHAT_HERTA_PACK, roots: [{ path: join("profile", "tts", "herta-best-e72"), needsManifest: true }, { path: join("app", "tts", "herta-best-e72") }] },
    { pack: CHAT_GENERIC_PACK, roots: [{ path: join("app", "tts", CHAT_GENERIC_PACK.id) }] },
  ]);
  const { root, chat } = twoPacks(); chat.dispose();
  expect(made.map(opts => ({ modelRoots: opts.modelRoots, modelFile: opts.modelFile }))).toEqual([
    { modelRoots: [join(root, "user", "herta-best-e72"), join(root, "app", "herta-best-e72")], modelFile: "model.int8-81mb.onnx" },
    { modelRoots: [join(root, "app", CHAT_GENERIC_PACK.id)], modelFile: "model.onnx" },
  ]);
});

it("R180 admits a fetched copy only with its manifest and each pack only with its own model file", async () => {
  const { root, chat } = twoPacks(); chat.dispose();
  const [herta, generic] = made as [TtsSynthesizerOpts, TtsSynthesizerOpts];
  const both = async (opts: TtsSynthesizerOpts, dir: string) => { const sync = opts.bundleComplete!(dir); expect(await opts.bundleCompleteAsync!(dir)).toBe(sync); return sync; };
  // The copy in the user's directory: complete files are not enough without the bundle's manifest.
  const fetched = bundle(join(root, "user", "herta-best-e72"));
  expect(await both(herta, fetched)).toBe(false);
  writeFileSync(join(fetched, "manifest.json"), JSON.stringify({ schema: 1, release: "herta-best-e72", model: "model.int8-81mb.onnx", runtime_voice: "voices.bin",
    files: [{ path: "voices.bin", bytes: 1, sha256: "0".repeat(64) }] }));
  expect(await both(herta, fetched)).toBe(true);
  // The copy a personal build carries has none and is admitted as before.
  expect(await both(herta, bundle(join(root, "app", "herta-best-e72")))).toBe(true);
  // The built-in pack needs its own graph; the Herta graph in its directory does not make it complete.
  const builtIn = bundle(join(root, "app", CHAT_GENERIC_PACK.id));
  expect(await both(generic, builtIn)).toBe(false);
  writeFileSync(join(builtIn, "model.onnx"), "x"); rmSync(join(builtIn, "model.int8-81mb.onnx"));
  expect(await both(generic, builtIn)).toBe(true);
  expect(await both(herta, builtIn)).toBe(false);
});

it("R180 lists the Herta voice even when absent, the built-in voice only when present", () => {
  const herta = { id: "herta-e72", label: "黑塔", language: "zh" }, generic = { id: "generic-zh", label: "通用", language: "zh" };
  for (const [h, g, expected] of [
    [true, true, [herta, generic]], [true, false, [herta]],
    [false, true, [{ ...herta, available: false, installed: false }, generic]], [false, false, [{ ...herta, available: false, installed: false }]],
  ] as const) {
    const { chat } = twoPacks({ bundle: h }, { bundle: g });
    expect(chat.voices()).toEqual(expected);
    expect(chat.engine.availability().available).toBe(h || g);
    chat.dispose(); made.length = 0;
  }
});

it("R180 says why nothing can read: no runtime, no model, or a failed engine", () => {
  for (const [state, message] of [
    [{ runtime: false }, "当前构建尚未包含本地语音运行组件。"], [{ bundle: false }, "本地语音模型尚未准备，文字聊天仍可正常使用。"],
    [{ failed: true }, "语音引擎暂时不可用，请重启应用后再试。"],
  ] as const) {
    const { chat } = twoPacks(state, state);
    expect(chat.engine.availability()).toEqual({ available: false, message });
    chat.dispose();
  }
  // One pack failed, the other reads: reading stays available.
  const { chat } = twoPacks({ failed: true }, {});
  expect(chat.engine.availability()).toEqual({ available: true });
  chat.dispose();
});

it("R180 reads each voice with its own pack and keeps only that pack's model loaded", async () => {
  const { chat, herta, generic } = twoPacks();
  const signal = new AbortController().signal;
  try {
    expect(await chat.engine.synthesize(unitFor("herta-e72", "a"), signal)).not.toBeNull();
    expect(herta.synthesize).toHaveBeenLastCalledWith(expect.objectContaining({ utteranceId: "a", speakerId: 0, speed: 1.2 }));
    expect(generic.synthesize).not.toHaveBeenCalled(); expect(generic.stopWorker).not.toHaveBeenCalled();
    // The other voice: the Herta job is dropped and its worker stopped before the built-in model loads.
    expect(await chat.engine.synthesize(unitFor("generic-zh", "b"), signal)).not.toBeNull();
    expect(generic.synthesize).toHaveBeenLastCalledWith(expect.objectContaining({ utteranceId: "b", speakerId: CHAT_GENERIC_PACK.voices[0]!.speakerId }));
    expect(herta.cancel).toHaveBeenLastCalledWith("a"); expect(herta.stopWorker).toHaveBeenCalledOnce(); expect(herta.state.running).toBe(false);
    // Staying with one voice never stops its worker (R172).
    expect(await chat.engine.synthesize(unitFor("generic-zh", "c"), signal)).not.toBeNull();
    expect(generic.stopWorker).not.toHaveBeenCalled(); expect(herta.stopWorker).toHaveBeenCalledOnce();
    // A stop reaches the pack that is reading, and only once.
    chat.engine.cancel("c"); chat.engine.cancel("c");
    expect(generic.cancel.mock.calls.filter(([id]) => id === "c")).toHaveLength(1); expect(herta.cancel).toHaveBeenCalledOnce();
    expect(await chat.engine.synthesize(unitFor("unknown"), signal)).toBeNull();
  } finally { chat.dispose(); }
  expect(herta.dispose).toHaveBeenCalledOnce(); expect(generic.dispose).toHaveBeenCalledOnce();
});

it("R180 warms the pack of the voice about to read and unloads the other; suspend unloads both", () => {
  const { chat, herta, generic } = twoPacks();
  chat.engine.warm!("herta-e72");
  expect(herta.warm).toHaveBeenCalledOnce(); expect(generic.warm).not.toHaveBeenCalled();
  chat.engine.warm!("generic-zh");
  expect(generic.warm).toHaveBeenCalledOnce(); expect(herta.stopWorker).toHaveBeenCalledOnce();
  chat.engine.suspend!();
  expect(herta.stopWorker).toHaveBeenCalledTimes(2); expect(generic.stopWorker).toHaveBeenCalledOnce();
  chat.dispose();
  // Without a voice: the first pack that can read.
  const second = twoPacks({ bundle: false }, {});
  second.chat.engine.warm!();
  expect(second.herta.warm).not.toHaveBeenCalled(); expect(second.generic.warm).toHaveBeenCalledOnce();
  second.chat.dispose();
});

it("R183 routes the next request away from an installed failed pack without changing the saved choice", async () => {
  const { chat, herta, generic } = twoPacks({ failed: true }, {});
  const saved = { enabled: true, voiceId: "herta-e72", rate: 1.2, volume: 0.8, effect: "none" as const };
  const writeSettings = vi.fn(), events: ChatSpeechEvent[] = [];
  const controller = createChatSpeechController({
    readSource: () => ({ activeId: "chat", revision: 1, messages: [{ id: "reply", role: "assistant", status: "complete", text: "这次由可用的音色朗读。" }] }),
    readSettings: () => ({ revision: 1, value: saved }), writeSettings, voices: chat.voices, engine: chat.engine, emit: event => events.push(event),
  });
  try {
    expect(chat.voices()[0]).toMatchObject({ id: "herta-e72", available: false, installed: true });
    const reply = await controller.request({ type: "speak", chatId: "chat", messageId: "reply", revision: 1, jobId: "healthy" });
    expect(reply).toMatchObject({ ok: true, snapshot: { settings: { voiceId: "herta-e72" }, fallbackVoiceId: "generic-zh" } });
    await new Promise<void>(resolve => setImmediate(resolve));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(herta.synthesize).not.toHaveBeenCalled(); expect(herta.warm).not.toHaveBeenCalled();
    expect(generic.synthesize).toHaveBeenCalledOnce();
    expect(generic.synthesize).toHaveBeenCalledWith(expect.objectContaining({ speakerId: CHAT_GENERIC_PACK.voices[0]!.speakerId }));
    expect(events.filter(event => event.type === "audio")).toHaveLength(1);
    expect(writeSettings).not.toHaveBeenCalled();
    // Losing the fallback before another request does not retry either broken engine.
    generic.state.failed = true;
    expect(await controller.request({ type: "speak", chatId: "chat", messageId: "reply", revision: 1, jobId: "none" })).toMatchObject({ ok: false, code: "unavailable" });
    expect(generic.synthesize).toHaveBeenCalledOnce(); expect(herta.synthesize).not.toHaveBeenCalled();
  } finally { controller.dispose(); chat.dispose(); }
});

it("R183 marks installed voices without a runtime unavailable and never warms or synthesizes them", async () => {
  const { chat, herta, generic } = twoPacks({ runtime: false }, { runtime: false });
  try {
    expect(chat.voices()).toEqual([
      { id: "herta-e72", label: "黑塔", language: "zh", available: false, installed: true },
      { id: "generic-zh", label: "通用", language: "zh", available: false, installed: true },
    ]);
    chat.engine.warm!("herta-e72");
    expect(await chat.engine.synthesize(unitFor("herta-e72"), new AbortController().signal)).toBeNull();
    expect(herta.warm).not.toHaveBeenCalled(); expect(generic.warm).not.toHaveBeenCalled(); expect(herta.synthesize).not.toHaveBeenCalled();
  } finally { chat.dispose(); }
});

it("R183 stops only the managed pack, rejects its late audio, and keeps it paused until its roots are refreshed", async () => {
  const { chat, herta, generic } = twoPacks();
  let finish!: (value: Awaited<ReturnType<typeof herta.synthesize>>) => void;
  herta.synthesize.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    const pending = chat.engine.synthesize(unitFor("herta-e72", "old-files"), new AbortController().signal);
    chat.stopPack(CHAT_HERTA_PACK.id);
    expect(herta.cancel).toHaveBeenLastCalledWith("old-files");
    expect(herta.stopWorker).toHaveBeenCalledOnce(); expect(generic.stopWorker).not.toHaveBeenCalled();
    expect(chat.voices()[0]).toMatchObject({ installed: true, available: false });
    expect(await chat.engine.synthesize(unitFor("herta-e72", "while-changing"), new AbortController().signal)).toBeNull();
    expect(herta.synthesize).toHaveBeenCalledOnce();
    finish({ samples: new Int16Array(24), sampleRate: 24000, durationMs: 1 });
    expect(await pending).toBeNull();
    expect(chat.refreshPack(CHAT_HERTA_PACK.id)).toBe(true);
    expect(herta.refreshBundle).toHaveBeenCalledOnce(); expect(generic.refreshBundle).not.toHaveBeenCalled();
    expect(chat.voices()[0]).not.toHaveProperty("available");
    expect(await chat.engine.synthesize(unitFor("herta-e72", "new-files"), new AbortController().signal)).not.toBeNull();
    expect(herta.synthesize).toHaveBeenCalledTimes(2);
    chat.stopPack("unknown"); expect(chat.refreshPack("unknown")).toBe(false);
    expect(herta.refreshBundle).toHaveBeenCalledOnce();
  } finally { chat.dispose(); }
});

it("R183 refresh re-admits a built-in fallback or reports a missing pack, without restarting the other voice", () => {
  const { chat, herta, generic } = twoPacks({ bundle: false }, { running: true });
  try {
    expect(chat.voices()[0]).toMatchObject({ available: false, installed: false });
    // The synthesizer re-probes its fixed roots in order: a personal build's own copy can
    // remain after the user's copy is removed. Here its probe admits that fallback.
    herta.refreshBundle.mockImplementationOnce(() => { herta.state.bundle = true; return true; });
    expect(chat.refreshPack(CHAT_HERTA_PACK.id)).toBe(true);
    expect(chat.voices()[0]).not.toHaveProperty("available");
    expect(generic.stopWorker).not.toHaveBeenCalled(); expect(generic.state.running).toBe(true);
    herta.state.bundle = false;
    expect(chat.refreshPack(CHAT_HERTA_PACK.id)).toBe(false);
    expect(chat.voices()[0]).toMatchObject({ available: false, installed: false });
    expect(chat.engine.availability().available).toBe(true);
  } finally { chat.dispose(); }
  expect(chat.refreshPack(CHAT_HERTA_PACK.id)).toBe(false);
});

/** R193: a stand-in for the sealed pack runtime (voice-pack-runtime.ts has its own tests). */
function sealedRuntime(root: string, admit = true) {
  const model = { root: join(root, "prepared"), loaded: vi.fn(), release: vi.fn() };
  return { model, runtime: { enabled: true, check: vi.fn((_file: string, _expected: unknown) => admit),
    prepare: vi.fn(async (_file: string, _expected: unknown, _scrub: readonly string[], _signal: AbortSignal) => model), sweep: vi.fn(), dispose: vi.fn() } };
}

it("R193 admits a sealed root only through the runtime's check and decrypts it for each worker start", async () => {
  const root = tmp(), file = join(root, "kokoro-zh-v1_1.hvpack"), plain = bundle(join(root, "plain"), "model.onnx");
  writeFileSync(file, "sealed");
  const { model, runtime } = sealedRuntime(root);
  const chat = createLocalChatSpeechEngine({ packs: [{ pack: CHAT_GENERIC_PACK, roots: [{ path: file, sealed: true }, { path: plain }] }],
    workerPath: "/fake/tts-worker.cjs", startDir: root, isPackaged: true, resourcesPath: root, sealed: runtime });
  try {
    const opts = made.at(-1)!;
    const layout = { pack: "kokoro-zh-v1_1", kind: "kokoro", files: ["model.onnx", "voices.bin", "frontend/tokens.txt", "frontend/lexicon-us-en.txt",
      "frontend/lexicon-zh.txt", "frontend/phone-zh.fst", "frontend/date-zh.fst", "frontend/number-zh.fst"], dirs: ["frontend/espeak-ng-data"] };
    expect(opts.bundleComplete!(file)).toBe(true);
    expect(await opts.bundleCompleteAsync!(file)).toBe(true);
    expect(runtime.check).toHaveBeenCalledWith(file, layout);
    // The plain root next to it keeps the directory checks.
    expect(opts.bundleComplete!(plain)).toBe(true);
    expect(runtime.check).toHaveBeenCalledTimes(2);
    const signal = new AbortController().signal;
    await expect(opts.prepareModel!(file, signal)).resolves.toBe(model);
    expect(runtime.prepare).toHaveBeenCalledWith(file, layout, ["model.onnx", "voices.bin"], signal);
    const inPlace = await opts.prepareModel!(plain, signal);
    expect(inPlace.root).toBe(plain);
    inPlace.loaded(); inPlace.release();
    expect(runtime.prepare).toHaveBeenCalledOnce();
    runtime.check.mockReturnValue(false);
    expect(opts.bundleComplete!(file)).toBe(false);
  } finally { chat.dispose(); }
});

it("R193 never loads a sealed root without a runtime, and adds no preparation step to plain packs", async () => {
  const root = tmp(), file = join(root, "kokoro-zh-v1_1.hvpack");
  writeFileSync(file, "sealed");
  const chat = createLocalChatSpeechEngine({ packs: [{ pack: CHAT_GENERIC_PACK, roots: [{ path: file, sealed: true }] }],
    workerPath: "/fake/tts-worker.cjs", startDir: root, isPackaged: true, resourcesPath: root });
  try {
    const opts = made.at(-1)!;
    expect(opts.bundleComplete!(file)).toBe(false);
    expect(await opts.bundleCompleteAsync!(file)).toBe(false);
    await expect(opts.prepareModel!(file, new AbortController().signal)).rejects.toThrow("reads no sealed voice pack");
  } finally { chat.dispose(); }
  const { runtime } = sealedRuntime(root);
  engine(join(root, "bundle")).dispose();
  expect(made.at(-1)!.prepareModel).toBeUndefined();
  createLocalChatSpeechEngine({ packs: [{ pack: CHAT_HERTA_PACK, roots: [{ path: join(root, "bundle") }] }], workerPath: "/fake/tts-worker.cjs",
    startDir: root, isPackaged: true, resourcesPath: root, sealed: runtime }).dispose();
  expect(made.at(-1)!.prepareModel).toBeUndefined();
  expect(runtime.check).not.toHaveBeenCalled();
});
