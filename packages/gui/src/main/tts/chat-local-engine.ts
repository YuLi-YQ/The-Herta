import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { ChatSpeechControllerOptions } from "../chat-speech-controller.js";
import { createTtsSynthesizer, resolveSherpaEntry } from "./synthesizer.js";

/** Candidate generic voices; never the upstream character recording/clone. */
export const CHAT_LOCAL_VOICES = Object.freeze([
  { id: "zf_001", label: "中文女声 1", language: "zh", speakerId: 3 },
  { id: "zf_002", label: "中文女声 2", language: "zh", speakerId: 4 },
  { id: "zf_003", label: "中文女声 3", language: "zh", speakerId: 5 },
  { id: "zf_004", label: "中文女声 4", language: "zh", speakerId: 6 },
]);
export const CHAT_MODEL_ID = "kokoro-int8-multi-lang-v1_1";
const MODEL = "model.int8.onnx";
const required = [MODEL, "voices.bin", "frontend/tokens.txt", "frontend/lexicon-us-en.txt", "frontend/lexicon-zh.txt", "frontend/phone-zh.fst", "frontend/date-zh.fst", "frontend/number-zh.fst"];
/** Only the application's fixed local model root is admitted; no renderer path. */
function complete(root: string): boolean {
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
export function createLocalChatSpeechEngine(options: { modelRoot: string; workerPath: string; startDir: string; isPackaged: boolean; resourcesPath: string }) {
  const synthesizer = createTtsSynthesizer({ modelRoots: [options.modelRoot], modelFile: MODEL, effect: "none", workerPath: options.workerPath,
    sherpaPath: resolveSherpaEntry(options), enabled: () => true, bundleComplete: complete, probeInBackground: true });
  let current: string | null = null;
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
      if (current !== null && current !== input.utteranceId) synthesizer.stopWorker();
      current = input.utteranceId;
      const abort = () => { if (current === input.utteranceId) { current = null; synthesizer.stopWorker(); } };
      signal.addEventListener("abort", abort, { once: true });
      try { return await synthesizer.synthesize({ ...input, speakerId: voice.speakerId, speed: input.rate }); }
      finally { signal.removeEventListener("abort", abort); }
    },
    cancel(jobId) { if (current === jobId) { current = null; synthesizer.cancel(jobId); synthesizer.stopWorker(); } },
  };
  return { engine, dispose: () => { current = null; synthesizer.dispose(); } };
}
