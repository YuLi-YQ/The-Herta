import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeWav,
  requestServiceSpeech,
  resample,
  SpeechServiceError,
  type SpeechServiceRequest,
  toInt16,
} from "./speech-service.js";

/** A WAV file from interleaved samples in [-1, 1]. */
function wav(
  samples: readonly number[],
  options: {
    rate?: number;
    channels?: number;
    bits?: number;
    code?: number;
    extensible?: boolean;
    dataSize?: number;
    before?: readonly [string, Uint8Array][];
  } = {},
): Uint8Array<ArrayBuffer> {
  const {
      rate = 24_000,
      channels = 1,
      bits = 16,
      code = 1,
      extensible = false,
    } = options,
    width = bits / 8;
  const data = new DataView(new ArrayBuffer(samples.length * width));
  samples.forEach((value, index) => {
    const at = index * width;
    if (code === 3) {
      if (bits === 32) data.setFloat32(at, value, true);
      else data.setFloat64(at, value, true);
    } else if (bits === 8) data.setUint8(at, Math.round(value * 127) + 128);
    else if (bits === 16) data.setInt16(at, Math.round(value * 32767), true);
    else if (bits === 24) {
      const v = Math.round(value * 8388607);
      data.setUint8(at, v & 0xff);
      data.setUint8(at + 1, (v >> 8) & 0xff);
      data.setInt8(at + 2, v >> 16);
    } else data.setInt32(at, Math.round(value * 2147483647), true);
  });
  const fmt = new DataView(new ArrayBuffer(extensible ? 40 : 16));
  fmt.setUint16(0, extensible ? 0xfffe : code, true);
  fmt.setUint16(2, channels, true);
  fmt.setUint32(4, rate, true);
  fmt.setUint32(8, rate * channels * width, true);
  fmt.setUint16(12, channels * width, true);
  fmt.setUint16(14, bits, true);
  if (extensible) {
    fmt.setUint16(16, 22, true);
    fmt.setUint16(18, bits, true);
    fmt.setUint16(24, code, true);
  }
  const chunks: [string, Uint8Array, number?][] = [
    ["fmt ", new Uint8Array(fmt.buffer)],
    ...(options.before ?? []),
    ["data", new Uint8Array(data.buffer), options.dataSize],
  ];
  const size =
    12 +
    chunks.reduce(
      (sum, [, body]) => sum + 8 + body.length + (body.length & 1),
      0,
    );
  const out = new Uint8Array(size),
    view = new DataView(out.buffer);
  const tag = (at: number, text: string) => {
    for (let i = 0; i < 4; i++) out[at + i] = text.charCodeAt(i);
  };
  tag(0, "RIFF");
  view.setUint32(4, size - 8, true);
  tag(8, "WAVE");
  let at = 12;
  for (const [id, body, declared] of chunks) {
    tag(at, id);
    view.setUint32(at + 4, declared ?? body.length, true);
    out.set(body, at + 8);
    at += 8 + body.length + (body.length & 1);
  }
  return out;
}
const sine = (
  frequency: number,
  rate: number,
  length: number,
  amplitude = 0.5,
) =>
  Array.from(
    { length },
    (_, i) => amplitude * Math.sin((2 * Math.PI * frequency * i) / rate),
  );
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof SpeechServiceError
      ? { failure: error.failure, status: error.status }
      : error;
  }
  return "resolved";
};

