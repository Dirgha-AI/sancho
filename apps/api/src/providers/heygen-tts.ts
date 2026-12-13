import { ProviderHttpError } from "./timeout.js";
import type { ProviderSetOptions, TtsProvider } from "./types.js";

/**
 * HeyGen Voice Turbo text-to-speech via OpenRouter's audio speech endpoint
 * (free tier at time of wiring, 2026-12-13; base model id without any
 * ":free" suffix — the suffix 404s on the discovery endpoint).
 * POST https://openrouter.ai/api/v1/audio/speech {model, voice, input}
 * returns raw PCM16 bytes (mp3 is rejected by this provider, live-probed
 * 2026-12-13), wrapped here into a WAV container for browser playback.
 * This is the audible server voice for the demo:
 * the demo fixture TTS is a silent placeholder and phone engines vary.
 * Env: SANCHO_HEYGEN_TTS_VOICE (default "bram"), SANCHO_HEYGEN_TTS_MODEL
 * (default "heygen/heygen-voice-1-turbo"). ElevenLabs, when its key is
 * set, is merged after this slice and wins.
 * Per-role voices: "agent" (and unset) uses the configured voice above;
 * "kamala" uses the verified "nadine" enum voice.
 */
const DEFAULT_MODEL = "heygen/heygen-voice-1-turbo";
const DEFAULT_VOICE = "bram";
const KAMALA_VOICE = "nadine";
const MAX_INPUT_CHARS = 2500;

function envValue(env: Readonly<Record<string, string | undefined>>, name: string): string {
  return (env[name] ?? "").trim();
}

function wrapPcm16Wav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeAscii = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) header[off + i] = s.charCodeAt(i);
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  const wav = new Uint8Array(44 + pcm.byteLength);
  wav.set(header, 0);
  wav.set(pcm, 44);
  return wav;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export interface HeyGenTtsOptions {
  readonly apiKey?: string;
  readonly voice?: string;
  readonly model?: string;
  readonly fetch?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** One HeyGen synthesis. Throws ProviderHttpError on non-2xx / empty audio. */
export function createHeyGenTtsProvider(options: HeyGenTtsOptions): TtsProvider {
  const env = options.env ?? process.env;
  const apiKey = options.apiKey ?? "";
  const voice = options.voice ?? (envValue(env, "SANCHO_HEYGEN_TTS_VOICE") || DEFAULT_VOICE);
  const model = options.model ?? (envValue(env, "SANCHO_HEYGEN_TTS_MODEL") || DEFAULT_MODEL);
  const parsedRate = Number.parseInt(envValue(env, "SANCHO_HEYGEN_PCM_RATE"), 10);
  const pcmRate = Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 24000;
  const send = options.fetch ?? globalThis.fetch;
  return {
    async speak(call) {
      const effectiveVoice = call.voice === "kamala" ? KAMALA_VOICE : voice;
      const text = call.text.slice(0, MAX_INPUT_CHARS);
      const response = await send("https://openrouter.ai/api/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model, voice: effectiveVoice, input: text }),
        signal: call.signal,
      });
      if (!response.ok) throw new ProviderHttpError(response.status);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0) throw new ProviderHttpError(502);
      return { provider: "heygen", model, audioBase64: toBase64(wrapPcm16Wav(bytes, pcmRate)) };
    },
  };
}

/** TTS slice containing only HeyGen, undefined when no OpenRouter key is present. */
export function createHeyGenTtsProviderSet(options: HeyGenTtsOptions = {}): ProviderSetOptions | undefined {
  if (!options.apiKey || options.apiKey.trim().length === 0) return undefined;
  return { tts: createHeyGenTtsProvider(options) };
}
