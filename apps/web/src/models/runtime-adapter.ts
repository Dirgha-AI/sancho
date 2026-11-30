import type { ModelPack } from "./registry";
import type { LocalTranscriptionProvider } from "./provider";

/** Guarded seam for a future optional runtime. No inference dependency or weights are present in this build. */
export function createRuntimeProvider(_pack: ModelPack): LocalTranscriptionProvider {
  throw new Error("Local ASR runtime is not installed; record-only fallback remains active");
}
