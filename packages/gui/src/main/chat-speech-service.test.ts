import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SynthesizedAudio } from "@herta/app-server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  CHAT_SPEECH_SERVICE_VOICE_ID,
  type ChatSpeechServiceReply,
} from "../shared/chat-speech-service.js";
import {
  type ChatSpeechSynthesisInput,
  ChatSpeechUnitError,
} from "./chat-speech-controller.js";
import {
  type ChatSpeechServiceOptions,
  createChatSpeechService,
  withChatSpeechService,
} from "./chat-speech-service.js";

let dir = "";
const services: ReturnType<typeof createChatSpeechService>[] = [];
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "herta-r194-"));
});
afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 16-bit mono WAV at `rate` from samples in [-1, 1]. */
function wav(
  samples: readonly number[],
  rate = 24_000,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + samples.length * 2),
    view = new DataView(out.buffer);
  const tag = (at: number, text: string) => {
    for (let i = 0; i < 4; i++) out[at + i] = text.charCodeAt(i);
  };
  tag(0, "RIFF");
  view.setUint32(4, out.length - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, index) => {
    view.setInt16(44 + index * 2, Math.round(value * 32767), true);
  });
  return out;
}
/** Reversible stand-in for the OS encryption: the file must never hold the key as written. */
const secrets = (protects = true) => ({
  protects: vi.fn(() => protects),
  encrypt: vi.fn((text: string) =>
    Buffer.from(`sealed:${Buffer.from(text).toString("hex")}`),
  ),
  decrypt: vi.fn((data: Buffer) => {
    const text = data.toString();
    if (!text.startsWith("sealed:")) throw new Error("cannot decrypt");
    return Buffer.from(text.slice(7), "hex").toString();
  }),
});
function make(options: Partial<ChatSpeechServiceOptions> = {}) {
  const changed = vi.fn(),
    calls: [string, RequestInit][] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    return new Response(wav([0.25, -0.25, 0.5]));
  });
  const service = createChatSpeechService({
    file: join(dir, "chat-speech-service.json"),
    secrets: secrets(),
    fetch,
    changed,
    ...options,
  });
  services.push(service);
  return { service, changed, fetch, calls };
}
const config = {
  baseURL: "https://speech.example/v1/",
  model: "tts-1",
  voice: "alloy",
};
const input = (
  extra: Partial<ChatSpeechSynthesisInput> = {},
): ChatSpeechSynthesisInput => ({
  utteranceId: "job-1",
  seq: 0,
  text: "你好。",
  lang: "zh",
  voiceId: CHAT_SPEECH_SERVICE_VOICE_ID,
  rate: 1.2,
  effect: "none",
  ...extra,
});
const file = () => join(dir, "chat-speech-service.json");
const message = (reply: ChatSpeechServiceReply) =>
  reply.ok ? "" : reply.message;

it("R194 is absent until saved, then stores the address, model, voice and an encrypted key together", async () => {
  const { service, changed } = make();
  expect(await service.request({ type: "state" })).toEqual({
    ok: true,
    snapshot: { revision: 0, config: null, key: "none", keyHint: null },
  });
  expect(service.voices()).toEqual([]);
  expect(service.usable()).toBe(false);
  const saved = await service.request({
    type: "save",
    expectedRevision: 0,
    config,
    key: "  sk-live-abcdef1234  ",
  });
  expect(saved).toEqual({
    ok: true,
    snapshot: {
      revision: 1,
      config: { ...config, baseURL: "https://speech.example/v1" },
      key: "saved",
      keyHint: "1234",
    },
  });
  expect(changed).toHaveBeenCalledOnce();
  const text = fs.readFileSync(file(), "utf8");
  expect(text).not.toContain("sk-live");
  expect(text).not.toContain("abcdef1234");
  expect(JSON.parse(text)).toMatchObject({
    schemaVersion: 1,
    revision: 1,
    value: {
      baseURL: "https://speech.example/v1",
      model: "tts-1",
      voice: "alloy",
    },
  });
  expect(service.voices()).toEqual([
    {
      id: CHAT_SPEECH_SERVICE_VOICE_ID,
      label: "外部服务 · speech.example",
      remote: true,
    },
  ]);
  // A new start reads the same file.
  const again = make();
  expect(
    (await again.service.request({ type: "state" })).snapshot,
  ).toMatchObject({ revision: 1, key: "saved", keyHint: "1234" });
  // A short key shows no characters of itself.
  expect(
    (
      await service.request({
        type: "save",
        expectedRevision: 1,
        config,
        key: "abc",
      })
    ).snapshot,
  ).toMatchObject({ key: "saved", keyHint: null });
});

