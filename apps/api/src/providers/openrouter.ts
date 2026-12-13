import { createDemoChatProvider } from "./demo.js";
import { ProviderHttpError } from "./timeout.js";
import type { ChatProvider } from "./types.js";

/** UNVERIFIED. Endpoint, model name, and response shape come from OpenRouter's published docs.
 * Check the exact model slug and response format before the first live call with a key.
 */
export const OPENROUTER_CHAT = {
  baseUrl: "https://openrouter.ai/api/v1/chat/completions",
  model: "nvidia/nemotron-3.5-super-vl:free",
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

function isFallbackHttpStatus(status: number): boolean {
  return status === 402 || status === 404 || status === 429 || (status >= 500 && status < 600);
}

/** Env override for the chat model slug (e.g. SANCHO_OPENROUTER_MODEL=meta/muse-ember-1.1:free). */
export function openRouterModelFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const v = (env.SANCHO_OPENROUTER_MODEL ?? "").trim();
  return v.length > 0 ? v : OPENROUTER_CHAT.model;
}

export interface OpenRouterChatOptions {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly demoFallback?: boolean;
}

/** One chat completion through OpenRouter. Returns assistant text only, with deterministic red-flag protection and optional demo fallback. */
export function createOpenRouterChatProvider(options: OpenRouterChatOptions): ChatProvider {
  const base = options.baseUrl ?? OPENROUTER_CHAT.baseUrl;
  const model = options.model ?? openRouterModelFromEnv();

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

    const fallbackEnabled =
      options.demoFallback ?? ((process.env.DEMO_MODE ?? "").trim().toLowerCase() === "true");
    const hasSystem = input.messages.some((message) => message.role === "system");
    // Explicit language lock: the generic "exact language the patient used" line
    // does not anchor some models (gpt-4o-mini answered English prompts in
    // Hindi, live-probed 2026-12-13), so name the reply language from the
    // selected UI language (or the script of what was actually said).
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
    // Reasoning models exhaust 512 tokens thinking and reject `reasoning: { effort: "none" }` with 400,
    // so enforce at least 1536 completion tokens AND send `reasoning: { enabled: false }`
    // (live-verified 2026-12-13; same guard as nemotron.ts) so thinking cannot return empty content.
    // Muse Ember's mandatory reasoning eats most of a 1536 budget and
    // returns empty content; give reasoning-mandatory models more room.
    const tokenFloor = model.includes("muse-ember") ? 4096 : MIN_MAX_TOKENS;
    const maxTokens =
      typeof input.maxTokens === "number" && Number.isFinite(input.maxTokens)
        ? Math.max(input.maxTokens, tokenFloor)
        : tokenFloor;

    try {
      const response = await options.fetch(base, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
          "HTTP-Referer": "https://sancho.dirgha.ai",
          "X-Title": "Sancho",
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: input.temperature ?? 0.3,
          max_tokens: maxTokens,
          stream: false,
          // Muse Ember rejects disabled reasoning (400: mandatory on that
          // endpoint, live-probed 2026-12-13) — only send the guard where
          // the endpoint accepts it.
          ...(model.includes("muse-ember") ? {} : { reasoning: { enabled: false } }),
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
      return { provider: "openrouter", model, text: content.trim() };
    } catch (error: unknown) {
      if (!fallbackEnabled) {
        throw error;
      }
      if (error instanceof ProviderHttpError && !isFallbackHttpStatus(error.status)) {
        throw error;
      }
      return await createDemoChatProvider().chat(input);
    }
  };
  return { chat };
}

/** A provider-options slice containing only chat, undefined when no key is present. */
export function createOpenRouterProviderSet(
  input: OpenRouterChatOptions,
): { readonly chat: ChatProvider } | undefined {
  if (!input.apiKey || input.apiKey.trim().length === 0) return undefined;
  return { chat: createOpenRouterChatProvider(input) };
}
