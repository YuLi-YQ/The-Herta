/**
 * R194: one reading unit sent to a speech service the user set up, over the OpenAI-compatible
 * `POST {baseURL}/audio/speech` with `response_format: "wav"`.
 *
 * The request carries the unit's text and the saved model, voice and speed, nothing else. It never
 * follows a redirect (the text and the key would go to an address the user did not enter), sends
 * no cookies, gives up after `timeoutMs`, and reads at most `maxBytes` of answer. The WAV may be
 * 8–32-bit PCM or 32/64-bit float, any channel count up to 8 (mixed to mono), 8–192 kHz; above
 * 24 kHz it is resampled to 24 kHz, the local voice's rate, so a long unit stays within the
 * controller's per-unit PCM limit. Nothing else is decoded: MP3 or Opus is a format failure.
 */
export type SpeechServiceFailure =
  | "network"
  | "timeout"
  | "redirect"
  | "auth"
  | "not-found"
  | "rejected"
  | "rate"
  | "server"
  | "format"
  | "size";
export class SpeechServiceError extends Error {
  constructor(
    readonly failure: SpeechServiceFailure,
    readonly status?: number,
  ) {
    super(
      `speech service ${failure}${status === undefined ? "" : ` ${status}`}`,
    );
    this.name = "SpeechServiceError";
  }
}
export const SPEECH_SERVICE_LIMITS = Object.freeze({
  timeoutMs: 30_000,
  responseBytes: 16 * 1024 * 1024,
  outputRate: 24_000,
});
export interface SpeechServiceRequest {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly baseURL: string;
  readonly model: string;
  readonly voice: string;
  /** null: no Authorization header (a service on this computer, say). */
  readonly key: string | null;
  readonly text: string;
  readonly speed: number;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}
/** Mono samples in [-1, 1]. */
export interface ServiceAudio {
  readonly samples: Float32Array;
  readonly sampleRate: number;
}

const statusFailure = (status: number): SpeechServiceFailure =>
  status === 401 || status === 403
    ? "auth"
    : status === 404
      ? "not-found"
      : status === 402 || status === 429
        ? "rate"
        : status >= 500
          ? "server"
          : "rejected";

