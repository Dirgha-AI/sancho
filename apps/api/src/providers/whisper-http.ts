import { aggregateSegmentConfidence, parseWhisperSegments } from "./asr-stream.js";
import { ProviderHttpError } from "./timeout.js";
import type { AsrProvider } from "./types.js";

export const WHISPER_MODEL = "whisper-1";

export interface WhisperOptions {
  readonly apiKey: string;
  readonly apiUrl: string;
  readonly fetch: typeof fetch;
}

function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ProviderHttpError(502);
  return value as Record<string, unknown>;
}

/** OpenAI-compatible multipart ASR. The key appears only in the Authorization header. */
export function createWhisperAsrProvider(options: WhisperOptions): AsrProvider {
  return {
    async transcribe(call) {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(call.audio)], { type: "audio/wav" }), "audio.wav");
      form.append("model", WHISPER_MODEL);
      form.append("response_format", "json");
      form.append("language", call.languageTag.split("-")[0] ?? call.languageTag);
      const headers = new Headers();
      headers.set("Authorization", `Bearer ${options.apiKey}`);
      const response = await options.fetch(options.apiUrl, { method: "POST", headers, body: form, signal: call.signal });
      if (!response.ok) throw new ProviderHttpError(response.status);
      let json: unknown;
      try {
        json = (await response.json()) as unknown;
      } catch {
        throw new ProviderHttpError(502);
      }
      const reply = expectRecord(json);
      if (typeof reply.transcript !== "string") throw new ProviderHttpError(502);
      // X10: the custom endpoint contract is unchanged (`transcript` stays required); segment detail and a
      // detected language are forwarded only when the reply actually carries them.
      const segments = parseWhisperSegments(reply.segments);
      const confidence = segments === undefined ? null : aggregateSegmentConfidence(segments);
      const languageTag =
        typeof reply.language === "string" && reply.language.trim().length > 0 ? reply.language.trim() : undefined;
      return {
        provider: "whisper",
        model: WHISPER_MODEL,
        transcript: reply.transcript,
        ...(confidence === null ? {} : { confidence }),
        ...(languageTag === undefined ? {} : { languageTag }),
        ...(segments === undefined ? {} : { segments }),
      };
    },
  };
}
