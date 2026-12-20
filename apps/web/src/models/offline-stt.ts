import type { Provenance } from "@sancho/core";
import {
  installedLanguageCoverage,
  readVerifiedSpeechPackBytes,
  type SpeechPack,
  type SpeechPackStore,
} from "./speech-packs";

/**
 * Guarded on-device STT provider boundary.
 *
 * The provider is honest about availability: transcription only runs when the
 * speech pack is installed with verified bytes AND a local runtime adapter is
 * supplied. No network fallback and no silent English fallback are performed.
 */

export type OfflineSttFailure =
  | "model_unavailable"
  | "runtime_unavailable"
  | "unsupported_language"
  | "empty_audio"
  | "empty_transcript"
  | "low_confidence"
  | "aborted"
  | "failed";

export interface OfflineSttAdapterInput {
  readonly audio: Uint8Array;
  readonly languageTag: string;
  readonly signal?: AbortSignal;
}

export interface OfflineSttAdapterOutput {
  readonly text: string;
  readonly confidence: number;
  readonly language: string;
}

/** Injectable local adapter (fake in tests; optional on-device runtime in production). */
export interface OfflineSttAdapter {
  readonly id: string;
  transcribe(input: OfflineSttAdapterInput): Promise<OfflineSttAdapterOutput>;
}

export interface OfflineSttInput {
  readonly audio: Uint8Array;
  readonly languageTag: string;
  readonly consentId: string;
  readonly signal?: AbortSignal;
}

export interface OfflineSttValue {
  readonly text: string;
  readonly confidence: number;
  readonly language: string;
  readonly provider: string;
  readonly model: string;
  readonly provenance: Provenance;
}

export type OfflineSttResult = { readonly ok: true; readonly value: OfflineSttValue } | { readonly ok: false; readonly reason: OfflineSttFailure };

export interface OfflineSttProvider {
  readonly id: string;
  readonly available: boolean;
  /** Languages covered by this provider's installed, verified pack only. */
  readonly languages: readonly string[];
  transcribe(input: OfflineSttInput): Promise<OfflineSttResult>;
}

function languageCovered(pack: SpeechPack, languageTag: string): boolean {
  const tag = languageTag.trim().toLowerCase();
  const base = tag.split("-")[0] ?? tag;
  return pack.languages.some((language) => {
    const candidate = language.trim().toLowerCase();
    return candidate === tag || candidate === base;
  });
}

function provenance(provider: string, model: string, language: string, consentId: string): Provenance {
  return {
    provider,
    model,
    language,
    consentId,
    timestamp: new Date().toISOString(),
    retentionNote: "Processed on this device; audio is not sent to a provider.",
  };
}

function unavailableProvider(id: string, reason: OfflineSttFailure): OfflineSttProvider {
  return {
    id,
    available: false,
    languages: [],
    async transcribe() {
      return { ok: false, reason };
    },
  };
}

export interface CreateOfflineSttProviderOptions {
  readonly pack: SpeechPack;
  readonly store: SpeechPackStore;
  readonly adapter?: OfflineSttAdapter;
  /** Below this confidence the transcript fails closed instead of being treated as text. */
  readonly minConfidence?: number;
}

export async function createGuardedOfflineSttProvider(options: CreateOfflineSttProviderOptions): Promise<OfflineSttProvider> {
  const minConfidence = options.minConfidence ?? 0.5;
  if (!Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1) throw new Error("minConfidence must be between 0 and 1");
  const { pack, store, adapter } = options;
  const id = `offline-stt:${pack.id}`;

  const verified = await readVerifiedSpeechPackBytes(pack, store);
  if (!verified) return unavailableProvider(id, "model_unavailable");
  if (!adapter) return unavailableProvider(id, "runtime_unavailable");

  return {
    id,
    available: true,
    languages: [...pack.languages],
    async transcribe(input: OfflineSttInput): Promise<OfflineSttResult> {
      if (input.signal?.aborted) return { ok: false, reason: "aborted" };
      if (input.audio.byteLength === 0) return { ok: false, reason: "empty_audio" };
      if (!languageCovered(pack, input.languageTag)) return { ok: false, reason: "unsupported_language" };

      let output: OfflineSttAdapterOutput;
      try {
        output = await adapter.transcribe({
          audio: input.audio,
          languageTag: input.languageTag,
          ...(input.signal ? { signal: input.signal } : {}),
        });
      } catch {
        return { ok: false, reason: input.signal?.aborted ? "aborted" : "failed" };
      }
      if (input.signal?.aborted) return { ok: false, reason: "aborted" };
      if (!Number.isFinite(output.confidence) || output.confidence < 0 || output.confidence > 1) return { ok: false, reason: "failed" };
      const text = output.text.trim();
      if (text.length === 0) return { ok: false, reason: "empty_transcript" };
      if (output.confidence < minConfidence) return { ok: false, reason: "low_confidence" };
      const language = output.language.trim().length > 0 ? output.language.trim() : input.languageTag;
      return {
        ok: true,
        value: {
          text,
          confidence: output.confidence,
          language,
          provider: adapter.id,
          model: pack.modelId,
          provenance: provenance(adapter.id, pack.modelId, language, input.consentId),
        },
      };
    },
  };
}

/** Convenience wrapper: honest installed-language list for a manifest + local store. */
export function offlineSttLanguageCoverage(
  manifest: readonly SpeechPack[],
  store: SpeechPackStore,
): Promise<readonly string[]> {
  return installedLanguageCoverage(manifest, store);
}
