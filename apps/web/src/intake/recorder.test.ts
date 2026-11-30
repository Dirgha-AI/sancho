import { afterEach, describe, expect, it, vi } from "vitest";
import { startChunkedTake, type RecordingSegmentStore, type TakeSegment } from "./recorder";

class MemorySegments implements RecordingSegmentStore {
  readonly rows: TakeSegment[] = [];
  async put(_sessionId: string, segment: TakeSegment): Promise<void> { this.rows.push(segment); }
  async list(): Promise<readonly TakeSegment[]> { return [...this.rows].sort((left, right) => left.index - right.index); }
  async delete(): Promise<void> { this.rows.length = 0; }
}

class FakeMediaRecorder {
  static isTypeSupported(type: string): boolean { return type.includes("webm"); }
  static instances: FakeMediaRecorder[] = [];
  state = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private index = 0;
  private listeners = new Set<() => void>();
  constructor(_stream: MediaStream, _options: MediaRecorderOptions) { FakeMediaRecorder.instances.push(this); }
  start(timeslice: number): void {
    this.state = "recording";
    this.timer = setInterval(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array([this.index++ % 256])], { type: "audio/webm;codecs=opus" }) });
    }, timeslice);
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array([this.index++ % 256])], { type: "audio/webm;codecs=opus" }) });
    this.listeners.forEach((listener) => listener());
  }
  addEventListener(type: string, listener: () => void): void { if (type === "stop") this.listeners.add(listener); }
  dispatchEvent(event: Event): boolean { if (event.type === "stop") this.listeners.forEach((listener) => listener()); return true; }
}

function stream(): MediaStream {
  return { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeMediaRecorder.instances = [];
});

describe("chunked clinical recording", () => {
  it("flushes and preserves every time slice beyond sixty seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    const store = new MemorySegments();
    const onSegment = vi.fn();
    const session = await startChunkedTake(stream(), { onLevel: () => undefined, onRemaining: () => undefined, onSegment, maxDurationMs: 90_000, timesliceMs: 1000, segmentStore: store });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(store.rows.length).toBe(61);
    const stopping = session.stop();
    const take = await stopping;
    expect(take.durationMs).toBeGreaterThanOrEqual(60_000);
    expect(take.segments).toHaveLength(62);
    expect(take.bytes).toHaveLength(62);
    expect(onSegment).toHaveBeenCalledTimes(62);
    expect(await store.list()).toEqual([]);
    expect(session.stop()).toBe(stopping);
  });

  it("auto-stops a long capture without dropping the final chunk", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    const session = await startChunkedTake(stream(), { onLevel: () => undefined, onRemaining: () => undefined, maxDurationMs: 61_000, timesliceMs: 1000, segmentStore: new MemorySegments() });
    await vi.advanceTimersByTimeAsync(61_000);
    const take = await session.stop();
    expect(take.segments.length).toBeGreaterThanOrEqual(61);
    expect(take.durationMs).toBeGreaterThanOrEqual(60_000);
  });
});
