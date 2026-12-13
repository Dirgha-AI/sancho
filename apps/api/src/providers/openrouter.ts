import { ProviderHttpError } from "./timeout.js";

/** UNVERIFIED. Endpoint, model name, and response shape come from OpenRouter's published docs.
 * Check the exact model slug and response format before the first live call with a key.
 */
export const OPENROUTER_CHAT = {
  baseUrl: "https://openrouter.ai/api/v1/chat/completions",
  model: "nvidia/nemotron-3.5-super-vl:free",
} as const;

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
}

/** One chat completion through OpenRouter Nemotron. Returns assistant text only. */
export function createOpenRouterChatProvider(options: OpenRouterChatOptions) {
  const base = options.baseUrl ?? OPENROUTER_CHAT.baseUrl;
  const model = options.model ?? openRouterModelFromEnv();

  const chat = async (input: {
    readonly messages: readonly { readonly role: string; readonly content: string }[];
    readonly signal: AbortSignal;
    readonly temperature?: number;
    readonly maxTokens?: number;
  }): Promise<{ readonly provider: string; readonly model: string; readonly text: string }> => {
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
        messages: input.messages,
        temperature: input.temperature ?? 0.3,
        max_tokens: input.maxTokens ?? 512,
        stream: false,
        // Reasoning models (e.g. meta/muse-ember-1.1:free) otherwise spend the
        // whole token budget on hidden thinking and return an empty content
        // field, which surfaces here as a 502 — the same failure mode the
        // Nemotron provider already guards against (nemotron.ts). Verified
        // live 2026-12-13: trivial prompts answered, substantive ones 502'd.
        reasoning: { enabled: false },
      }),
      signal: input.signal,
    });
    if (!response.ok) {
      throw new ProviderHttpError(response.status);
    }
    const data = (await response.json()) as unknown;
    const choices = (data as { readonly choices?: readonly unknown[] })?.choices;
    const first = Array.isArray(choices) ? choices[0] : undefined;
    const message = first && typeof first === "object" && first !== null ? (first as { readonly message?: unknown }).message : undefined;
    const content =
      message && typeof message === "object" && message !== null
        ? (message as { readonly content?: unknown }).content
        : undefined;
    if (typeof content !== "string" || content.length === 0) {
      throw new ProviderHttpError(502);
    }
    return { provider: "openrouter", model, text: content };
  };
  return { chat };
}

/** A provider-options slice containing only chat, undefined when no key is present. */
export function createOpenRouterProviderSet(input: OpenRouterChatOptions) {
  if (!input.apiKey || input.apiKey.trim().length === 0) return undefined;
  return { chat: createOpenRouterChatProvider(input) };
}