it("R194 checks every field in main and refuses stale or malformed requests without writing", async () => {
  const { service, changed } = make();
  const save = (fields: Record<string, unknown>, key?: unknown) =>
    service.request({
      type: "save",
      expectedRevision: 0,
      config: { ...config, ...fields },
      ...(key === undefined ? {} : { key }),
    });
  expect(message(await save({ baseURL: "http://speech.example/v1" }))).toMatch(
    /远程服务请使用 HTTPS/,
  );
  expect(
    message(await save({ baseURL: "http://127.0.0.1.nip.io/v1" })),
  ).toMatch(/远程服务请使用 HTTPS/);
  expect(message(await save({ baseURL: "http://0.0.0.0:8880/v1" }))).toMatch(
    /远程服务请使用 HTTPS/,
  );
  expect(
    message(await save({ baseURL: "https://user:pw@speech.example/v1" })),
  ).toMatch(/不能带用户名/);
  expect(
    message(await save({ baseURL: "https://speech.example/v1?key=1" })),
  ).toMatch(/查询参数/);
  expect(
    message(await save({ baseURL: "https://speech.example/v1/audio/speech" })),
  ).toMatch(/API 根地址/);
  expect(message(await save({ baseURL: "ftp://speech.example" }))).toMatch(
    /https:\/\//,
  );
  expect(message(await save({ baseURL: "not a url" }))).toMatch(/格式无效/);
  expect(message(await save({ model: " " }))).toMatch(/模型/);
  expect(message(await save({ voice: "a\nb" }))).toMatch(/声音/);
  expect(message(await save({ extra: 1 }))).toMatch(/设置无效/);
  expect(message(await save({}, "sk with space"))).toMatch(/API Key/);
  expect(message(await save({}, "密钥"))).toMatch(/API Key/);
  expect(message(await save({}, ""))).toMatch(/API Key/);
  expect(
    await service.request({
      type: "save",
      expectedRevision: 0,
      config,
      key: "k",
      extra: true,
    }),
  ).toMatchObject({ ok: false, code: "invalid" });
  expect(
    await service.request({ type: "remove", expectedRevision: -1 }),
  ).toMatchObject({ ok: false, code: "invalid" });
  expect(await service.request({ type: "rename" })).toMatchObject({
    ok: false,
    code: "invalid",
  });
  expect(await service.request(null)).toMatchObject({
    ok: false,
    code: "invalid",
  });
  expect(fs.existsSync(file())).toBe(false);
  expect(changed).not.toHaveBeenCalled();
  // Services on this computer may use HTTP and need no key.
  for (const baseURL of [
    "http://127.0.0.1:8880/v1",
    "http://localhost:9000",
    "http://[::1]:5000/api",
  ])
    expect(
      await service.request({
        type: "save",
        expectedRevision: (await service.request({ type: "state" })).snapshot
          .revision,
        config: { ...config, baseURL },
      }),
    ).toMatchObject({ ok: true });
  expect(
    await service.request({ type: "save", expectedRevision: 0, config }),
  ).toMatchObject({ ok: false, code: "conflict" });
  expect(changed).toHaveBeenCalledTimes(3);
});

