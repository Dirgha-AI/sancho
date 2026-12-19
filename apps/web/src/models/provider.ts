import type { Provenance } from "@sancho/core";
import { getModelPackState, MODEL_PACKS, type ModelPack } from "./registry";

export type LocalProviderFailure = "unsupported_language" | "record_only" | "model_unavailable" | "memory" | "network" | "failed";
export type LocalTranscriptionResult = { transcript: string; provenance: Provenance };
export interface LocalTranscriptionInput { audio: Uint8Array; languageTag: string; consentId: string; signal?: AbortSignal; }
export interface LocalTranscriptionProvider {
  readonly id: string;
  transcribe(input: LocalTranscriptionInput): Promise<{ ok: true; value: LocalTranscriptionResult } | { ok: false; reason: LocalProviderFailure }>;
}

function provenance(provider: string, model: string, language: string, consentId: string): Provenance {
  return { provider, model, language, consentId, timestamp: new Date().toISOString(), retentionNote: "Processed on this device; audio is not sent to a provider." };
}

/** Deterministic synthetic provider. It is the only executable local provider in DEMO_MODE. */
export const demoLocalProvider: LocalTranscriptionProvider = {
  id: "demo-local",
  async transcribe(input) {
    if (input.signal?.aborted) return { ok: false, reason: "failed" };
    return { ok: true, value: { transcript: "Demo local transcription; synthetic text for clinician review.", provenance: provenance("sancho-demo-local", "deterministic-fixture", input.languageTag, input.consentId) } };
  },
};

/**
 * Production boundary. The optional runtime and weights are intentionally not imported here.
 * A future adapter must supply verified weights, memory limits, language coverage and licence checks.
 */
export async function createGuardedLocalProvider(pack: ModelPack, storage?: Pick<Storage, "getItem" | "setItem">): Promise<LocalTranscriptionProvider> {
  const state = getModelPackState(pack.id, storage);
  if (state.state !== "installed" || !pack.weightsVerified || import.meta.env.VITE_LOCAL_ASR !== "true") return unavailableProvider("model_unavailable");
  try {
    const adapter = await import("./runtime-adapter");
    return adapter.createRuntimeProvider(pack);
  } catch (error) {
    const reason = error instanceof Error && /memory/i.test(error.message) ? "memory" : "failed";
    return unavailableProvider(reason);
  }
}

function unavailableProvider(reason: LocalProviderFailure): LocalTranscriptionProvider { return { id: "guarded-unavailable", async transcribe() { return { ok: false, reason }; } }; }
export function providerForLanguage(languageTag: string): ModelPack | undefined { const base = languageTag.split("-")[0] ?? languageTag; return MODEL_PACKS.find((pack) => pack.languages.includes(languageTag) || pack.languages.includes(base)); }

export {
  createGuardedOfflineSttProvider,
  offlineSttLanguageCoverage,
  type CreateOfflineSttProviderOptions,
  type OfflineSttAdapter,
  type OfflineSttFailure,
  type OfflineSttInput,
  type OfflineSttProvider,
  type OfflineSttResult,
  type OfflineSttValue,
} from "./offline-stt";
