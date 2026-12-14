import { z } from "zod";
import { ProviderHttpError } from "./timeout.js";
import type { AsrProvider } from "./types.js";

/**
 * Wispr Flow REST transcription adapter.
 *
 * Flow is a hosted service with no SDK: the documented REST endpoint accepts
 * base64 16 kHz WAV and answers with a transcript. This adapter is the only
 * place in the codebase that knows the request shape. The gateway reaches it
 * through the same `AsrProvider` port as the fixture adapter, so callers never
 * depend on a vendor shape.
 *
 * Docs: https://api-docs.wisprflow.ai/rest_api_transcribe
 */
export const WISPRFLOW_ENDPOINTS = {
  baseUrl: "https://platform-api.wisprflow.ai",
  transcribePath: "/api/v1/dash/api",
  model: "flow-rest-v1",
} as const;

const FlowResponse = z.object({
  text: z.string(),
  detected_language: z.string().optional(),
});

export interface WisprFlowOptions {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  /** Override for a proxy or the enterprise endpoint. No path, query or credentials. */
  readonly apiUrl?: string;
}

const PROVIDER = "wisprflow";

/** Flow takes ISO 639-1. A script tag is dropped, so `hi-Latn` is sent as `hi`. */
function iso6391(languageTag: string): string {
  const base = languageTag.toLowerCase().split("-")[0] ?? "";
  return /^[a-z]{2}$/.test(base) ? base : "en";
}

function transcribeUrl(apiUrl: string | undefined): string {
  const configured = (apiUrl ?? "").trim();
  return configured.length > 0 ? configured : `${WISPRFLOW_ENDPOINTS.baseUrl}${WISPRFLOW_ENDPOINTS.transcribePath}`;
}

/**
 * The dictionary carries only synthetic demo vocabulary. It is context for
 * spelling, never clinical instruction, and no patient data is sent beyond the
 * audio the caller already consented to process.
 */
const DICTIONARY = ["Sancho", "ORS", "Hinglish", "Devanagari"] as const;

export function createWisprFlowAsrProvider(options: WisprFlowOptions): AsrProvider {
  const url = transcribeUrl(options.apiUrl);

  return {
    async transcribe(call) {
      const language = iso6391(call.languageTag);
      const response = await options.fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          audio: Buffer.from(call.audio).toString("base64"),
          language: [language],
          context: {
            app: { name: "Sancho Voice Clinic", type: "other" },
            dictionary_context: [...DICTIONARY],
          },
        }),
        signal: call.signal,
      });

      if (!response.ok) {
        throw new ProviderHttpError(response.status);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ProviderHttpError(502);
      }
      const parsed = FlowResponse.safeParse(payload);
      if (!parsed.success) {
        throw new ProviderHttpError(502);
      }
      return {
        provider: PROVIDER,
        model: WISPRFLOW_ENDPOINTS.model,
        transcript: parsed.data.text,
        ...(parsed.data.detected_language === undefined ? {} : { languageTag: parsed.data.detected_language }),
      };
    },
  };
}
