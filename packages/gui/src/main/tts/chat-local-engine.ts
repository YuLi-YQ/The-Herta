import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { ChatSpeechVoice } from "../../shared/chat-speech.js";
import type { ChatSpeechControllerOptions } from "../chat-speech-controller.js";
import type { SealedPackExpectation } from "./sealed-voice-pack.js";
import { createTtsSynthesizer, type PreparedModel, resolveSherpaEntry } from "./synthesizer.js";
import { TTS_BUNDLE_ID, TTS_MODEL_FILE, ttsBundleComplete, ttsBundleCompleteAsync } from "./tts-path.js";
import type { VoicePackRuntime } from "./voice-pack-runtime.js";

/**
 * R180: one model directory and the voices it holds. Every pack is a Kokoro model in the bundle
 * layout the worker loads (`<model file>`, `voices.bin`, `frontend/`); the packs differ only in
 * the graph's file name and in their speakers.
 */
export interface ChatVoicePack {
  /** The directory name under a `tts` root. */
  readonly id: string;
  readonly modelFile: string;
  /** While its model is absent the voice stays listed, marked unavailable (the user can fetch it).
   *  A pack without this is offered only when its model is present. */
  readonly listedWhenMissing: boolean;
  readonly voices: readonly { readonly id: string; readonly label: string; readonly language: string; readonly speakerId: number }[];
}
/**
 * The upstream `herta-best-e72` bundle (PersonaCLI/Herta Release
 * voice-herta-best-e72, pinned in tts-release.ts): one speaker, sid 0, 24 kHz.
 * Chosen by the user after the R154 auditions (2026-11-04); personal builds
 * carry it, the default build does not.
 */
export const CHAT_LOCAL_VOICES = Object.freeze([
  Object.freeze({ id: "herta-e72", label: "黑塔", language: "zh", speakerId: 0 }),
]);
export const CHAT_MODEL_ID = TTS_BUNDLE_ID;
export const CHAT_HERTA_PACK: ChatVoicePack = Object.freeze({ id: CHAT_MODEL_ID, modelFile: TTS_MODEL_FILE, listedWhenMissing: true, voices: CHAT_LOCAL_VOICES });
/**
 * The freely distributable voice a public build carries (Kokoro v1.1 zh, Apache-2.0). No build
 * stages this pack yet. PROVISIONAL: the user rejected these Kokoro auditions; sid 40 remains
 * only a layout placeholder, not a selected default. The model file is the unquantized graph;
 * new model selection and performance work are separate. The voice id stays whatever the speaker becomes, so a
 * saved choice keeps meaning "the built-in voice".
 */
export const CHAT_GENERIC_PACK: ChatVoicePack = Object.freeze({ id: "kokoro-zh-v1_1", modelFile: "model.onnx", listedWhenMissing: false,
  voices: Object.freeze([Object.freeze({ id: "generic-zh", label: "通用", language: "zh", speakerId: 40 })]) });
/** A directory a pack may be loaded from. `needsManifest`: a copy the user fetched must carry the
 *  bundle's own `manifest.json`, so its file sizes are checked at every probe. `sealed` (R193): the
 *  path names a sealed pack file instead (sealed-voice-pack.ts), decrypted for each worker start. */
export interface ChatVoicePackSource {
  readonly pack: ChatVoicePack;
  readonly roots: readonly { readonly path: string; readonly needsManifest?: boolean; readonly sealed?: boolean }[];
}
/**
 * Where each pack is looked for, first match wins. The Herta voice: the copy the user fetched
 * (`<userData>/tts`), then the one a personal build carries. The built-in voice: only the
 * application's own directory. `builtIn` is `<resources>/tts` when installed.
 */
export function chatVoicePackSources(dirs: { readonly builtIn: string; readonly user: string }): ChatVoicePackSource[] {
  return [
    { pack: CHAT_HERTA_PACK, roots: [{ path: join(dirs.user, CHAT_HERTA_PACK.id), needsManifest: true }, { path: join(dirs.builtIn, CHAT_HERTA_PACK.id) }] },
    { pack: CHAT_GENERIC_PACK, roots: [{ path: join(dirs.builtIn, CHAT_GENERIC_PACK.id) }] },
  ];
}
/**
 * App-owned pronunciation fixes beside the bundle (the bundle stays byte-identical). The file
 * cannot hold comments, so its lines are described here: 上调 as shàng tiáo (the bundle has diào;
 * R154/R155); 消息 with 息 in the first tone (R156: with the bundle's light 息 the model voices
 * 消 low and falling; the user chose this reading by ear). R157: the frontend applies third-tone
 * sandhi only inside a lexicon word, so 把你, 已准备, 给你, 我想 and 我也 are rows with the first
 * syllable in the second tone (chosen by ear). sherpa takes the longest row from the left, so each
 * two-character row XY would cut a following word that starts with Y; the other 25 rows are X plus
 * such a word whose own reading would change (我想起, 我也许, 给你好 …): X turns second tone only
 * before a third-tone syllable, otherwise the row is the bundle's reading unchanged.
 * R180: every pack shares the same frontend, so the file is loaded for each of them; the readings
 * were chosen by ear with the Herta voice only.
 */