describe("R194 decodeWav", () => {
  it("reads 8/16/24/32-bit PCM and 32/64-bit float, extensible headers included, as mono floats", () => {
    const tone = [0, 0.25, -0.5, 0.75];
    for (const bits of [8, 16, 24, 32]) {
      const audio = decodeWav(wav(tone, { bits }));
      expect(audio.sampleRate).toBe(24_000);
      expect(
        Array.from(audio.samples).every(
          (value, i) => Math.abs(value - tone[i]!) < (bits === 8 ? 0.02 : 1e-4),
        ),
      ).toBe(true);
    }
    for (const bits of [32, 64])
      expect(
        Array.from(
          decodeWav(wav(tone, { code: 3, bits, rate: 22_050 })).samples,
        ),
      ).toEqual(tone);
    expect(
      Array.from(
        decodeWav(wav(tone, { extensible: true, code: 3, bits: 32 })).samples,
      ),
    ).toEqual(tone);
    expect(
      Array.from(
        decodeWav(wav(tone, { extensible: true, bits: 16 })).samples,
      ).map((v) => Math.round(v * 100) / 100),
    ).toEqual(tone);
  });
  it("mixes channels down, skips other chunks with their padding and runs a streamed data chunk to the end", () => {
    expect(
      Array.from(
        decodeWav(
          wav([0.5, -0.5, 0.25, 0.75], { channels: 2, code: 3, bits: 32 }),
        ).samples,
      ),
    ).toEqual([0, 0.5]);
    const listed = wav([0.5, 0.25], {
      code: 3,
      bits: 32,
      before: [
        ["LIST", new Uint8Array([1, 2, 3])],
        ["fact", new Uint8Array(4)],
      ],
    });
    expect(Array.from(decodeWav(listed).samples)).toEqual([0.5, 0.25]);
    for (const dataSize of [0, 0xffffffff, 1_000_000])
      expect(
        decodeWav(wav([0.5, 0.25, 0.125], { code: 3, bits: 32, dataSize }))
          .samples,
      ).toHaveLength(3);
    // A last frame cut short by the stream is dropped, not misread.
    expect(
      decodeWav(wav([0.5, 0.25], { bits: 16 }).slice(0, -1)).samples,
    ).toHaveLength(1);
  });
  it("refuses what is not plain WAV audio", () => {
    const formatOf = (bytes: Uint8Array) => {
      try {
        decodeWav(bytes);
        return "decoded";
      } catch (error) {
        return (error as SpeechServiceError).failure;
      }
    };
    const good = wav([0.5]);
    expect(
      formatOf(new TextEncoder().encode("ID3\u0004 not a wave file")),
    ).toBe("format");
    expect(formatOf(good.slice(0, 11))).toBe("format");
    expect(formatOf(wav([0.5], { code: 2 }))).toBe("format"); // ADPCM
    const twelve = wav([0.5]);
    new DataView(twelve.buffer).setUint16(34, 12, true); // bits per sample
    expect(formatOf(twelve)).toBe("format");
    expect(formatOf(wav([], {}))).toBe("format");
    expect(formatOf(wav([Number.NaN], { code: 3, bits: 32 }))).toBe("format");
    expect(formatOf(wav([0.5], { rate: 7_999 }))).toBe("format");
    expect(formatOf(wav([0.5], { channels: 9 }))).toBe("format");
    const dataFirst = good.slice();
    dataFirst.set(new TextEncoder().encode("data"), 12);
    expect(formatOf(dataFirst)).toBe("format");
  });
});

describe("R194 resample", () => {
  it("keeps speech-band tones, removes what the lower rate cannot hold, and keeps the length", () => {
    const rms = (
      values: ArrayLike<number>,
      from = 64,
      to = values.length - 64,
    ) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += values[i]! ** 2;
      return Math.sqrt(sum / (to - from));
    };
    const kept = resample(
      Float32Array.from(sine(1_000, 48_000, 4_800)),
      48_000,
      24_000,
    );
    expect(kept).toHaveLength(2_400);
    const ideal = sine(1_000, 24_000, 2_400);
    for (let i = 64; i < 2_336; i++)
      expect(Math.abs(kept[i]! - ideal[i]!)).toBeLessThan(0.01);
    expect(
      rms(
        resample(
          Float32Array.from(sine(15_000, 48_000, 4_800)),
          48_000,
          24_000,
        ),
      ),
    ).toBeLessThan(0.02);
    const odd = resample(
      Float32Array.from(sine(440, 44_100, 4_410)),
      44_100,
      24_000,
    );
    expect(odd).toHaveLength(2_400);
    expect(Math.abs(rms(odd) - 0.5 / Math.SQRT2)).toBeLessThan(0.01);
    expect(
      Array.from(
        resample(new Float32Array(100).fill(0.5), 32_000, 24_000).slice(
          10,
          -10,
        ),
      ).every((v) => Math.abs(v - 0.5) < 1e-6),
    ).toBe(true);
    expect(() => resample(new Float32Array(4), 16_000, 24_000)).toThrow(
      RangeError,
    );
  });
  it("converts to Int16 the way the worker does", () => {
    expect(
      Array.from(toInt16(Float32Array.from([-1, -0.5, 0, 0.5, 1, 2, -2]))),
    ).toEqual([-32768, -16384, 0, 16383, 32767, 32767, -32768]);
  });
});

