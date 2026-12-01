/**
 * The local, deterministic implementation of every port. It needs no network and
 * no key, so `CLOUD_PROVIDER=local` (the default) runs the whole platform offline.
 *
 * It is deliberately a mock, not a pretend cloud: transcripts and medicine strips
 * come from fixtures, and it says so in its names.
 */

import type {
  Adapters,
  AsrAdapter,
  AsrInput,
  OcrCandidate,
  StorageAdapter,
  TranscriptSpan,
  VisionOcrAdapter,
  VoiceSessionAdapter,
  VoiceSessionHandle,
  VoiceSessionInput,
} from "./types.js";

const PROVIDER = "local" as const;

export interface LocalOptions {
  /** Deterministic transcript per language tag. Missing tags return an empty span. */
  readonly transcripts?: Readonly<Record<string, string>>;
  /** Deterministic medicine-strip reading. Every candidate stays unconfirmed. */
  readonly medicineStrip?: readonly string[];
}

export class LocalAsr implements AsrAdapter {
  readonly provider = PROVIDER;
  private readonly transcripts: Readonly<Record<string, string>>;

  constructor(transcripts: Readonly<Record<string, string>> = {}) {
    this.transcripts = transcripts;
  }

  transcribe(input: AsrInput): Promise<TranscriptSpan> {
    const text = this.transcripts[input.languageTag] ?? "";
    return Promise.resolve({ text, startOffset: 0, endOffset: text.length });
  }
}

export class LocalVoiceSession implements VoiceSessionAdapter {
  readonly provider = PROVIDER;

  open(_input: VoiceSessionInput): Promise<VoiceSessionHandle> {
    return Promise.resolve({ provider: PROVIDER, transport: "local", model: "local-scripted" });
  }
}

export class LocalVisionOcr implements VisionOcrAdapter {
  readonly provider = PROVIDER;
  private readonly strip: readonly string[];

  constructor(strip: readonly string[] = []) {
    this.strip = strip;
  }

  readStrip(_imageBase64: string): Promise<readonly OcrCandidate[]> {
    return Promise.resolve(
      this.strip.map((text) => ({ text, confirmed: false as const, source: "ocr_candidate" as const })),
    );
  }
}

export class LocalMemoryStorage implements StorageAdapter {
  readonly provider = PROVIDER;
  private readonly values = new Map<string, Uint8Array>();

  put(key: string, value: Uint8Array): Promise<void> {
    this.values.set(key, Uint8Array.from(value));
    return Promise.resolve();
  }

  get(key: string): Promise<Uint8Array | undefined> {
    const stored = this.values.get(key);
    return Promise.resolve(stored === undefined ? undefined : Uint8Array.from(stored));
  }
}

export function createLocalAdapters(options: LocalOptions = {}): Adapters {
  return {
    provider: PROVIDER,
    asr: new LocalAsr(options.transcripts),
    voice: new LocalVoiceSession(),
    vision: new LocalVisionOcr(options.medicineStrip),
    storage: new LocalMemoryStorage(),
  };
}