export const CHAT_LEXICON_OVERRIDES = "herta-lexicon-overrides.txt";
const beside = ["voices.bin", "frontend/tokens.txt", "frontend/lexicon-us-en.txt", "frontend/lexicon-zh.txt", "frontend/phone-zh.fst", "frontend/date-zh.fst", "frontend/number-zh.fst"];
/**
 * R193: a sealed copy of a pack must hold the same layout `contained` admits. Once the worker is
 * ready, the weights are deleted: sherpa has read the model and voices.bin whole by then (in the
 * R193 Electron probe, readings went on after the deletion). The text frontend is the base model's
 * public data and stays until the worker exits; whether espeak-ng opens its data again after init
 * was not tested, so nothing there is deleted early.
 */
export function sealedPackLayout(pack: ChatVoicePack): { readonly expect: SealedPackExpectation; readonly scrub: readonly string[] } {
  return { expect: { pack: pack.id, kind: "kokoro", files: [pack.modelFile, ...beside], dirs: ["frontend/espeak-ng-data"] }, scrub: [pack.modelFile, "voices.bin"] };
}
/** Only the application's fixed local model roots are admitted; no renderer path, link or junction. */
function contained(root: string, modelFile: string, needsManifest: boolean): boolean {
  try {
    if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) return false;
    const physical = realpathSync(root), required = [modelFile, ...beside, ...(needsManifest ? ["manifest.json"] : [])];
    for (const name of [...required, "frontend", "frontend/espeak-ng-data"]) {
      const path = join(root, name), stat = lstatSync(path), rel = relative(physical, realpathSync(path));
      if (stat.isSymbolicLink() || isAbsolute(rel) || rel.startsWith("..")) return false;
      if (required.includes(name) ? !stat.isFile() || stat.size === 0 : !stat.isDirectory()) return false;
    }
    return true;
  } catch { return false; }
}
/** Main-only inspection for the same fixed bundle layout the engine admits. Used by model
 *  management to distinguish an application's copy from the removable user copy. */
