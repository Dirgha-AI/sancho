import { ProviderHttpError } from "./timeout.js";
import type { ChatProvider } from "./types.js";

/** Nebius Token Factory chat completions (OpenAI-compatible).
 *
 * Verified 2026-12-13 from the project's own Firecrawl scrape of
 * https://docs.tokenfactory.nebius.com/quickstart: the docs set
 * `base_url="https://api.tokenfactory.nebius.com/v1/"` and show a curl to
 * `https://api.tokenfactory.nebius.com/v1/chat/completions` with
 * `Authorization: Bearer $NEBIUS_API_KEY`. The Sancho server reads the token
 * from its own env name, NEBIUS_API_TOKEN (see config.ts/server.ts), and
 * passes it in here as `apiKey`; it is only ever sent in the Authorization
 * header, never in the URL or body.
 *
 * `baseUrl` mirrors the OpenRouter provider: the full chat-completions
 * endpoint by default. A bare API base (`https://api.tokenfactory.nebius.com/v1`,
 * as in the docs' SDK examples) is also accepted and normalised by appending
 * `/chat/completions`.
 */
export const NEBIUS_CHAT = {
  baseUrl: "https://api.tokenfactory.nebius.com/v1/chat/completions",
  model: "meta-llama/Meta-Llama-3.1-70B-Instruct",
} as const;

const MIN_MAX_TOKENS = 1536;

const SYSTEM_PROMPT = [
  "You are Sancho, a calm voice companion for a patient in India who may not read well. You are NOT the patient. Write the assistant reply only.",
  "Use everything the patient already said in this conversation: remember their symptoms, when it started, severity, medicines taken and allergies mentioned, and refer back to those specifics. Never ask again what they already answered.",
  "Reply in the exact language and script the patient used.",
  "Never diagnose. Never prescribe. Never name a medicine or a dose.",
  "Acknowledge what they just said first, then ask at most one short question about the one missing detail that helps the doctor most (onset, severity, other symptoms, medicine taken, or allergies). Vary the question; do not reuse a generic opener.",
  "If the patient reports chest pain, breathlessness, fainting, or heavy bleeding, tell them to call 112 now.",
  "Under 45 words. Warm, plain, no jargon, no markdown.",
].join(" ");

const EMERGENCY =
  /chest pain|trouble breathing|shortness of breath|breathless|faint|heavy bleeding|bleeding heavily|साँस|सांस|सीने|बेहोश|भारी रक्तस्राव|seene mein dard|ألم في الصدر/i;

const EMERGENCY_REPLY = {
  hi: "यह गंभीर लक्षण हो सकता है। कृपया तुरंत 112 पर कॉल करें या नज़दीकी अस्पताल जाएँ।",
  en: "This could be serious. Please call 112 or go to the nearest hospital now.",
} as const;

/** Env override for the Nebius chat model slug (SANCHO_NEBIUS_MODEL). Blank/unset gives the default model. */
export function nebiusModelFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const v = (env.SANCHO_NEBIUS_MODEL ?? "").trim();
  return v.length > 0 ? v : NEBIUS_CHAT.model;
}

/** Normalises a caller-supplied base to the full chat-completions endpoint. */
function resolveNebiusEndpoint(baseUrl?: string): string {
  const trimmed = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (trimmed.length === 0) return NEBIUS_CHAT.baseUrl;
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  return `${trimmed}/chat/completions`;
}

export interface NebiusChatOptions {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly model?: string;
}

/**
 * One chat completion through Nebius Token Factory. Returns assistant text only.
 *
 * Strict on purpose: a non-2xx answer throws `ProviderHttpError(status)` and
 * empty/missing content throws `ProviderHttpError(502)`. There is no internal
 * demo fallback here — in demo mode the `/v1/chat` route owns the single
 * retry-then-scripted-fallback recovery (see routes/providers.ts), so jury
 * chat never fails on a transient upstream 502. The caller-supplied signal
 * (the route's timeout) is passed through to fetch unchanged.
 */
export function createNebiusChatProvider(options: NebiusChatOptions): ChatProvider {
  const endpoint = resolveNebiusEndpoint(options.baseUrl);
  const modelOption = (options.model ?? "").trim();
  const model = modelOption.length > 0 ? modelOption : nebiusModelFromEnv();

  const chat: ChatProvider["chat"] = async (input) => {
    const lastUser = [...input.messages].reverse().find((message) => message.role === "user");
    const said = lastUser?.content ?? "";
    const lang = input.languageTag?.toLowerCase();
    const isHindi =
      lang === "hi" ||
      lang === "hi-latn" ||
      (lang?.startsWith("hi-") ?? false) ||
      /[\u0900-\u097F]/.test(said);

    // Red-flag routing stays deterministic and never depends on upstream model latency.
    if (EMERGENCY.test(said)) {
      return {
        provider: "deterministic-safety",
        model: "red-flag-rule-v1",
        text: isHindi ? EMERGENCY_REPLY.hi : EMERGENCY_REPLY.en,
      };
    }

    const hasSystem = input.messages.some((message) => message.role === "system");
    // Explicit language lock (mirrors openrouter.ts): name the reply language
    // from the selected UI language instead of relying on the generic line.
    const replyLanguage =
      lang === "hi-latn"
        ? "Reply in Hinglish (Hindi written in Latin script)."
        : isHindi
          ? "Reply in Hindi using Devanagari script."
          : (lang?.startsWith("en") ?? false)
            ? "Reply in English using Latin script."
            : lang
              ? `Reply in the language with BCP47 tag ${lang}, using that language's native script.`
              : "Reply in the exact language and script the patient used.";
    const messages = hasSystem
      ? input.messages
      : [{ role: "system", content: `${SYSTEM_PROMPT} ${replyLanguage}` }, ...input.messages];
    // Mirror the OpenRouter floor: at least 1536 completion tokens by default.
    const maxTokens =
      typeof input.maxTokens === "number" && Number.isFinite(input.maxTokens)
        ? Math.max(input.maxTokens, MIN_MAX_TOKENS)
        : MIN_MAX_TOKENS;

    const send = options.fetch ?? globalThis.fetch;
    const response = await send(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: input.temperature ?? 0.3,
        max_tokens: maxTokens,
        stream: false,
      }),
      signal: input.signal,
    });
    if (!response.ok) {
      throw new ProviderHttpError(response.status);
    }

    let data: unknown;
    try {
      data = (await response.json()) as unknown;
    } catch {
      throw new ProviderHttpError(502);
    }

    const choices = (data as { readonly choices?: readonly unknown[] })?.choices;
    const first = Array.isArray(choices) ? choices[0] : undefined;
    const message =
      first && typeof first === "object" && first !== null
        ? (first as { readonly message?: unknown }).message
        : undefined;
    const content =
      message && typeof message === "object" && message !== null
        ? (message as { readonly content?: unknown }).content
        : undefined;
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new ProviderHttpError(502);
    }
    return { provider: "nebius", model, text: content.trim() };
  };
  return { chat };
}

/** A provider-options slice containing only chat, undefined when no key is present. */
export function createNebiusProviderSet(
  input: NebiusChatOptions,
): { readonly chat: ChatProvider } | undefined {
  if (!input.apiKey || input.apiKey.trim().length === 0) return undefined;
  return { chat: createNebiusChatProvider(input) };
}
