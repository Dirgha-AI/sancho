import { getFollowGraph } from "./audioGraph";
import { amplitudeToMouth, mapHeadAudioViseme } from "./mouth";
import { createHeadAudioAdapter, type VisemeAdapter } from "./headaudioAdapter";
import type { MouthDriver, Viseme } from "./types";

export const HEADAUDIO_INIT_TIMEOUT_MS = 3000;

function silentDriver(source: "none" | "amplitude", analyser?: AnalyserNode): MouthDriver {
  let current: Viseme = "closed";
  const listeners = new Set<(viseme: Viseme) => void>();
  const samples = analyser ? new Float32Array(analyser.fftSize) : null;
  return {
    source,
    current: () => {
      if (analyser && samples) {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        current = amplitudeToMouth(Math.sqrt(sum / samples.length));
      }
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      listeners.clear();
    },
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error("HeadAudio initialization timed out")), timeoutMs);
    promise.then((value) => { globalThis.clearTimeout(timer); resolve(value); }, (error) => { globalThis.clearTimeout(timer); reject(error); });
  });
}

export async function createMouthDriver(
  element: HTMLMediaElement,
  adapterLoader: () => Promise<VisemeAdapter> = createHeadAudioAdapter,
): Promise<MouthDriver> {
  try {
    const graph = getFollowGraph(element);
    const adapter = await withTimeout(adapterLoader(), HEADAUDIO_INIT_TIMEOUT_MS);
    let current: Viseme = "rest";
    const listeners = new Set<(viseme: Viseme) => void>();
    const unsubscribe = adapter.onViseme((name) => {
      current = mapHeadAudioViseme(name);
      listeners.forEach((listener) => listener(current));
    });
    await withTimeout(adapter.connect(graph), HEADAUDIO_INIT_TIMEOUT_MS);
    return {
      source: "headaudio",
      current: () => current,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      dispose() { unsubscribe(); adapter.dispose(); listeners.clear(); },
    };
  } catch {
    try {
      return silentDriver("amplitude", getFollowGraph(element).analyser);
    } catch {
      return silentDriver("none");
    }
  }
}
