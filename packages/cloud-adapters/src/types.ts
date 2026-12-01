/**
 * Provider-portable interfaces. A caller depends on these ports, never on a cloud
 * SDK, so swapping `CLOUD_PROVIDER` cannot change what governance decides.
 *
 * Two invariants are baked into the types rather than left to a convention:
 * - OCR output is always an unconfirmed candidate (`confirmed: false`), never a fact.
 * - Every adapter names its `provider`, so a response can be attributed honestly.
 */

export const PROVIDER_NAMES = ["gcp", "local", "aws", "azure", "onprem"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export interface TranscriptSpan {
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface AsrInput {
  readonly pcmBase64: string;
  readonly languageTag: string;
}

export interface AsrAdapter {
  readonly provider: ProviderName;
  transcribe(input: AsrInput): Promise<TranscriptSpan>;
}

export interface VoiceSessionInput {
  readonly caseId: string;
  readonly languageTag: string;
}

export interface VoiceSessionHandle {
  readonly provider: ProviderName;
  readonly transport: "webrtc" | "websocket" | "local";
  readonly model: string;
}

export interface VoiceSessionAdapter {
  readonly provider: ProviderName;
  open(input: VoiceSessionInput): Promise<VoiceSessionHandle>;
}

/** A medicine-strip reading. Always unconfirmed: a clinician confirms it later. */
export interface OcrCandidate {
  readonly text: string;
  readonly confirmed: false;
  readonly source: "ocr_candidate";
}

export interface VisionOcrAdapter {
  readonly provider: ProviderName;
  readStrip(imageBase64: string): Promise<readonly OcrCandidate[]>;
}

export interface StorageAdapter {
  readonly provider: ProviderName;
  put(key: string, value: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
}

export interface Adapters {
  readonly provider: ProviderName;
  readonly asr: AsrAdapter;
  readonly voice: VoiceSessionAdapter;
  readonly vision: VisionOcrAdapter;
  readonly storage: StorageAdapter;
}
