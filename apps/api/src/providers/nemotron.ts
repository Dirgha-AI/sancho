import type { ChatProvider } from "./types.js";

const DEFAULT_MODEL = "nvidia/nemotron-3.5-super-vl:free";
const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

/**
 * The assistant role is stated explicitly: without it the smaller Nemotron variants answer as the patient.
 * Reasoning is disabled because these models otherwise spend the whole token budget on hidden thinking
 * and return an empty content field.
 */
const SYSTEM_PROMPT = [
  "You are Sancho, an assistant speaking TO a patient with low literacy in India. You are NOT the patient. Write the assistant reply only.",
  "Reply in the exact language and script the patient used.",
  "Never diagnose. Never prescribe. Never name a medicine or a dose.",
  "Ask at most one short clarifying question that helps the doctor understand the concern.",
  "If the patient reports chest pain, breathlessness, fainting, or heavy bleeding, tell them to call 112 now.",
  "Under 45 words. Warm, plain, no jargon, no markdown.",
].join(" ");

const EMERGENCY =
  /chest pain|trouble breathing|shortness of breath|breathless|faint|साँस|सांस|सीने|बेहोश|seene mein dard|ألم في الصدر/i;

const EMERGENCY_REPLY = {
  hi: "यह गंभीर लक्षण हो सकता है। कृपया तुरंत 112 पर कॉल करें या नज़दीकी अस्पताल जाएँ।",
  en: "This could be serious. Please call 112 or go to the nearest hospital now.",
} as const;

export interface NemotronChatOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly fetchImpl?: typeof fetch;
}

/** Live chat through OpenRouter. The key stays on the server; the client never sees it. */
export function createNemotronChatProvider(options: NemotronChatOptions): ChatProvider {
  const model = options.model ?? DEFAULT_MODEL;
  const send = options.fetchImpl ?? fetch;
  return {
    async chat(call) {
      const lastUser = [...call.messages].reverse().find((message) => message.role === "user");
      const said = lastUser?.content ?? "";
      const isHindi = call.languageTag === "hi" || call.languageTag === "hi-Latn" || /[ऀ-ॿ]/.test(said);

      // Red-flag routing stays deterministic and never depends on a model response.
      if (EMERGENCY.test(said)) {
        return {
          provider: "deterministic-safety",
          model: "red-flag-rule-v1",
          text: isHindi ? EMERGENCY_REPLY.hi : EMERGENCY_REPLY.en,
        };
      }

      const response = await send(ENDPOINT, {
        method: "POST",
        signal: call.signal,
        headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...call.messages],
          max_tokens: Math.min(call.maxTokens ?? 1000, 2000),
          temperature: call.temperature ?? 0.4,
          reasoning: { enabled: false },
        }),
      });
      if (!response.ok) {
        throw new Error(`openrouter chat failed: ${response.status}`);
      }
      const payload = (await response.json()) as {
        choices?: { message?: { content?: string | null } }[];
      };
      const text = payload.choices?.[0]?.message?.content;
      if (typeof text !== "string" || text.trim() === "") {
        throw new Error("openrouter chat returned no content");
      }
      return { provider: "openrouter", model, text: text.trim() };
    },
  };
}