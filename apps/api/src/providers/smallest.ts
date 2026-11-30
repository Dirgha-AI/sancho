import { ProviderHttpError } from "./timeout.js";
import type { ProviderSetOptions, TtsProvider } from "./types.js";

/**
 * Smallest.ai Waves Lightning v3.1 Pro TTS adapter.
 * Low-latency Indic & English synthesis (Hindi, Hinglish, Tamil, English).
 */
export const SMALLEST_ENDPOINTS = {
  baseUrl: "https://waves-api.smallest.ai",
  ttsPath: "/api/v1/lightning/get_speech",
  ttsModel: "lightning_v3.1_pro",
  defaultVoice: "meher",
  sampleRate: 24000,
  outputFormat: "wav",
} as const;

export interface SmallestOptions {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly baseUrl?: string;
  readonly voiceId?: string;
}

const SMALLEST_PROVIDER = "smallest";

function mapSmallestLanguage(languageTag: string): string {
  const base = languageTag.toLowerCase().split("-")[0] ?? "en";
  if (base === "hi" || base === "ta" || base === "en" || base === "es" || base === "fr" || base === "ar") {
    return base;
  }
  return "en";
}

export function createSmallestTtsProvider(options: SmallestOptions): TtsProvider {
  const base = options.baseUrl ?? SMALLEST_ENDPOINTS.baseUrl;
  const voiceId = options.voiceId ?? SMALLEST_ENDPOINTS.defaultVoice;

  return {
    async speak(call) {
      const response = await options.fetch(`${base}${SMALLEST_ENDPOINTS.ttsPath}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
          Accept: "audio/wav",
        },
        body: JSON.stringify({
          text: call.text,
          voice_id: voiceId,
          model: SMALLEST_ENDPOINTS.ttsModel,
          language: mapSmallestLanguage(call.languageTag),
          sample_rate: SMALLEST_ENDPOINTS.sampleRate,
          output_format: SMALLEST_ENDPOINTS.outputFormat,
        }),
        signal: call.signal,
      });

      if (!response.ok) {
        throw new ProviderHttpError(response.status);
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const payload = (await response.json()) as unknown;
        if (
          typeof payload !== "object" ||
          payload === null ||
          Array.isArray(payload) ||
          typeof (payload as Record<string, unknown>).audio !== "string"
        ) {
          throw new ProviderHttpError(502);
        }
        return {
          provider: SMALLEST_PROVIDER,
          model: SMALLEST_ENDPOINTS.ttsModel,
          audioBase64: (payload as { audio: string }).audio,
        };
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0) {
        throw new ProviderHttpError(502);
      }
      return {
        provider: SMALLEST_PROVIDER,
        model: SMALLEST_ENDPOINTS.ttsModel,
        audioBase64: Buffer.from(bytes).toString("base64"),
      };
    },
  };
}

export function createSmallestProviderSet(
  options: Omit<SmallestOptions, "apiKey"> & { readonly apiKey?: string },
): ProviderSetOptions | undefined {
  const key = (options.apiKey ?? "").trim();
  if (key.length === 0) return undefined;
  return {
    tts: createSmallestTtsProvider({
      apiKey: key,
      fetch: options.fetch,
      baseUrl: options.baseUrl,
      voiceId: options.voiceId,
    }),
  };
}