describe("R194 requestServiceSpeech with a stand-in fetch", () => {
  const base = (
    fetch: SpeechServiceRequest["fetch"],
    extra: Partial<SpeechServiceRequest> = {},
  ): SpeechServiceRequest => ({
    fetch,
    baseURL: "https://speech.example/v1",
    model: "tts-1",
    voice: "alloy",
    key: "sk-test-1234",
    text: "你好，世界。",
    speed: 1.2,
    signal: new AbortController().signal,
    ...extra,
  });
  it("posts only the unit, model, voice and speed, never follows a redirect or sends cookies, and resamples a 48 kHz answer", async () => {
    const calls: [string, RequestInit][] = [];
    const audio = await requestServiceSpeech(
      base(async (url, init) => {
        calls.push([url, init]);
        return new Response(wav(sine(1_000, 48_000, 4_800), { rate: 48_000 }));
      }),
    );
    expect(audio).toMatchObject({ sampleRate: 24_000 });
    expect(audio!.samples).toHaveLength(2_400);
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe("https://speech.example/v1/audio/speech");
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      credentials: "omit",
    });
    expect(init.headers).toEqual({
      "content-type": "application/json",
      accept: "audio/wav",
      authorization: "Bearer sk-test-1234",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      model: "tts-1",
      input: "你好，世界。",
      voice: "alloy",
      response_format: "wav",
      speed: 1.2,
    });
    await requestServiceSpeech(
      base(
        async (_url, request) => {
          calls.push([_url, request]);
          return new Response(wav([0.1, 0.2]));
        },
        { key: null },
      ),
    );
    expect(calls[1]![1].headers).not.toHaveProperty("authorization");
    // At or below 24 kHz the answer keeps its rate.
    expect(
      await requestServiceSpeech(
        base(async () => new Response(wav([0.1, 0.2], { rate: 16_000 }))),
      ),
    ).toMatchObject({ sampleRate: 16_000 });
  });
  it("names each refusal by its status and refuses redirects, oversized and undecodable answers", async () => {
    const status = (code: number, init: ResponseInit = {}) =>
      failure(
        requestServiceSpeech(
          base(
            async () =>
              new Response('{"error":"nope"}', { status: code, ...init }),
          ),
        ),
      );
    expect(await status(401)).toEqual({ failure: "auth", status: 401 });
    expect(await status(403)).toEqual({ failure: "auth", status: 403 });
    expect(await status(404)).toEqual({ failure: "not-found", status: 404 });
    expect(await status(402)).toEqual({ failure: "rate", status: 402 });
    expect(await status(429)).toEqual({ failure: "rate", status: 429 });
    expect(await status(503)).toEqual({ failure: "server", status: 503 });
    expect(await status(400)).toEqual({ failure: "rejected", status: 400 });
    expect(await status(422)).toEqual({ failure: "rejected", status: 422 });
    expect(
      await status(307, {
        headers: { location: "https://elsewhere.example/" },
      }),
    ).toEqual({ failure: "redirect", status: 307 });
    const followed = new Response(wav([0.5]));
    Object.defineProperty(followed, "redirected", { value: true });
    expect(
      await failure(requestServiceSpeech(base(async () => followed))),
    ).toEqual({ failure: "redirect", status: 200 });
    expect(
      await failure(
        requestServiceSpeech(
          base(
            async () =>
              new Response(wav([0.5]), {
                headers: { "content-length": "999999" },
              }),
            { maxBytes: 4096 },
          ),
        ),
      ),
    ).toEqual({ failure: "size", status: undefined });
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(1024));
          },
        }),
      );
    expect(
      await failure(
        requestServiceSpeech(base(async () => endless(), { maxBytes: 4096 })),
      ),
    ).toEqual({ failure: "size", status: undefined });
    expect(
      await failure(
        requestServiceSpeech(base(async () => new Response("ID3 mp3 bytes"))),
      ),
    ).toEqual({ failure: "format", status: undefined });
    expect(
      await failure(requestServiceSpeech(base(async () => new Response(null)))),
    ).toEqual({ failure: "format", status: undefined });
    expect(
      await failure(
        requestServiceSpeech(
          base(async () => {
            throw new TypeError("fetch failed");
          }),
        ),
      ),
    ).toEqual({ failure: "network", status: undefined });
  });
  it("a stop before, during the wait or while the audio arrives is null, not a failure; the time limit is a failure", async () => {
    const stopped = new AbortController();
    stopped.abort();
    let asked = false;
    expect(
      await requestServiceSpeech(
        base(
          async () => {
            asked = true;
            return new Response(wav([0.5]));
          },
          { signal: stopped.signal },
        ),
      ),
    ).toBeNull();
    expect(asked).toBe(false);
    // The fetch honours its signal, as real ones do.
    const hanging: SpeechServiceRequest["fetch"] = (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      );
    const waiting = new AbortController(),
      pending = requestServiceSpeech(base(hanging, { signal: waiting.signal }));
    setTimeout(() => waiting.abort(), 20);
    expect(await pending).toBeNull();
    const trickle: SpeechServiceRequest["fetch"] = async (_url, init) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(wav([0.5]).slice(0, 20));
            init.signal!.addEventListener("abort", () =>
              controller.error(new DOMException("aborted", "AbortError")),
            );
          },
        }),
      );
    const reading = new AbortController(),
      body = requestServiceSpeech(base(trickle, { signal: reading.signal }));
    setTimeout(() => reading.abort(), 20);
    expect(await body).toBeNull();
    expect(
      await failure(requestServiceSpeech(base(hanging, { timeoutMs: 30 }))),
    ).toEqual({ failure: "timeout", status: undefined });
    expect(
      await failure(requestServiceSpeech(base(trickle, { timeoutMs: 30 }))),
    ).toEqual({ failure: "timeout", status: undefined });
  });
});

