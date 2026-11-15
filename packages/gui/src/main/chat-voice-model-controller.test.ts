// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import type { ChatVoiceModelSnapshot } from "../shared/chat-voice-model.js";
import type { VoiceModelServiceOptions, VoiceModelState } from "./tts/voice-model.js";
import { createChatVoiceModelController } from "./chat-voice-model-controller.js";

const fake = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./tts/voice-model.js", () => ({ createVoiceModelService: fake.create }));

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
const idle: VoiceModelState = { phase: "absent", receivedBytes: 0, totalBytes: 64, unpackedBytes: 120, installed: false };
beforeEach(() => vi.clearAllMocks());
function fixture(builtin: Promise<boolean> = Promise.resolve(false)) {
  let options!: VoiceModelServiceOptions;
  const service = {
    state: vi.fn(async (): Promise<VoiceModelState> => idle),
    download: vi.fn(async (): Promise<VoiceModelState> => idle),
    importArchive: vi.fn(async (_path: string): Promise<VoiceModelState> => idle),
    remove: vi.fn(async (): Promise<VoiceModelState> => idle), cancel: vi.fn(), sweep: vi.fn(async () => {}),
  };
  fake.create.mockImplementation((opts: VoiceModelServiceOptions) => { options = opts; return service; });
  const emit = vi.fn<(state: ChatVoiceModelSnapshot) => void>();
  const pick = vi.fn(async (): Promise<string | null> => null);
  const before = vi.fn(), after = vi.fn(), legacy = vi.fn();
  const fetch = vi.fn();
  const controller = createChatVoiceModelController({ root: "trusted-user-models", bundleId: "fixed-pack",
    archive: { url: "https://fixed.invalid/model.tar.gz", bytes: 64, unpackedBytes: 120, sha256: "a".repeat(64) },
    fetch, pickArchive: pick, builtInInstalled: () => builtin, runtimeAvailable: () => false,
    beforeChange: before, afterChange: after, emit, legacyState: legacy });
  return { controller, service, emit, pick, before, after, legacy, fetch, options: () => options };
}

it("does not construct a disk owner, download or load speech until settings asks; invalid path/URL fields are refused", async () => {
  const f = fixture();
  expect(fake.create).not.toHaveBeenCalled();
  for (const request of [null, [], { type: "other" }, { type: "import", path: "C:/private/file" }, { type: "download", url: "https://foreign.invalid" }]) {
    expect(await f.controller.request(request)).toMatchObject({ ok: false });
  }
  const getter = vi.fn(() => "download");
  for (const request of [Object.create({ type: "download" }), Object.defineProperty({}, "type", { get: getter, enumerable: true }),
    { type: "download", [Symbol("extra")]: true }]) expect(await f.controller.request(request)).toMatchObject({ ok: false });
  expect(getter).not.toHaveBeenCalled();
  expect(fake.create).not.toHaveBeenCalled();
  await f.controller.request({ type: "state" });
  expect(fake.create).toHaveBeenCalledTimes(1);
  expect(f.service.download).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.before).not.toHaveBeenCalled();
  f.controller.dispose();
});

it("distinguishes a built-in model without a runtime and refuses deleting application resources", async () => {
  const f = fixture(Promise.resolve(true));
  expect(await f.controller.request({ type: "state" })).toMatchObject({ ok: true, snapshot: {
    phase: "ready", source: "built-in", userInstalled: false, builtInInstalled: true, runtimeAvailable: false,
  } });
  expect(await f.controller.request({ type: "remove" })).toMatchObject({ ok: false });
  expect(f.service.remove).not.toHaveBeenCalled();
  f.controller.dispose();
});

it("prefers a user copy and exposes a failed transfer even when the old user model remains usable", async () => {
  const f = fixture(Promise.resolve(true));
  f.service.state.mockResolvedValue({ ...idle, phase: "ready", installed: true, error: "hash" });
  expect(await f.controller.request({ type: "state" })).toMatchObject({ snapshot: { source: "user", userInstalled: true, error: "hash" } });
  await f.controller.request({ type: "remove" });
  expect(f.service.remove).toHaveBeenCalledTimes(1);
  f.controller.dispose();
});

