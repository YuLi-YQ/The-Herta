import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatSpeechPlayer } from "./chat-speech-player.js";

function audio() {
  const sources: any[] = [];
  const context = { state: "running", currentTime: 0, destination: {}, resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
    createBuffer: (_channels: number, length: number, rate: number) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) }),
    createBufferSource: () => { const source = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null, buffer: null }; sources.push(source); return source; } };
  return { sources, context, make: () => context as unknown as AudioContext };
}
describe("R151 isolated manual audio player", () => {
  afterEach(() => vi.useRealTimers());
  it("R171 measures progress using the audio clock, waits for queued audio, and clears its timer", async () => {
    vi.useFakeTimers();
    const f = audio(), notify = vi.fn(), progress = vi.fn();
    const player = createChatSpeechPlayer(notify, f.make, progress);
    await player.prepare("one");
    player.enqueue("one", new Int16Array(8000), 8000, 1, 0);
    player.enqueue("one", new Int16Array(8000), 8000, 1, 1);
    vi.advanceTimersByTime(800);
    expect(progress).toHaveBeenLastCalledWith("one", 0, 0);
    expect(progress.mock.calls.some(([, seq]) => seq === 1)).toBe(false);
    f.context.currentTime = .5; vi.advanceTimersByTime(80);
    expect(progress).toHaveBeenLastCalledWith("one", 0, .5);
    f.context.currentTime = 1.25; vi.advanceTimersByTime(80);
    expect(progress).toHaveBeenLastCalledWith("one", 1, .25);
    player.stop("one");
    expect(vi.getTimerCount()).toBe(0);
    const count = progress.mock.calls.length; vi.advanceTimersByTime(800);
    expect(progress).toHaveBeenCalledTimes(count);
    player.dispose();
  });
  it("finishes only after all scheduled buffers end and stale stops cannot silence a newer job", async () => {
    const f = audio(), notify = vi.fn(), player = createChatSpeechPlayer(notify, f.make);
    await player.prepare("one");
    expect(player.enqueue("one", new Int16Array(8000), 8000, .5)).toBe(true);
    expect(player.enqueue("one", new Int16Array(8000), 8000, .5)).toBe(true);
    expect(f.sources[1].start).toHaveBeenCalledWith(1);
    player.finish("one"); expect(notify).not.toHaveBeenCalledWith("one", "completed");
    f.sources[0].onended(); expect(notify).not.toHaveBeenCalledWith("one", "completed");
    f.sources[1].onended(); expect(notify).toHaveBeenCalledWith("one", "completed");
    await player.prepare("two"); player.enqueue("two", new Int16Array(10), 8000, 1);
    player.stop("one"); expect(f.sources[2].stop).not.toHaveBeenCalled();
    player.stop("two"); expect(f.sources[2].stop).toHaveBeenCalledOnce(); player.dispose();
  });
  it("reports failed audio resume and ignores a late resume after its job was stopped", async () => {
    const f = audio(), notify = vi.fn(); f.context.state = "suspended";
    f.context.resume.mockRejectedValueOnce(Error("device unavailable"));
    const player = createChatSpeechPlayer(notify, f.make);
    expect(await player.prepare("one")).toBe(false); expect(notify).toHaveBeenCalledWith("one", "failed");
    let resume!: () => void; f.context.resume.mockImplementationOnce(() => new Promise(resolve => { resume = resolve; }));
    const pending = player.prepare("two"); player.stop("two"); f.context.state = "running"; resume();
    expect(await pending).toBe(false); expect(player.enqueue("two", new Int16Array(8), 8000, 1)).toBe(false);
    expect(f.sources).toHaveLength(0); player.dispose();
  });
});
