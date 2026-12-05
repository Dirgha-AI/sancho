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
      // OpenAI-compatible Whisper and the local faster-whisper sidecar both return `text`.
      const text = typeof reply.text === "string" ? reply.text : reply.transcript;
      if (typeof text !== "string") throw new ProviderHttpError(502);
      return { provider: "whisper", model: WHISPER_MODEL, transcript: text };
    },
  };
}