describe("R194 requestServiceSpeech against a loopback HTTP server (Node fetch)", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
  });
  async function serve(
    handler: (
      request: IncomingMessage,
      body: string,
      response: ServerResponse,
    ) => void,
  ) {
    const seen: {
      method?: string;
      url?: string;
      headers: IncomingMessage["headers"];
      body: string;
      closed: boolean;
    }[] = [];
    const server = createServer((request, response) => {
      let body = "";
      const record = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body,
        closed: false,
      };
      seen.push(record);
      response.on("close", () => {
        record.closed = true;
      });
      request
        .on("data", (chunk) => {
          body += chunk;
        })
        .on("end", () => {
          record.body = body;
          handler(request, body, response);
        });
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    return {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      seen,
    };
  }
  const nodeFetch: SpeechServiceRequest["fetch"] = (url, init) =>
    fetch(url, init);
  const request = (
    baseURL: string,
    extra: Partial<SpeechServiceRequest> = {},
  ): SpeechServiceRequest => ({
    fetch: nodeFetch,
    baseURL,
    model: "m",
    voice: "v",
    key: "k-12345678",
    text: "黑塔正文。",
    speed: 1,
    signal: new AbortController().signal,
    ...extra,
  });

  it("reads a real streamed WAV answer and the server sees only the unit and the key", async () => {
    const server = await serve((_request, _body, response) => {
      const bytes = wav(sine(500, 44_100, 8_820), {
        rate: 44_100,
        channels: 1,
      });
      response.writeHead(200, { "content-type": "audio/wav" });
      response.write(bytes.subarray(0, 1000));
      setTimeout(() => response.end(bytes.subarray(1000)), 10);
    });
    const audio = await requestServiceSpeech(request(`${server.url}/v1`));
    expect(audio).toMatchObject({ sampleRate: 24_000 });
    expect(audio!.samples).toHaveLength(4_800);
    expect(server.seen).toHaveLength(1);
    expect(server.seen[0]).toMatchObject({
      method: "POST",
      url: "/v1/audio/speech",
      body: JSON.stringify({
        model: "m",
        input: "黑塔正文。",
        voice: "v",
        response_format: "wav",
        speed: 1,
      }),
    });
    expect(server.seen[0]!.headers).toMatchObject({
      authorization: "Bearer k-12345678",
      "content-type": "application/json",
    });
    expect(server.seen[0]!.headers).not.toHaveProperty("cookie");
  });
  it("a stop closes the connection at once; a slow service times out; a refusal keeps its status", async () => {
    const silent = await serve(() => {
      /* never answers */
    });
    const stop = new AbortController(),
      began = Date.now(),
      pending = requestServiceSpeech(
        request(silent.url, { signal: stop.signal }),
      );
    setTimeout(() => stop.abort(), 50);
    expect(await pending).toBeNull();
    expect(Date.now() - began).toBeLessThan(2_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(silent.seen[0]!.closed).toBe(true);
    expect(
      await failure(
        requestServiceSpeech(request(silent.url, { timeoutMs: 100 })),
      ),
    ).toEqual({ failure: "timeout", status: undefined });
    const refusing = await serve((_request, _body, response) => {
      response
        .writeHead(401, { "content-type": "application/json" })
        .end('{"error":{"message":"Incorrect API key provided: k-1234****"}}');
    });
    expect(await failure(requestServiceSpeech(request(refusing.url)))).toEqual({
      failure: "auth",
      status: 401,
    });
  });
  it("never follows a redirect: the other address receives nothing", async () => {
    const elsewhere = await serve((_request, _body, response) => {
      response.writeHead(200).end(wav([0.5]));
    });
    const redirecting = await serve((_request, _body, response) => {
      response
        .writeHead(307, { location: `${elsewhere.url}/v1/audio/speech` })
        .end();
    });
    const result = await failure(
      requestServiceSpeech(request(redirecting.url)),
    );
    expect(result).toEqual({ failure: "network", status: undefined });
    expect(redirecting.seen).toHaveLength(1);
    expect(elsewhere.seen).toHaveLength(0);
  });
});
