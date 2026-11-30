import { ProviderHttpError } from "./timeout.js";
import type { ProviderCall, ProviderSetOptions, TtsProvider } from "./types.js";

/** UNVERIFIED. Endpoint, model name, voice IDs and response shape come from OpenRouter's published docs for
 * `heygen/heygen-voice-1-turbo`. The model page lists 10 default voices (nadine, tabitha, bram, gareth, noelle,
 * meredith, sabrina, lucian, weston, vincent) and returns raw audio bytes (PCM by default). Check every entry before
 * the first live call with an OpenRouter key; record any change in the report.
 */
export const HEYGEN_TTS = {
  baseUrl: "https://openrouter.ai/api/v1/audio/speech",
  model: "heygen/heygen-voice-1-turbo",
  voice: "nadine",
} as const;

export interface HeyGenOptions {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly baseUrl?: string;
}

/** One TTS call through HeyGen Voice Turbo. Returns base64-encoded PCM audio. */
export function createHeyGenTtsProvider(options: HeyGenOptions): TtsProvider {
  const base = options.baseUrl ?? HEYGEN_TTS.baseUrl;
  const speak = async (call: ProviderCall & { readonly text: string; readonly fixtureId?: string }): Promise<{ readonly provider: string; readonly model: string; readonly audioBase64: string }> => {
    const response = await options.fetch(base, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        model: HEYGEN_TTS.model,
        input: call.text,
        voice: HEYGEN_TTS.voice,
        response_format: "pcm",
      }),
    });
    if (!response.ok) {
      throw new ProviderHttpError(response.status);
    }
    const bytes = await response.arrayBuffer();
    const base64 = btoa(String.fromCharCode(...new Uint8Array(bytes)));
    return { provider: "heygen", model: HEYGEN_TTS.model, audioBase64: base64 };
  };
  return { speak };
}

/** A ProviderSetOptions slice containing only TTS, undefined when no HeyGen key is present. */
export function createHeyGenProviderSet(input: HeyGenOptions): ProviderSetOptions | undefined {
  if (!input.apiKey || input.apiKey.trim().length === 0) return undefined;
  return { tts: createHeyGenTtsProvider(input) };
}