it("R194 never pairs a saved key with another host, and never writes a key without OS encryption", async () => {
  const { service } = make();
  await service.request({
    type: "save",
    expectedRevision: 0,
    config,
    key: "sk-first-00001111",
  });
  // The same origin, another path: the key stays.
  expect(
    await service.request({
      type: "save",
      expectedRevision: 1,
      config: { ...config, baseURL: "https://speech.example/v2" },
    }),
  ).toMatchObject({ ok: true, snapshot: { key: "saved" } });
  const moved = await service.request({
    type: "save",
    expectedRevision: 2,
    config: { ...config, baseURL: "https://other.example/v1" },
  });
  expect(moved).toMatchObject({
    ok: false,
    code: "invalid",
    snapshot: { revision: 2, config: { baseURL: "https://speech.example/v2" } },
  });
  expect(message(moved)).toMatch(/重新填写 API Key/);
  expect(
    await service.request({
      type: "save",
      expectedRevision: 2,
      config: { ...config, baseURL: "https://other.example/v1" },
      key: "sk-second-22223333",
    }),
  ).toMatchObject({
    ok: true,
    snapshot: {
      config: { baseURL: "https://other.example/v1" },
      keyHint: "3333",
    },
  });
  expect(
    (await service.request({ type: "clear-key", expectedRevision: 3 }))
      .snapshot,
  ).toMatchObject({
    revision: 4,
    key: "none",
    config: { baseURL: "https://other.example/v1" },
  });
  expect(JSON.parse(fs.readFileSync(file(), "utf8")).key).toBeNull();
  const plain = make({ secrets: secrets(false) });
  const refused = await plain.service.request({
    type: "save",
    expectedRevision: 4,
    config,
    key: "sk-third-44445555",
  });
  expect(refused).toMatchObject({
    ok: false,
    code: "storage",
    snapshot: { revision: 4 },
  });
  expect(plain.changed).not.toHaveBeenCalled();
  expect(
    await plain.service.request({ type: "save", expectedRevision: 4, config }),
  ).toMatchObject({ ok: true, snapshot: { revision: 5, key: "none" } });
  expect(
    (await plain.service.request({ type: "remove", expectedRevision: 5 }))
      .snapshot,
  ).toEqual({ revision: 6, config: null, key: "none", keyHint: null });
  expect(plain.service.voices()).toEqual([]);
});

it("R194 a damaged file turns the service off and is kept beside the new one; an unsafe location is left alone", async () => {
  fs.writeFileSync(file(), "{ not json");
  const { service } = make();
  expect((await service.request({ type: "state" })).snapshot).toMatchObject({
    revision: 0,
    config: null,
    error: expect.stringMatching(/无法读取/),
  });
  expect(service.voices()).toEqual([]);
  expect(
    await service.request({ type: "save", expectedRevision: 0, config }),
  ).toMatchObject({ ok: true, snapshot: { revision: 1 } });
  expect(
    (await service.request({ type: "state" })).snapshot,
  ).not.toHaveProperty("error");
  const kept = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith("chat-speech-service.corrupt-"));
  expect(kept).toHaveLength(1);
  expect(fs.readFileSync(join(dir, kept[0]!), "utf8")).toBe("{ not json");
  // A key without a service, or a schema it does not know, is damage too.
  fs.writeFileSync(
    file(),
    JSON.stringify({
      schemaVersion: 1,
      revision: 3,
      value: null,
      key: "c2VhbGVk",
    }),
  );
  expect(
    (await make().service.request({ type: "state" })).snapshot.error,
  ).toMatch(/无法读取/);
  fs.writeFileSync(
    file(),
    JSON.stringify({ schemaVersion: 2, revision: 3, value: null, key: null }),
  );
  expect(
    (await make().service.request({ type: "state" })).snapshot.error,
  ).toMatch(/无法读取/);
  fs.rmSync(file());
  fs.mkdirSync(file());
  const blocked = make();
  expect(
    (await blocked.service.request({ type: "state" })).snapshot.error,
  ).toMatch(/无法安全读取/);
  expect(
    await blocked.service.request({
      type: "save",
      expectedRevision: 0,
      config,
    }),
  ).toMatchObject({ ok: false, code: "storage" });
  expect(fs.statSync(file()).isDirectory()).toBe(true);
});

