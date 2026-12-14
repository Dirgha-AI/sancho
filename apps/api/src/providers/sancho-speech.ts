import { aggregateSegmentConfidence, normalizeConfidence, parseAsrSegments } from "./asr-stream.js";
import { ProviderHttpError } from "./timeout.js";
import type { AsrProvider, TtsProvider } from "./types.js";

/**
 * Self-hosted CPU speech service adapter (`sancho-speech` FastAPI service:
 * Whisper-small ASR at `POST /v1/stt` and Piper TTS at `POST /v1/tts`).
 */
export const SANCHO_SPEECH_DEFAULTS = {
  provider: "sancho-speech",
  asrPath: "/v1/stt",
  ttsPath: "/v1/tts",
  asrModel: "whisper-small",
  ttsModel: "piper-hi-pratham",
} as const;

export interface SanchoSpeechOptions {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

export interface SanchoSpeechProviderSet {
  readonly asr: AsrProvider;
  readonly tts: TtsProvider;
}

function resolveBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  if (normalized.length === 0) {
    throw new Error("sancho-speech baseUrl must not be blank");
  }
  return normalized;
}

function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ProviderHttpError(502);
  }
  return value as Record<string, unknown>;
}

/**
 * Extracts the primary language subtag (e.g. `hi-Latn` -> `hi`, `hi-IN` -> `hi`)
 * while preserving bare codes such as `hi` or `en`.
 */
function normalizeLanguage(languageTag: string): string {
  const trimmed = languageTag.trim();
  const base = trimmed.split("-")[0] ?? "";
  return (base.length > 0 ? base : trimmed).toLowerCase();
}

function detectAudioFormat(audio: Uint8Array): { readonly filename: string; readonly mimeType: string } {
  if (
    audio.byteLength >= 12 &&
    audio[0] === 0x52 &&
    audio[1] === 0x49 &&
    audio[2] === 0x46 &&
    audio[3] === 0x46 &&
    audio[8] === 0x57 &&
    audio[9] === 0x41 &&
    audio[10] === 0x56 &&
    audio[11] === 0x45
  ) {
    return { filename: "audio.wav", mimeType: "audio/wav" };
  }
  if (audio.byteLength >= 4 && audio[0] === 0x1a && audio[1] === 0x45 && audio[2] === 0xdf && audio[3] === 0xa3) {
    return { filename: "audio.webm", mimeType: "audio/webm" };
  }
  if (audio.byteLength >= 4 && audio[0] === 0x4f && audio[1] === 0x67 && audio[2] === 0x67 && audio[3] === 0x53) {
    return { filename: "audio.ogg", mimeType: "audio/ogg" };
  }
  if (audio.byteLength >= 8 && audio[4] === 0x66 && audio[5] === 0x74 && audio[6] === 0x79 && audio[7] === 0x70) {
    return { filename: "audio.mp4", mimeType: "audio/mp4" };
  }
  return { filename: "audio.webm", mimeType: "audio/webm" };
}

/**
 * Creates a multipart ASR adapter targeting `POST {baseUrl}/v1/stt`.
 * Any `fixtureId` (such as `"demo-asr"`) is ignored so live microphone audio
 * always reaches Whisper when `sancho-speech` is active.
 */
export function createSanchoSpeechAsrProvider(options: SanchoSpeechOptions): AsrProvider {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const fetchImpl = options.fetch;

  return {
    async transcribe(call) {
      const format = detectAudioFormat(call.audio);
      const form = new FormData();
      form.append("audio", new Blob([new Uint8Array(call.audio)], { type: format.mimeType }), format.filename);
      form.append("language", normalizeLanguage(call.languageTag));
      form.append("final", "true");

      const send = fetchImpl ?? globalThis.fetch;
      const response = await send(`${baseUrl}${SANCHO_SPEECH_DEFAULTS.asrPath}`, {
        method: "POST",
        body: form,
        signal: call.signal,
      });
      if (!response.ok) {
        throw new ProviderHttpError(response.status);
      }

      let json: unknown;
      try {
        json = (await response.json()) as unknown;
      } catch {
        throw new ProviderHttpError(502);
      }
      const reply = expectRecord(json);
      if (typeof reply.text !== "string") {
        throw new ProviderHttpError(502);
      }

      // X10: forward detection detail only when the service actually sends it (`language` on every reply
      // today; `confidence`/`segments` when a service build provides them). Malformed scores drop to
      // absent, never to a guessed number.
      const segments = parseAsrSegments(reply.segments);
      const confidence =
        normalizeConfidence(reply.confidence) ?? (segments === undefined ? null : aggregateSegmentConfidence(segments));
      const languageTag =
        typeof reply.language === "string" && reply.language.trim().length > 0 ? reply.language.trim() : undefined;
      return {
        provider: SANCHO_SPEECH_DEFAULTS.provider,
        model: SANCHO_SPEECH_DEFAULTS.asrModel,
        transcript: reply.text,
        ...(confidence === null ? {} : { confidence }),
        ...(languageTag === undefined ? {} : { languageTag }),
        ...(segments === undefined ? {} : { segments }),
      };
    },
  };
}

/**
 * Creates a JSON-to-WAV TTS adapter targeting `POST {baseUrl}/v1/tts`.
 */
export function createSanchoSpeechTtsProvider(options: SanchoSpeechOptions): TtsProvider {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const fetchImpl = options.fetch;

  return {
    async speak(call) {
      const send = fetchImpl ?? globalThis.fetch;
      const response = await send(`${baseUrl}${SANCHO_SPEECH_DEFAULTS.ttsPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "audio/wav",
        },
        body: JSON.stringify({
          text: call.text,
          language: normalizeLanguage(call.languageTag),
        }),
        signal: call.signal,
      });
      if (!response.ok) {
        throw new ProviderHttpError(response.status);
      }

      const buf = await response.arrayBuffer();
      if (buf.byteLength === 0) {
        throw new ProviderHttpError(502);
      }

      return {
        provider: SANCHO_SPEECH_DEFAULTS.provider,
        model: SANCHO_SPEECH_DEFAULTS.ttsModel,
        audioBase64: Buffer.from(buf).toString("base64"),
      };
    },
  };
}

/**
 * Creates the `{ asr, tts }` provider slice for the `sancho-speech` service.
 */
export function createSanchoSpeechProviderSet(options: SanchoSpeechOptions): SanchoSpeechProviderSet {
  return {
    asr: createSanchoSpeechAsrProvider(options),
    tts: createSanchoSpeechTtsProvider(options),
  };
}
