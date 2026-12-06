import { ProviderHttpError } from "./timeout.js";
import type {
  ChatProvider,
  ExtractProvider,
  OcrProvider,
  ProviderSetOptions,
  RawCandidate,
} from "./types.js";

/**
 * Direct Google Generative Language API configuration.
 * The key is sent only in the `x-goog-api-key` header, never in the URL.
 */
export const GEMINI_DEFAULTS = {
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  model: "gemini-2.5-flash",
} as const;

export interface GeminiProviderOptions {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly model?: string;
}

/** Alias kept for callers that use the shorter options name. */
export type GeminiOptions = GeminiProviderOptions;

const GEMINI_PROVIDER = "gemini";

/** Keys a model may never produce, after lower-casing and removing separators. */
const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "diagnosis",
  "assessment",
  "plan",
  "triage",
  "urgency",
  "redflag",
]);

const EXTRACT_SYSTEM_INSTRUCTION = [
  "Extract structured facts from the transcript.",
  'Return ONLY a strict JSON array of objects with string fields "key", "value", "span", and "source".',
  'Copy "span" word for word (verbatim) from the transcript, in the original language.',
  'Use a "source" such as "patient_text", "patient_audio", "caregiver", or "ocr_candidate".',
  "Never include diagnosis, assessment, plan, triage, or urgency keys or fields.",
  "Do not add markdown fences or any prose outside the JSON array.",
].join(" ");

const OCR_SYSTEM_INSTRUCTION = [
  "Read the image of a medicine strip or label.",
  'Return ONLY JSON of the form {"candidates": ["..."]} listing the visible medicine strip/label strings exactly as seen.',
  "Return plain candidate strings only. Do not mark any string as confirmed.",
  "Do not add markdown fences or any prose outside the JSON object.",
].join(" ");

interface ResolvedGeminiOptions {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly baseUrl: string;
  readonly model: string;
}