it("R194 reads with the decrypted key and the saved fields, plays the effect only where it can, and names a refusal", async () => {
  const effect = vi.fn((samples: Float32Array) =>
    samples.map((value) => value / 2),
  );
  const { service, calls } = make({ effect });
  await service.request({
    type: "save",
    expectedRevision: 0,
    config,
    key: "sk-live-abcdef1234",
  });
  const audio = (await service.synthesize(
    input(),
    new AbortController().signal,
  )) as SynthesizedAudio;
  expect(audio).toMatchObject({ sampleRate: 24_000 });
  expect(Array.from(audio.samples)).toEqual([8191, -8192, 16383]);
  expect(audio.durationMs).toBeCloseTo(3 / 24, 6);
  expect(calls[0]![0]).toBe("https://speech.example/v1/audio/speech");
  expect(calls[0]![1].headers).toMatchObject({
    authorization: "Bearer sk-live-abcdef1234",
  });
  expect(JSON.parse(calls[0]![1].body as string)).toEqual({
    model: "tts-1",
    input: "你好。",
    voice: "alloy",
    response_format: "wav",
    speed: 1.2,
  });
  expect(effect).not.toHaveBeenCalled();
  const wet = (await service.synthesize(
    input({ effect: "terminal_textured" }),
    new AbortController().signal,
  )) as SynthesizedAudio;
  expect(effect).toHaveBeenCalledWith(
    expect.any(Float32Array),
    24_000,
    "terminal_textured",
  );
  expect(Array.from(wet.samples)).toEqual([4095, -4096, 8191]);
  effect.mockImplementationOnce(() => {
    throw new Error("dsp");
  });
  expect(
    Array.from(
      (
        (await service.synthesize(
          input({ effect: "terminal_textured" }),
          new AbortController().signal,
        )) as SynthesizedAudio
      ).samples,
    ),
  ).toEqual([8191, -8192, 16383]);
  const refusing = make({
    fetch: async () => new Response("{}", { status: 401 }),
  });
  await refusing.service.request({ type: "save", expectedRevision: 1, config });
  const error = await refusing.service
    .synthesize(input(), new AbortController().signal)
    .catch((e) => e);
  expect(error).toBeInstanceOf(ChatSpeechUnitError);
  expect(error.message).toBe(
    "外部朗读服务拒绝了访问（HTTP 401），请检查 API Key。",
  );
  const broken = make({
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  expect(
    (
      await broken.service
        .synthesize(input(), new AbortController().signal)
        .catch((e) => e)
    ).message,
  ).toMatch(/无法连接外部朗读服务/);
});

it("R194 a stop, a cancel or a changed service drops the unit; an undecryptable key makes the voice unavailable", async () => {
  let release: () => void = () => {};
  const held = (_url: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      release = () => resolve(new Response(wav([0.5])));
      init.signal!.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
    });
  const { service } = make({ fetch: held });
  await service.request({
    type: "save",
    expectedRevision: 0,
    config,
    key: "sk-live-abcdef1234",
  });
  const stop = new AbortController(),
    stopped = service.synthesize(input(), stop.signal);
  stop.abort();
  expect(await stopped).toBeNull();
  const cancelled = service.synthesize(
    input({ utteranceId: "job-2" }),
    new AbortController().signal,
  );
  service.cancel("job-2");
  expect(await cancelled).toBeNull();
  const late = service.synthesize(
    input({ utteranceId: "job-3" }),
    new AbortController().signal,
  );
  await service.request({
    type: "save",
    expectedRevision: 1,
    config: { ...config, voice: "nova" },
  });
  release();
  expect(await late).toBeNull();
  // The profile moved to a computer that cannot decrypt the key.
  const moved = make({
    secrets: {
      ...secrets(),
      decrypt: () => {
        throw new Error("DPAPI");
      },
    },
  });
  expect(
    (await moved.service.request({ type: "state" })).snapshot,
  ).toMatchObject({ key: "unreadable", keyHint: null });
  expect(moved.service.voices()).toEqual([
    {
      id: CHAT_SPEECH_SERVICE_VOICE_ID,
      label: "外部服务 · speech.example",
      remote: true,
      available: false,
      installed: true,
    },
  ]);
  expect(moved.service.usable()).toBe(false);
  await expect(
    moved.service.synthesize(input(), new AbortController().signal),
  ).rejects.toThrow(/无法读取/);
  expect(moved.fetch).not.toHaveBeenCalled();
  service.dispose();
  expect(service.voices()).toEqual([]);
  expect(await service.request({ type: "state" })).toMatchObject({
    ok: false,
    code: "disposed",
  });
});

it("R194 one engine for the controller: each voice reads with its own engine and the service never loads a local model", async () => {
  const local = {
    engine: {
      availability: vi.fn(() => ({
        available: false,
        message: "本地语音模型尚未准备，文字聊天仍可正常使用。",
      })),
      synthesize: vi.fn(async () => ({
        samples: new Int16Array(4),
        sampleRate: 24_000,
        durationMs: 4 / 24,
      })),
      cancel: vi.fn(),
      warm: vi.fn(),
      suspend: vi.fn(),
    },
    voices: () => [{ id: "herta-e72", label: "黑塔", available: false }],
  };
  const { service, fetch } = make();
  const both = withChatSpeechService(local, service);
  expect(both.engine.availability()).toEqual({
    available: false,
    message: "本地语音模型尚未准备，文字聊天仍可正常使用。",
  });
  await service.request({ type: "save", expectedRevision: 0, config });
  expect(both.engine.availability()).toEqual({ available: true });
  expect(both.voices().map((voice) => voice.id)).toEqual([
    "herta-e72",
    CHAT_SPEECH_SERVICE_VOICE_ID,
  ]);
  await both.engine.synthesize(
    input({ voiceId: "herta-e72" }),
    new AbortController().signal,
  );
  expect(local.engine.synthesize).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  await both.engine.synthesize(input(), new AbortController().signal);
  expect(fetch).toHaveBeenCalledOnce();
  expect(local.engine.synthesize).toHaveBeenCalledOnce();
  both.engine.warm!(CHAT_SPEECH_SERVICE_VOICE_ID);
  expect(local.engine.warm).not.toHaveBeenCalled();
  both.engine.warm!("herta-e72");
  expect(local.engine.warm).toHaveBeenCalledWith("herta-e72");
  both.engine.cancel("job-1");
  expect(local.engine.cancel).toHaveBeenCalledWith("job-1");
  both.engine.suspend!();
  expect(local.engine.suspend).toHaveBeenCalledOnce();
});

it("R194 lists and snapshots decrypt a saved key once; each request decrypts it again", async () => {
  const keys = secrets(),
    { service } = make({ secrets: keys });
  // The save's own reply already worked the state out.
  expect(
    await service.request({
      type: "save",
      expectedRevision: 0,
      config,
      key: "sk-live-abcdef1234",
    }),
  ).toMatchObject({ snapshot: { key: "saved" } });
  expect(keys.decrypt).toHaveBeenCalledOnce();
  for (let i = 0; i < 5; i++) {
    service.voices();
    service.usable();
    await service.request({ type: "state" });
  }
  expect(keys.decrypt).toHaveBeenCalledOnce();
  await service.synthesize(input(), new AbortController().signal);
  expect(keys.decrypt).toHaveBeenCalledTimes(2);
  expect(
    (
      await service.request({
        type: "save",
        expectedRevision: 1,
        config,
        key: "sk-next-99998888",
      })
    ).snapshot.keyHint,
  ).toBe("8888");
});
