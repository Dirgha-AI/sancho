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

export interface AsrProvider {
  transcribe(call: ProviderCall & { readonly audio: Uint8Array; readonly fixtureId?: string }): Promise<
    ProviderMeta & { readonly transcript: string }
  >;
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