function resolveOptions(options: GeminiProviderOptions): ResolvedGeminiOptions {
  const baseUrl = (options.baseUrl?.trim() || GEMINI_DEFAULTS.baseUrl).replace(/\/+$/, "");
  const model = options.model?.trim() || GEMINI_DEFAULTS.model;
  return {
    apiKey: options.apiKey,
    fetch: options.fetch ?? globalThis.fetch,
    baseUrl,
    model,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Sends one `generateContent` request and returns the concatenated text of the
 * first candidate. HTTP failures keep only their status; malformed replies are
 * a provider error (502), never a value to trust.
 */
async function generateContentText(
  resolved: ResolvedGeminiOptions,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<string> {
  const response = await resolved.fetch(`${resolved.baseUrl}/models/${resolved.model}:generateContent`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": resolved.apiKey.trim(),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw new ProviderHttpError(response.status);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ProviderHttpError(502);
  }
  const candidates = isRecord(data) ? data.candidates : undefined;
  const first = Array.isArray(candidates) ? candidates[0] : undefined;
  const content = isRecord(first) ? first.content : undefined;
  const parts = isRecord(content) ? content.parts : undefined;
  if (!Array.isArray(parts)) {
    throw new ProviderHttpError(502);
  }
  const text = parts
    .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
    .join("");
  if (text.trim().length === 0) {
    throw new ProviderHttpError(502);
  }
  return text;
}

/** Strips markdown fences if present, then parses JSON. Malformed non-JSON is a 502. */
function parseJsonText(text: string): unknown {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?[ \t]*\r?\n?/i, "")
    .replace(/\r?\n?[ \t]*```[ \t]*$/, "")
    .trim();
  try {
    return JSON.parse(stripped) as unknown;
  } catch {
    // Fall through to extracting a JSON array/object substring, if one exists.
  }
  const starts = [stripped.indexOf("["), stripped.indexOf("{")].filter((index) => index >= 0);
  const start = starts.length === 0 ? -1 : Math.min(...starts);
  const end = start >= 0 && stripped[start] === "[" ? stripped.lastIndexOf("]") : stripped.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new ProviderHttpError(502);
  }
  try {
    return JSON.parse(stripped.slice(start, end + 1)) as unknown;
  } catch {
    throw new ProviderHttpError(502);
  }
}

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[\s_-]/g, "");
}

function parseExtractCandidates(text: string): RawCandidate[] {
  const parsed = parseJsonText(text);
  let items: readonly unknown[];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed.candidates)) {
    items = parsed.candidates;
  } else if (isRecord(parsed) && Array.isArray(parsed.facts)) {
    items = parsed.facts;
  } else {
    throw new ProviderHttpError(502);
  }
  const candidates: RawCandidate[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const { key, value, span, source } = item;
    if (
      typeof key !== "string" ||
      typeof value !== "string" ||
      typeof span !== "string" ||
      typeof source !== "string" ||
      key.trim().length === 0 ||
      value.trim().length === 0 ||
      span.trim().length === 0 ||
      source.trim().length === 0
    ) {
      continue;
    }
    if (BLOCKED_KEYS.has(normaliseKey(key))) continue;
    candidates.push({ key, value, span, source });
  }
  return candidates;
}

function parseOcrCandidates(text: string): string[] {
  const parsed = parseJsonText(text);
  let items: readonly unknown[];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed.candidates)) {
    items = parsed.candidates;
  } else {
    throw new ProviderHttpError(502);
  }
  return items.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

/** Extracts verbatim-quoted facts from a transcript through Gemini. */
export function createGeminiExtractProvider(options: GeminiProviderOptions): ExtractProvider {
  const resolved = resolveOptions(options);
  return {
    async extract(call) {
      const text = await generateContentText(
        resolved,
        {
          systemInstruction: { parts: [{ text: EXTRACT_SYSTEM_INSTRUCTION }] },
          contents: [{ role: "user", parts: [{ text: call.transcript }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        },
        call.signal,
      );
      return { provider: GEMINI_PROVIDER, model: resolved.model, candidates: parseExtractCandidates(text) };
    },
  };
}

/** Reads visible medicine-strip/label strings from an inline base64 image through Gemini. */
export function createGeminiOcrProvider(options: GeminiProviderOptions): OcrProvider {
  const resolved = resolveOptions(options);
  return {
    async read(call) {
      const mimeType =
        call.image[0] === 0x89 && call.image[1] === 0x50 ? "image/png" : "image/jpeg";
      const text = await generateContentText(
        resolved,
        {
          systemInstruction: { parts: [{ text: OCR_SYSTEM_INSTRUCTION }] },
          contents: [
            {
              role: "user",
              parts: [
                { text: "Read the visible medicine strip/label strings in this image." },
                {
                  inlineData: {
                    mimeType,
                    data: Buffer.from(call.image).toString("base64"),
                  },
                },
              ],
            },
          ],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        },
        call.signal,
      );
      return { provider: GEMINI_PROVIDER, model: resolved.model, candidates: parseOcrCandidates(text) };
    },
  };
}

/**
 * Chat through Gemini. Gemini roles are "user" and "model"; system messages
 * go in `systemInstruction` and "assistant" maps to "model".
 */
export function createGeminiChatProvider(options: GeminiProviderOptions): ChatProvider {
  const resolved = resolveOptions(options);
  return {
    async chat(call) {
      const systemTexts: string[] = [];
      const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [];
      for (const message of call.messages) {
        if (message.role === "system") {
          systemTexts.push(message.content);
        } else {
          contents.push({
            role: message.role === "assistant" || message.role === "model" ? "model" : "user",
            parts: [{ text: message.content }],
          });
        }
      }
      if (contents.length === 0) {
        contents.push({ role: "user", parts: [{ text: systemTexts.join("\n") }] });
      }
      const body: Record<string, unknown> = {
        contents,
        generationConfig: {
          temperature: call.temperature ?? 0.3,
          maxOutputTokens: call.maxTokens ?? 512,
        },
      };
      if (systemTexts.length > 0) {
        body.systemInstruction = { parts: [{ text: systemTexts.join("\n") }] };
      }
      const text = await generateContentText(resolved, body, call.signal);
      return { provider: GEMINI_PROVIDER, model: resolved.model, text };
    },
  };
}

/** A provider-options slice with extract, ocr, and chat; undefined when no key is present. */
export function createGeminiProviderSet(
  options: Omit<GeminiProviderOptions, "apiKey"> & { readonly apiKey?: string },
): ProviderSetOptions | undefined {
  if (!options.apiKey || options.apiKey.trim().length === 0) return undefined;
  const resolvedOptions: GeminiProviderOptions = { ...options, apiKey: options.apiKey };
  return {
    extract: createGeminiExtractProvider(resolvedOptions),
    ocr: createGeminiOcrProvider(resolvedOptions),
    chat: createGeminiChatProvider(resolvedOptions),
  };
}
