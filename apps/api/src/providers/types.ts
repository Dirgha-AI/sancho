/** Who produced an output. Stored in provenance, never in logs with content. */
export interface ProviderMeta {
  readonly provider: string;
  readonly model: string;
}

export interface ProviderCall {
  readonly languageTag: string;
  readonly consentId: string;
  readonly signal: AbortSignal;
}

/** Raw model output for one fact. The gateway checks it before anything is stored. */
export interface RawCandidate {
  readonly key: string;
  readonly value: string;
  readonly span: string;
  readonly source: string;
}

/**
 * One ASR segment (X10). `confidence` is the provider's per-segment score in [0, 1], or `null` when the
 * provider emits none — absence is reported honestly, never replaced with an invented score. Timing is
 * integer milliseconds when the provider reports segment offsets.
 */
export interface AsrSegment {
  readonly text: string;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly confidence: number | null;
  readonly languageTag?: string;
}

/**
 * Batch ASR result (X10). The additive fields are present only when the provider actually supplied them, so
 * existing providers that return `{ provider, model, transcript }` keep working unchanged.
 */
export interface AsrTranscription extends ProviderMeta {
  readonly transcript: string;
  /** Aggregate confidence: the worst (minimum) segment score when segments exist. */
  readonly confidence?: number;
  readonly languageTag?: string;
  readonly segments?: readonly AsrSegment[];
}

/**
 * One streaming-ASR event (X10). `interim` events carry the transcript so far; `final` events carry one
 * finished utterance. `confidence` is `null` when the provider emits no score for that event (for example
 * Sarvam realtime partials/finals carry none — see providers/sarvam.ts). Every event repeats the provider
 * meta so a stream consumer never has to guess who answered.
 */
export interface AsrStreamEvent extends ProviderMeta {
  readonly kind: "interim" | "final";
  readonly text: string;
  readonly confidence: number | null;
  readonly languageTag?: string;
  readonly segment?: AsrSegment;
  /** All segments of a finished utterance (batch-fallback finals carry the provider's segment list here). */
  readonly segments?: readonly AsrSegment[];
  readonly utteranceIndex?: number;
}

export interface AsrProvider {
  transcribe(call: ProviderCall & { readonly audio: Uint8Array; readonly fixtureId?: string }): Promise<AsrTranscription>;
  /**
   * Optional streaming path (X10): interim transcripts as they arrive, then a final event per utterance.
   * Providers without it are served by the batch fallback in `asr-stream.ts` (one final event, no invented
   * interims), so the batch base64 path stays the fallback everywhere and never breaks.
   */
  readonly transcribeStream?: (
    call: ProviderCall & { readonly audio: Uint8Array; readonly fixtureId?: string },
  ) => AsyncIterable<AsrStreamEvent>;
}

export interface TranslateProvider {
  translate(call: ProviderCall & { readonly text: string; readonly targetTag: string; readonly fixtureId?: string }): Promise<
    ProviderMeta & { readonly text: string }
  >;
}

export interface TtsProvider {
  speak(
    call: ProviderCall & {
      readonly text: string;
      readonly fixtureId?: string;
      readonly voice?: "agent" | "kamala";
    },
  ): Promise<ProviderMeta & { readonly audioBase64: string }>;
}

export interface OcrProvider {
  read(call: ProviderCall & { readonly image: Uint8Array; readonly fixtureId?: string }): Promise<
    ProviderMeta & { readonly candidates: readonly string[] }
  >;
}

export interface ExtractProvider {
  extract(call: ProviderCall & { readonly transcript: string; readonly fixtureId?: string }): Promise<
    ProviderMeta & { readonly candidates: readonly RawCandidate[] }
  >;
}

export interface LidProvider {
  identify(call: ProviderCall & { readonly audio: Uint8Array; readonly fixtureId?: string }): Promise<
    ProviderMeta & { readonly languageTag: string }
  >;
}

export interface ChatProvider {
  chat(call: {
    readonly messages: readonly { readonly role: string; readonly content: string }[];
    readonly languageTag?: string;
    readonly signal: AbortSignal;
    readonly temperature?: number;
    readonly maxTokens?: number;
  }): Promise<ProviderMeta & { readonly text: string }>;
}

export interface ProviderSet {
  readonly asr: AsrProvider;
  readonly translate: TranslateProvider;
  readonly tts: TtsProvider;
  readonly ocr: OcrProvider;
  readonly extract: ExtractProvider;
  readonly lid: LidProvider;
  readonly chat?: ChatProvider;
}

export type ProviderSetOptions = Partial<ProviderSet>;