/** The unit's audio, or null once `signal` aborts (a stop is not a failure). */
export async function requestServiceSpeech(
  request: SpeechServiceRequest,
): Promise<ServiceAudio | null> {
  const { signal } = request,
    max = request.maxBytes ?? SPEECH_SERVICE_LIMITS.responseBytes;
  if (signal.aborted) return null;
  const timeout = new AbortController();
  const timer = setTimeout(
    () => timeout.abort(),
    request.timeoutMs ?? SPEECH_SERVICE_LIMITS.timeoutMs,
  );
  timer.unref?.();
  const both = AbortSignal.any([signal, timeout.signal]);
  // Whatever went wrong mid-request, a stop wins, then the time limit.
  const settle = (error: unknown): null => {
    if (signal.aborted) return null;
    if (timeout.signal.aborted) throw new SpeechServiceError("timeout");
    throw error instanceof SpeechServiceError
      ? error
      : new SpeechServiceError("network");
  };
  try {
    let response: Response;
    try {
      response = await request.fetch(`${request.baseURL}/audio/speech`, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        signal: both,
        headers: {
          "content-type": "application/json",
          accept: "audio/wav",
          ...(request.key ? { authorization: `Bearer ${request.key}` } : {}),
        },
        body: JSON.stringify({
          model: request.model,
          input: request.text,
          voice: request.voice,
          response_format: "wav",
          speed: request.speed,
        }),
      });
    } catch (error) {
      return settle(error);
    }
    const discard = () => {
      void response.body?.cancel().catch(() => undefined);
    };
    if (
      response.redirected ||
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      discard();
      throw new SpeechServiceError("redirect", response.status || undefined);
    }
    if (!response.ok) {
      discard();
      throw new SpeechServiceError(
        statusFailure(response.status),
        response.status,
      );
    }
    const declared = Number(
      response.headers.get("content-length") ?? Number.NaN,
    );
    if (Number.isFinite(declared) && declared > max) {
      discard();
      throw new SpeechServiceError("size");
    }
    let bytes: Uint8Array;
    try {
      bytes = await readCapped(response, max);
    } catch (error) {
      return settle(error);
    }
    if (signal.aborted) return null;
    const wav = decodeWav(bytes);
    if (wav.sampleRate <= SPEECH_SERVICE_LIMITS.outputRate) return wav;
    return {
      samples: resample(
        wav.samples,
        wav.sampleRate,
        SPEECH_SERVICE_LIMITS.outputRate,
      ),
      sampleRate: SPEECH_SERVICE_LIMITS.outputRate,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(
  response: Response,
  max: number,
): Promise<Uint8Array> {
  if (!response.body) throw new SpeechServiceError("format");
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      void reader.cancel().catch(() => undefined);
      throw new SpeechServiceError("size");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

interface WavFormat {
  readonly code: number;
  readonly channels: number;
  readonly sampleRate: number;
  readonly blockAlign: number;
  readonly bits: number;
}
/** RIFF/WAVE to mono floats. A data chunk whose size is 0, 0xFFFFFFFF or past the end (a streamed
 *  answer) runs to the end of what arrived; a partial last frame is dropped. */
export function decodeWav(bytes: Uint8Array): ServiceAudio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) =>
    String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE")
    throw new SpeechServiceError("format");
  let format: WavFormat | null = null;
  for (let at = 12; at + 8 <= bytes.byteLength; ) {
    const id = tag(at),
      size = view.getUint32(at + 4, true),
      body = at + 8;
    if (id === "data") {
      if (!format) throw new SpeechServiceError("format");
      const end =
        size === 0 || size === 0xffffffff || body + size > bytes.byteLength
          ? bytes.byteLength
          : body + size;
      return {
        samples: samplesOf(view, body, end, format),
        sampleRate: format.sampleRate,
      };
    }
    if (body + size > bytes.byteLength) break;
    if (id === "fmt ") {
      if (size < 16) throw new SpeechServiceError("format");
      let code = view.getUint16(body, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
      if (code === 0xfffe) {
        if (size < 40) throw new SpeechServiceError("format");
        code = view.getUint16(body + 24, true);
      }
      format = {
        code,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        blockAlign: view.getUint16(body + 12, true),
        bits: view.getUint16(body + 14, true),
      };
    }
    at = body + size + (size & 1);
  }
  throw new SpeechServiceError("format");
}

function samplesOf(
  view: DataView,
  start: number,
  end: number,
  format: WavFormat,
): Float32Array {
  const { code, channels, bits, blockAlign, sampleRate } = format,
    width = bits / 8;
  const supported =
    (code === 1 && [8, 16, 24, 32].includes(bits)) ||
    (code === 3 && (bits === 32 || bits === 64));
  if (
    !supported ||
    channels < 1 ||
    channels > 8 ||
    blockAlign !== channels * width ||
    sampleRate < 8000 ||
    sampleRate > 192_000
  )
    throw new SpeechServiceError("format");
  const frames = Math.floor((end - start) / blockAlign);
  if (frames < 1) throw new SpeechServiceError("format");
  const read = (at: number): number =>
    code === 3
      ? bits === 32
        ? view.getFloat32(at, true)
        : view.getFloat64(at, true)
      : bits === 8
        ? (view.getUint8(at) - 128) / 128
        : bits === 16
          ? view.getInt16(at, true) / 32768
          : bits === 24
            ? (view.getUint8(at) |
                (view.getUint8(at + 1) << 8) |
                (view.getInt8(at + 2) << 16)) /
              8388608
            : view.getInt32(at, true) / 2147483648;
  const out = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel++)
      sum += read(start + frame * blockAlign + channel * width);
    const value = sum / channels;
    if (!Number.isFinite(value)) throw new SpeechServiceError("format");
    out[frame] = Math.max(-1, Math.min(1, value));
  }
  return out;
}

/** Windowed-sinc downsampling (Hann window, eight output periods each side, cutoff at 0.45 of the
 *  output rate), normalized to unit gain at DC. Only used to go down. */
export function resample(
  input: Float32Array,
  from: number,
  to: number,
): Float32Array {
  if (!(to > 0) || !(from > to))
    throw new RangeError("resample only goes down");
  const ratio = from / to,
    length = Math.floor(input.length / ratio),
    half = Math.ceil(8 * ratio),
    cutoff = 0.45 / ratio;
  const out = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    const center = index * ratio,
      first = Math.max(0, Math.ceil(center - half)),
      last = Math.min(input.length - 1, Math.floor(center + half));
    let sum = 0,
      weight = 0;
    for (let source = first; source <= last; source++) {
      const x = source - center;
      const sinc =
        x === 0
          ? 2 * cutoff
          : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const tap = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / half));
      sum += (input[source] ?? 0) * tap;
      weight += tap;
    }
    out[index] = weight ? Math.max(-1, Math.min(1, sum / weight)) : 0;
  }
  return out;
}

/** The worker's own conversion (tts-worker.cjs `toInt16`). */
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index++) {
    const value = Math.max(-1, Math.min(1, samples[index] ?? 0));
    out[index] = value < 0 ? value * 0x8000 : value * 0x7fff;
  }
  return out;
}
