import { CHAT_SPEECH_LIMITS } from "../../shared/chat-speech.js";

/** Manual playback has its own context and never joins legacy clip/voice queues. */
export interface ChatSpeechPlayer {
  prepare(jobId: string): Promise<boolean>;
  enqueue(jobId: string, samples: Int16Array, sampleRate: number, volume: number): boolean;
  finish(jobId: string): void;
  stop(jobId?: string): void;
  dispose(): void;
}
export function createChatSpeechPlayer(
  notify: (jobId: string, state: "playing" | "completed" | "failed") => void,
  makeContext: () => AudioContext = () => new AudioContext(),
): ChatSpeechPlayer {
  let context: AudioContext | null = null, gain: GainNode | null = null;
  let current: string | null = null, epoch = 0, nextAt = 0, ended = false, received = false, heldBytes = 0;
  const live = new Map<AudioBufferSourceNode, number>();
  const stop = (jobId?: string) => {
    if (jobId !== undefined && current !== jobId) return;
    current = null; epoch++; ended = false; received = false; nextAt = 0; heldBytes = 0;
    for (const source of live.keys()) {
      source.onended = null;
      try { source.stop(); } catch { /* Already ended. */ }
      try { source.disconnect(); } catch { /* Already detached. */ }
    }
    live.clear();
  };
  const fail = (jobId: string) => {
    if (current !== jobId) return;
    stop(jobId); notify(jobId, "failed");
  };
  const completed = (jobId: string) => {
    if (current === jobId && ended && received && live.size === 0) {
      current = null; notify(jobId, "completed");
    }
  };
  return {
    async prepare(jobId) {
      stop(); current = jobId; const started = epoch;
      try {
        if (!context) {
          context = makeContext(); gain = context.createGain(); gain.connect(context.destination);
        }
        if (context.state === "suspended") await context.resume();
        if (current !== jobId || epoch !== started) return false;
        if (context.state !== "running") { fail(jobId); return false; }
        return true;
      } catch { fail(jobId); return false; }
    },
    enqueue(jobId, samples, sampleRate, volume) {
      if (current !== jobId || ended) return false;
      if (!(samples instanceof Int16Array) || !samples.length || samples.byteLength > CHAT_SPEECH_LIMITS.pcmUnitBytes
        || heldBytes + samples.byteLength > CHAT_SPEECH_LIMITS.pcmTotalBytes || !Number.isInteger(sampleRate)
        || sampleRate < 8000 || sampleRate > 48000 || !Number.isFinite(volume) || volume < 0 || volume > 1) {
        fail(jobId); return false;
      }
      let source: AudioBufferSourceNode | undefined;
      try {
        if (!context || !gain || context.state !== "running") { fail(jobId); return false; }
        gain.gain.value = volume;
        const buffer = context.createBuffer(1, samples.length, sampleRate), channel = buffer.getChannelData(0);
        for (let index = 0; index < samples.length; index++) channel[index] = samples[index]! / 32768;
        source = context.createBufferSource(); source.buffer = buffer; source.connect(gain);
        const own = source, at = Math.max(context.currentTime, nextAt);
        live.set(own, samples.byteLength); heldBytes += samples.byteLength;
        own.onended = () => {
          const bytes = live.get(own); if (bytes === undefined) return;
          live.delete(own); heldBytes -= bytes;
          try { own.disconnect(); } catch { /* Best-effort release. */ }
          completed(jobId);
        };
        own.start(at); nextAt = at + buffer.duration; received = true;
        notify(jobId, "playing"); return true;
      } catch {
        if (source && !live.has(source)) { try { source.disconnect(); } catch { /* Release failed setup. */ } }
        fail(jobId); return false;
      }
    },
    finish(jobId) { if (current === jobId) { ended = true; if (!received) fail(jobId); else completed(jobId); } },
    stop,
    dispose() {
      stop(); const old = context; context = null; gain = null;
      if (old) void old.close().catch(() => {});
    },
  };
}
