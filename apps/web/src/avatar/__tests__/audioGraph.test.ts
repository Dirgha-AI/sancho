import { describe, expect, it, vi } from "vitest";
import { getFollowGraph } from "../audioGraph";
import { createMouthDriver } from "../mouthDriver";

describe("avatar audio graph", () => {
  it("caches a graph and preserves the destination connection", () => {
    const element = {} as HTMLMediaElement;
    const destination = {} as AudioNode;
    const source = { connect: vi.fn() } as unknown as MediaElementAudioSourceNode;
    const graph = { context: { destination } as AudioContext, source, analyser: {} as AnalyserNode };
    const create = vi.fn(() => graph);
    expect(getFollowGraph(element, create)).toBe(graph);
    expect(getFollowGraph(element, create)).toBe(graph);
    expect(create).toHaveBeenCalledOnce();
    expect(source.connect).toHaveBeenCalledWith(destination);
  });

  it("falls back when the adapter rejects", async () => {
    const source = { connect: vi.fn() };
    const analyser = { fftSize: 32, getFloatTimeDomainData: vi.fn() };
    vi.stubGlobal("AudioContext", class {
      destination = {};
      createMediaElementSource() { return source; }
      createAnalyser() { return analyser; }
    });
    const element = {} as HTMLMediaElement;
    const driver = await createMouthDriver(element, async () => { throw new Error("synthetic failure"); });
    expect(driver.source).toBe("amplitude");
    vi.unstubAllGlobals();
  });
});
