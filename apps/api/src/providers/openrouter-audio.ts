import { aggregateSegmentConfidence, parseWhisperSegments } from "./asr-stream.js";
import { ProviderHttpError } from "./timeout.js";
import type { AsrProvider, ProviderSetOptions } from "./types.js";

/**
 * OpenRouter audio transcription (Whisper) as a real-speech ASR slice.
 * Endpoint/model verified live 2026-12-13 against the demo deployment key:
 * POST https://openrouter.ai/api/v1/audio/transcriptions with model
 * openai/whisper-large-v3-turbo returns { text } for multipart audio.
 * This replaces the silent demo-fixture transcript on the recorder tier:
 * spoken words from the phone are transcribed for real (consent-gated by
 * the /v1/asr route like every provider route).
 */
export const OPENROUTER_ASR = {
  baseUrl: "https://openrouter.ai/api/v1/audio/transcriptions",
  model: "openai/whisper-large-v3-turbo",
} as const;

/** Env override for the transcription model slug (SANCHO_OPENROUTER_ASR_MODEL). */
export function openRouterAsrModelFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const v = (env.SANCHO_OPENROUTER_ASR_MODEL ?? "").trim();
  return v.length > 0 ? v : OPENROUTER_ASR.model;
}

function detectMime(bytes: Uint8Array): { readonly mime: string; readonly ext: string } {
  if (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return { mime: "audio/wav", ext: "wav" };
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { mime: "audio/webm", ext: "webm" };
  }
  if (bytes.length >= 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    return { mime: "audio/ogg", ext: "ogg" };
  }
  if (bytes.length >= 3 && ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0))) {
    return { mime: "audio/mpeg", ext: "mp3" };
  }
  if (bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return { mime: "audio/mp4", ext: "m4a" };
  }
  return { mime: "audio/webm", ext: "webm" };
}

export interface OpenRouterAsrOptions {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly model?: string;
}

/** One OpenRouter transcription. Throws ProviderHttpError on non-2xx / bad body. */
export function createOpenRouterAsrProvider(options: OpenRouterAsrOptions): AsrProvider {
  const base = options.baseUrl ?? OPENROUTER_ASR.baseUrl;
  const model = options.model ?? openRouterAsrModelFromEnv();
  const send = options.fetch ?? globalThis.fetch;
  return {
    async transcribe(call) {
      const { mime, ext } = detectMime(call.audio);
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(call.audio)], { type: mime }), `take.${ext}`);
      form.append("model", model);
      // X10: ask for segment detail so confidence/language can ride the batch result. Replies that carry
      // only `text` (the pre-X10 shape) still parse — segments are added only when actually supplied.
      form.append("response_format", "verbose_json");
      form.append("timestamp_granularities[]", "segment");
      const lang = call.languageTag.split("-")[0]?.toLowerCase();
      if (lang && /^[a-z]{2,3}$/.test(lang)) form.append("language", lang);
      const response = await send(base, {
        method: "POST",
        headers: { Authorization: `Bearer ${options.apiKey}` },
        body: form,
        signal: call.signal,
      });
      if (!response.ok) throw new ProviderHttpError(response.status);
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new ProviderHttpError(502);
      }
      const record = data as { readonly text?: unknown; readonly segments?: unknown; readonly language?: unknown } | null;
      const text = record?.text;
      if (typeof text !== "string") throw new ProviderHttpError(502);
      const segments = parseWhisperSegments(record?.segments);
      const confidence = segments === undefined ? null : aggregateSegmentConfidence(segments);
      // Whisper verbose replies name the language in full ("english") or as a code; only a code-shaped
      // value is a language tag we can honestly forward.
      const languageTag =
        typeof record?.language === "string" && /^[a-z]{2,3}(-[A-Za-z]{2,8})*$/i.test(record.language.trim())
          ? record.language.trim()
          : undefined;
      return {
        provider: "openrouter",
        model,
        transcript: text.trim(),
        ...(confidence === null ? {} : { confidence }),
        ...(languageTag === undefined ? {} : { languageTag }),
        ...(segments === undefined ? {} : { segments }),
      };
    },
  };
}

/** ASR slice containing only OpenRouter transcription, undefined when no key is present. */
export function createOpenRouterAsrProviderSet(options: OpenRouterAsrOptions): ProviderSetOptions | undefined {
  if (!options.apiKey || options.apiKey.trim().length === 0) return undefined;
  return { asr: createOpenRouterAsrProvider(options) };
}