it("only imports the main selector's file and reserves the slot before awaiting the current state", async () => {
  const f = fixture();
  const state = deferred<VoiceModelState>(), selection = deferred<string | null>();
  f.service.state.mockReturnValueOnce(state.promise);
  f.pick.mockReturnValueOnce(selection.promise);
  const importing = f.controller.request({ type: "import" });
  expect(await f.controller.request({ type: "download" })).toMatchObject({ ok: false });
  expect(await f.controller.request({ type: "import" })).toMatchObject({ ok: false });
  state.resolve(idle);
  await vi.waitFor(() => expect(f.pick).toHaveBeenCalledTimes(1));
  selection.resolve("C:/selected/pinned.tar.gz");
  expect(await importing).toMatchObject({ ok: true });
  expect(f.service.importArchive).toHaveBeenCalledExactlyOnceWith("C:/selected/pinned.tar.gz");
  expect(f.service.download).not.toHaveBeenCalled();
  f.controller.dispose();
});

it("cancels a pending selector result and never imports its late path", async () => {
  const f = fixture(), selection = deferred<string | null>();
  f.pick.mockReturnValueOnce(selection.promise);
  const importing = f.controller.request({ type: "import" });
  await vi.waitFor(() => expect(f.pick).toHaveBeenCalledTimes(1));
  await f.controller.request({ type: "cancel" });
  selection.resolve("C:/late/path.tar.gz");
  expect(await importing).toMatchObject({ ok: true, pickerCancelled: true });
  expect(f.service.importArchive).not.toHaveBeenCalled();
  f.controller.dispose();
});

it("does not open a selector if cancel arrives during state lookup, or import after window disposal", async () => {
  const f = fixture(), state = deferred<VoiceModelState>();
  f.service.state.mockReturnValueOnce(state.promise);
  const importing = f.controller.request({ type: "import" });
  await f.controller.request({ type: "cancel" });
  state.resolve(idle);
  expect(await importing).toMatchObject({ ok: true, pickerCancelled: true });
  expect(f.pick).not.toHaveBeenCalled();
  const selection = deferred<string | null>(); f.pick.mockReturnValueOnce(selection.promise);
  const closing = f.controller.request({ type: "import" });
  await vi.waitFor(() => expect(f.pick).toHaveBeenCalledTimes(1));
  f.controller.dispose(); selection.resolve("C:/late/file.tar.gz");
  expect(await closing).toMatchObject({ ok: false });
  expect(f.service.importArchive).not.toHaveBeenCalled();
});

it("assigns progress a newer revision than a delayed initial reply and does not emit after disposal", async () => {
  const builtin = deferred<boolean>(), f = fixture(builtin.promise);
  const initial = f.controller.request({ type: "state" });
  f.options().onChange({ ...idle, phase: "downloading", receivedBytes: 20, operation: "download" });
  builtin.resolve(false);
  const reply = await initial;
  await vi.waitFor(() => expect(f.emit).toHaveBeenCalled());
  expect(f.emit.mock.calls[0]![0].revision).toBeGreaterThan(reply.snapshot.revision);
  expect(f.emit.mock.calls[0]![0]).toMatchObject({ receivedBytes: 20, operation: "download" });
  f.controller.dispose(); f.emit.mockClear(); f.legacy.mockClear();
  f.options().onChange(idle);
  await new Promise(resolve => setImmediate(resolve));
  expect(f.emit).not.toHaveBeenCalled(); expect(f.legacy).not.toHaveBeenCalled();
});

it("shares the legacy service, brackets worker lifecycle and reports invocation errors without raw paths", async () => {
  const f = fixture();
  const service = f.controller.service();
  expect(service).toBe(f.service);
  await f.controller.request({ type: "state" });
  expect(fake.create).toHaveBeenCalledTimes(1);
  await f.options().beforeRemove?.(); f.options().afterChange?.();
  expect(f.before).toHaveBeenCalledTimes(1); expect(f.after).toHaveBeenCalledTimes(1);
  f.service.download.mockRejectedValueOnce(new Error("C:/private/do-not-show"));
  expect(await f.controller.request({ type: "download" })).toMatchObject({ ok: false, message: "音色操作未完成，请重试。" });
  f.controller.dispose();
});
