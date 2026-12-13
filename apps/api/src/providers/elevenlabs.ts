import { ProviderHttpError } from "./timeout.js";
import type { ProviderSetOptions, TtsProvider } from "./types.js";

/**
 * ElevenLabs text-to-speech as the real server voice.
 * POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}
 * with header xi-api-key returns MP3 audio bytes. In demo mode this slice
 * is merged after the demo fixture, so replies are audible even when the
 * phone's own speech engine has no usable voice (the demo fixture itself
 * is a 9-byte placeholder that can never be heard).
 * Activation is env-gated: ELEVENLABS_API_KEY (secret, server env only),
 * ELEVENLABS_VOICE_ID (defaults to the documented Rachel voice),
 * ELEVENLABS_MODEL (defaults to eleven_multilingual_v2, en+hi capable).
 * Per-role voices: "agent" (and unset) uses options.voiceId ??
 * ELEVENLABS_VOICE_ID ?? Rachel; "kamala" uses
 * ELEVENLABS_VOICE_ID_KAMALA ?? the stock Sarah voice.
 */
const DEFAULT_VOICE_ID = "21m00Tcm4TlvDq8ikWAM";
const DEFAULT_KAMALA_VOICE_ID = "EXAVITQu4vr4xnSDxMaL";
const DEFAULT_MODEL = "eleven_multilingual_v2";
const MAX_INPUT_CHARS = 2500;

function envValue(env: Readonly<Record<string, string | undefined>>, name: string): string {
  return (env[name] ?? "").trim();
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export interface ElevenLabsOptions {
  readonly apiKey?: string;
  readonly voiceId?: string;
  readonly model?: string;
  readonly fetch?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** One ElevenLabs synthesis. Throws ProviderHttpError on non-2xx / empty audio. */
export function createElevenLabsTtsProvider(options: ElevenLabsOptions): TtsProvider {
  const env = options.env ?? process.env;
  const apiKey = options.apiKey ?? envValue(env, "ELEVENLABS_API_KEY");
  const agentVoiceId = options.voiceId ?? (envValue(env, "ELEVENLABS_VOICE_ID") || DEFAULT_VOICE_ID);
  const kamalaVoiceId = envValue(env, "ELEVENLABS_VOICE_ID_KAMALA") || DEFAULT_KAMALA_VOICE_ID;
  const model = options.model ?? (envValue(env, "ELEVENLABS_MODEL") || DEFAULT_MODEL);
  const send = options.fetch ?? globalThis.fetch;
  return {
    async speak(call) {
      const voiceId = call.voice === "kamala" ? kamalaVoiceId : agentVoiceId;
      const text = call.text.slice(0, MAX_INPUT_CHARS);
      const response = await send(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: model,
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
        signal: call.signal,
      });
      if (!response.ok) throw new ProviderHttpError(response.status);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0) throw new ProviderHttpError(502);
      return { provider: "elevenlabs", model, audioBase64: toBase64(bytes) };
    },
  };
}

/** TTS slice containing only ElevenLabs, undefined when no key is configured. */
export function createElevenLabsProviderSet(options: ElevenLabsOptions = {}): ProviderSetOptions | undefined {
  const env = options.env ?? process.env;
  const apiKey = options.apiKey ?? envValue(env, "ELEVENLABS_API_KEY");
  if (!apiKey) return undefined;
  return { tts: createElevenLabsTtsProvider({ ...options, apiKey }) };
}
