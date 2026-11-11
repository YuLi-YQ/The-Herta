import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { ChatSpeechControllerOptions } from "../chat-speech-controller.js";
import { createTtsSynthesizer, resolveSherpaEntry } from "./synthesizer.js";
import { TTS_BUNDLE_ID, TTS_MODEL_FILE, ttsBundleComplete, ttsBundleCompleteAsync } from "./tts-path.js";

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
 */
export const CHAT_LEXICON_OVERRIDES = "herta-lexicon-overrides.txt";
const required = [TTS_MODEL_FILE, "voices.bin", "frontend/tokens.txt", "frontend/lexicon-us-en.txt", "frontend/lexicon-zh.txt", "frontend/phone-zh.fst", "frontend/date-zh.fst", "frontend/number-zh.fst"];
/** Only the application's fixed local model root is admitted; no renderer path, link or junction. */
function contained(root: string): boolean {
  try {
    if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) return false;
    const physical = realpathSync(root);
    for (const name of [...required, "frontend", "frontend/espeak-ng-data"]) {
      const path = join(root, name), stat = lstatSync(path), rel = relative(physical, realpathSync(path));
      if (stat.isSymbolicLink() || isAbsolute(rel) || rel.startsWith("..")) return false;
      if (required.includes(name) ? !stat.isFile() || stat.size === 0 : !stat.isDirectory()) return false;
    }
    return true;
  } catch { return false; }
}
/** A plain, non-empty, non-link file, or nothing: a missing fix leaves the bundle's own reading. */
function overrideFile(path: string | undefined): string[] {
  if (!path || !isAbsolute(path)) return [];
  try { const stat = lstatSync(path); return stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= 64 * 1024 ? [path] : []; }
  catch { return []; }
}
export function createLocalChatSpeechEngine(options: { modelRoot: string; workerPath: string; startDir: string; isPackaged: boolean; resourcesPath: string; lexiconOverrides?: string }) {
  const synthesizer = createTtsSynthesizer({ modelRoots: [options.modelRoot], modelFile: TTS_MODEL_FILE, effect: "none", workerPath: options.workerPath,
    sherpaPath: resolveSherpaEntry(options), enabled: () => true, probeInBackground: true,
    lexiconOverrides: overrideFile(options.lexiconOverrides),
    bundleComplete: root => contained(root) && ttsBundleComplete(root),
    bundleCompleteAsync: async root => contained(root) && await ttsBundleCompleteAsync(root) });
  // R172: the worker stays loaded between readings. Before, every new job stopped it and the next
  // unit paid the model load again (about two seconds, measured on each reply). A stopped job's
  // unit in flight is now dropped by the synthesizer's own cancel (its audio is discarded and the
  // worker skips whatever is still queued); units are short, so the next job waits well under the
  // reload time. A unit that fails or times out for any other reason still gets a fresh worker.
  let current: string | null = null;
  const drop = (jobId: string) => { if (current === jobId) { current = null; synthesizer.cancel(jobId); } };
  const engine: ChatSpeechControllerOptions["engine"] = {
    availability: () => {
      const state = synthesizer.status();
      return { available: synthesizer.available(), ...(!state.runtime ? { message: "当前构建尚未包含本地语音运行组件。" }
        : !state.bundle ? { message: "本地语音模型尚未准备，文字聊天仍可正常使用。" }
        : state.failed ? { message: "语音引擎暂时不可用，请重启应用后再试。" } : {}) };
    },
    async synthesize(input, signal) {
      if (signal.aborted) return null;
      const voice = CHAT_LOCAL_VOICES.find(v => v.id === input.voiceId); if (!voice) return null;
      if (current !== null && current !== input.utteranceId) synthesizer.cancel(current);
      current = input.utteranceId;
      const abort = () => drop(input.utteranceId);
      signal.addEventListener("abort", abort, { once: true });
      try {
        const audio = await synthesizer.synthesize({ utteranceId: input.utteranceId, seq: input.seq, text: input.text, lang: input.lang,
          speakerId: voice.speakerId, speed: input.rate, effect: input.effect });
        if (signal.aborted || current !== input.utteranceId) return null;
        // Not stopped by us, yet no audio: the worker may be stuck, so the next unit starts a new one.
        if (audio === null && !signal.aborted && current === input.utteranceId) synthesizer.stopWorker();
        return audio;
      }
      finally { signal.removeEventListener("abort", abort); }
    },
    cancel: drop,
    warm() { synthesizer.warm(); },
    suspend() { current = null; synthesizer.stopWorker(); },
  };
  return { engine, dispose: () => { current = null; synthesizer.dispose(); } };
}