export async function chatVoicePackInstalled(root: string, pack: ChatVoicePack = CHAT_HERTA_PACK, needsManifest = false): Promise<boolean> {
  return contained(root, pack.modelFile, needsManifest) && await ttsBundleCompleteAsync(root, pack.modelFile);
}
/** A plain, non-empty, non-link file, or nothing: a missing fix leaves the bundle's own reading. */
function overrideFile(path: string | undefined): string[] {
  if (!path || !isAbsolute(path)) return [];
  try { const stat = lstatSync(path); return stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= 64 * 1024 ? [path] : []; }
  catch { return []; }
}
/** `sealed` (R193): checks and decrypts sealed pack roots; without it a sealed root is never used. */
export function createLocalChatSpeechEngine(options: { packs: readonly ChatVoicePackSource[]; workerPath: string; startDir: string; isPackaged: boolean; resourcesPath: string; lexiconOverrides?: string; sealed?: VoicePackRuntime }) {
  const sherpaPath = resolveSherpaEntry(options), lexiconOverrides = overrideFile(options.lexiconOverrides), runtime = options.sealed;
  let disposed = false;
  // R180: a synthesizer per pack, each with its own worker process; a worker holds one model.
  // Only the pack in use stays loaded: reading with one stops the other's worker (the built-in
  // model alone is some hundred megabytes), so a change of voice pays one model load.
  const units = options.packs.map(({ pack, roots }) => {
    const manifest = new Set(roots.filter(root => root.needsManifest).map(root => root.path));
    const sealed = new Set(roots.filter(root => root.sealed).map(root => root.path)), layout = sealedPackLayout(pack);
    const admitted = (root: string) => contained(root, pack.modelFile, manifest.has(root));
    const sealedOk = (root: string) => runtime?.check(root, layout.expect) === true;
    // A plain root loads in place; a sealed one is decrypted into a fresh directory per worker start.
    const prepareModel = async (root: string, signal: AbortSignal): Promise<PreparedModel> => {
      if (!sealed.has(root)) return { root, loaded: () => {}, release: () => {} };
      if (!runtime) throw new Error("this build reads no sealed voice pack");
      return runtime.prepare(root, layout.expect, layout.scrub, signal);
    };
    return { pack, paused: false, synthesizer: createTtsSynthesizer({ modelRoots: roots.map(root => root.path), modelFile: pack.modelFile, effect: "none", workerPath: options.workerPath,
      sherpaPath, enabled: () => true, probeInBackground: true, lexiconOverrides,
      bundleComplete: root => sealed.has(root) ? sealedOk(root) : admitted(root) && ttsBundleComplete(root, pack.modelFile),
      bundleCompleteAsync: async root => sealed.has(root) ? sealedOk(root) : chatVoicePackInstalled(root, pack, manifest.has(root)),
      ...(sealed.size > 0 ? { prepareModel } : {}) }) };
  });
  type Unit = (typeof units)[number];
  const available = (unit: Unit) => !disposed && !unit.paused && unit.synthesizer.available();
  const find = (voiceId: string) => {
    for (const unit of units) { const voice = unit.pack.voices.find(item => item.id === voiceId); if (voice) return { unit, voice }; }
    return null;
  };
  const only = (unit: Unit) => { for (const other of units) if (other !== unit && other.synthesizer.status().running) other.synthesizer.stopWorker(); };
  // R172: the worker stays loaded between readings. Before, every new job stopped it and the next
  // unit paid the model load again (about two seconds, measured on each reply). A stopped job's
  // unit in flight is now dropped by the synthesizer's own cancel (its audio is discarded and the
  // worker skips whatever is still queued); units are short, so the next job waits well under the
  // reload time. A unit that fails or times out for any other reason still gets a fresh worker.
  let current: { jobId: string; unit: Unit } | null = null;
  const drop = (jobId: string) => { if (current?.jobId === jobId) { const { unit } = current; current = null; unit.synthesizer.cancel(jobId); } };
  const stopUnit = (unit: Unit) => {
    unit.paused = true;
    if (current?.unit === unit) drop(current.jobId);
    unit.synthesizer.stopWorker();
  };
  const engine: ChatSpeechControllerOptions["engine"] = {
    availability: () => {
      if (units.some(available)) return { available: true };
      const states = units.map(unit => unit.synthesizer.status());
      return { available: false, ...(states.some(state => !state.runtime) ? { message: "当前构建尚未包含本地语音运行组件。" }
        : !states.some(state => state.bundle) ? { message: "本地语音模型尚未准备，文字聊天仍可正常使用。" }
        : states.some(state => state.failed) ? { message: "语音引擎暂时不可用，请重启应用后再试。" } : {}) };
    },
    async synthesize(input, signal) {
      if (disposed || signal.aborted) return null;
      const found = find(input.voiceId); if (!found) return null;
      const { unit, voice } = found;
      // Selection belongs to the controller. If that pack changed since selection, drop this
      // unit rather than replaying the same text with an unsolicited different voice.
      if (!available(unit)) return null;
      if (current !== null && current.jobId !== input.utteranceId) current.unit.synthesizer.cancel(current.jobId);
      current = { jobId: input.utteranceId, unit };
      only(unit);
      const abort = () => drop(input.utteranceId);
      signal.addEventListener("abort", abort, { once: true });
      try {
        const audio = await unit.synthesizer.synthesize({ utteranceId: input.utteranceId, seq: input.seq, text: input.text, lang: input.lang,
          speakerId: voice.speakerId, speed: input.rate, effect: input.effect });
        if (signal.aborted || current?.jobId !== input.utteranceId) return null;
        // Not stopped by us, yet no audio: the worker may be stuck, so the next unit starts a new one.
        if (audio === null) unit.synthesizer.stopWorker();
        return audio;
      }
      finally { signal.removeEventListener("abort", abort); }
    },
    cancel: drop,
    /** Loads the pack of the voice about to read; without one, the first pack that can speak. */
    warm(voiceId) {
      const selected = voiceId === undefined ? undefined : find(voiceId)?.unit;
      const unit = selected && available(selected) ? selected : units.find(available);
      if (!unit) return;
      only(unit); unit.synthesizer.warm();
    },
    suspend() { current = null; for (const unit of units) unit.synthesizer.stopWorker(); },
  };
  /** Every voice whose model is present, and the fetchable ones that are not (marked unavailable). */
  const voices = (): ChatSpeechVoice[] => units.flatMap(unit => {
    const { pack, synthesizer } = unit, present = synthesizer.status().bundle;
    return present || pack.listedWhenMissing
      ? pack.voices.map(voice => ({ id: voice.id, label: voice.label, language: voice.language, ...(!present || !available(unit) ? { available: false, installed: present } : {}) })) : [];
  });
  return {
    engine, voices,
    /** Keep this pack from warming or accepting requests while its owned files are changing. */
    stopPack(packId: string): void { if (disposed) return; const unit = units.find(item => item.pack.id === packId); if (unit) stopUnit(unit); },
    /** Re-probe the fixed roots after install/remove; a personal build's copy remains a fallback. */
    refreshPack(packId: string): boolean {
      if (disposed) return false;
      const unit = units.find(item => item.pack.id === packId); if (!unit) return false;
      stopUnit(unit);
      try { return unit.synthesizer.refreshBundle(); }
      finally { unit.paused = false; }
    },
    dispose: () => { if (disposed) return; disposed = true; current = null; for (const unit of units) unit.synthesizer.dispose(); },
  };
}
