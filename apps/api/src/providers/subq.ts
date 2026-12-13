import { ProviderHttpError } from "./timeout.js";
import type { ChatProvider, ProviderSetOptions } from "./types.js";

/**
 * SubQ Savant chat via the SubQ API (OpenAI-compatible).
 * POST https://api.subq.ai/v1/chat/completions, model subq-savant-1.4,
 * Bearer SUBQ_API_KEY. Docs constraints honoured here: temperature is
 * fixed at 1 upstream (omitted), reasoning always runs (effort "low"),
 * and "none" reasoning_effort is rejected — never sent.
 * Activation is env-gated: SUBQ_API_KEY in the server env (+ optional
 * SANCHO_SUBQ_MODEL override). Merged after Nebius/OpenRouter chat so
 * SubQ wins whenever its key is set.
 */
export const SUBQ_CHAT = {
  baseUrl: "https://api.subq.ai/v1/chat/completions",
  model: "subq-savant-1.4",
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
  hi: "यह गंभीर लक्षण हो सकता है। कृपया तुरंत 112 पर कॉल करें या नज़दीकी अस्पताल जाएं।",
  en: "This could be serious. Please call 112 or go to the nearest hospital now.",
} as const;

/** Env override for the SubQ model slug (SANCHO_SUBQ_MODEL). */
export function subqModelFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const v = (env.SANCHO_SUBQ_MODEL ?? "").trim();
  return v.length > 0 ? v : SUBQ_CHAT.model;
}

export interface SubqChatOptions {
  readonly apiKey?: string;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** One SubQ chat completion. Strict: non-2xx/empty content throws ProviderHttpError. */
export function createSubqChatProvider(options: SubqChatOptions): ChatProvider {
  const env = options.env ?? process.env;
  const apiKey = options.apiKey ?? (env.SUBQ_API_KEY ?? "").trim();
  const base = options.baseUrl ?? SUBQ_CHAT.baseUrl;
  const model = options.model ?? subqModelFromEnv(env);
  const send = options.fetch ?? globalThis.fetch;
  const chat: ChatProvider["chat"] = async (input) => {
    const lastUser = [...input.messages].reverse().find((message) => message.role === "user");
    const said = lastUser?.content ?? "";
    const lang = input.languageTag?.toLowerCase();
    const isHindi =
      lang === "hi" ||
      lang === "hi-latn" ||
      (lang?.startsWith("hi-") ?? false) ||
      /[\u0900-\u097F]/.test(said);

    if (EMERGENCY.test(said)) {
      return {
        provider: "deterministic-safety",
        model: "red-flag-rule-v1",
        text: isHindi ? EMERGENCY_REPLY.hi : EMERGENCY_REPLY.en,
      };
    }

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
    const hasSystem = input.messages.some((message) => message.role === "system");
    const messages = hasSystem
      ? input.messages
      : [{ role: "system", content: `${SYSTEM_PROMPT} ${replyLanguage}` }, ...input.messages];
    const maxTokens =
      typeof input.maxTokens === "number" && Number.isFinite(input.maxTokens)
        ? Math.max(input.maxTokens, MIN_MAX_TOKENS)
        : MIN_MAX_TOKENS;

    const response = await send(base, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      // No temperature: SubQ fixes it at 1 upstream (other values 400).
      body: JSON.stringify({ model, messages, max_tokens: maxTokens, stream: false, reasoning_effort: "low" }),
      signal: input.signal,
    });
    if (!response.ok) throw new ProviderHttpError(response.status);
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new ProviderHttpError(502);
    }
    const choices = (data as { readonly choices?: readonly unknown[] } | null)?.choices;
    const first = Array.isArray(choices) ? choices[0] : undefined;
    const message =
      first && typeof first === "object"
        ? (first as { readonly message?: unknown }).message
        : undefined;
    const content =
      message && typeof message === "object"
        ? (message as { readonly content?: unknown }).content
        : undefined;
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new ProviderHttpError(502);
    }
    return { provider: "subq", model, text: content.trim() };
  };
  return { chat };
}

/** Chat slice containing only SubQ, undefined when no key is configured. */
export function createSubqProviderSet(options: SubqChatOptions = {}): ProviderSetOptions | undefined {
  const env = options.env ?? process.env;
  const apiKey = options.apiKey ?? (env.SUBQ_API_KEY ?? "").trim();
  if (!apiKey) return undefined;
  return { chat: createSubqChatProvider({ ...options, apiKey }) };
}
