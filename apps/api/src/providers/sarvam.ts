import { ProviderHttpError } from "./timeout.js";
import type { ProviderSet, RawCandidate } from "./types.js";

/**
 * UNVERIFIED. These paths, model names and response field names come from the design document. They were not checked
 * against Sarvam's API reference, which this environment cannot reach. Check every entry before the first live call,
 * and record any change in the report.
 */
export const SARVAM_ENDPOINTS = {
  baseUrl: "https://api.sarvam.ai",
  asrPath: "/speech-to-text",
  asrModel: "saaras:v4",
  translatePath: "/translate",
  translateModel: "saaras:v4",
  ttsPath: "/text-to-speech",
  ttsModel: "bulbul:v4",
  visionPath: "/vision",
  visionModel: "sarvam-vision",
  extractPath: "/v1/chat/completions",
  extractModel: "sarvam-105b",
} as const;

export interface SarvamOptions {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly baseUrl?: string;
}

const SARVAM_PROVIDER = "sarvam";

/** A provider reply that does not have the expected shape is a provider error, not a value to trust. */
function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ProviderHttpError(502);
  }
  return value as Record<string, unknown>;
}

function expectString(value: unknown): string {
  if (typeof value !== "string") {
    throw new ProviderHttpError(502);
  }
  return value;
}

/**
 * Creates the live provider set. The key goes only in the `api-subscription-key` header. Every call uses the signal
 * from `withTimeout`, so an abandoned call stops.
 */
export function createSarvamProviders(options: SarvamOptions): ProviderSet {
  const base = options.baseUrl ?? SARVAM_ENDPOINTS.baseUrl;
  const send = async (path: string, init: RequestInit, signal: AbortSignal): Promise<unknown> => {
    const headers = new Headers(init.headers);
    headers.set("api-subscription-key", options.apiKey);
    const response = await options.fetch(`${base}${path}`, { ...init, headers, signal });
    if (!response.ok) {
      throw new ProviderHttpError(response.status);
    }
    return response.json() as Promise<unknown>;
  };
  const postJson = (path: string, body: unknown, signal: AbortSignal): Promise<unknown> =>
    send(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, signal);
  const postFile = (
    path: string,
    fields: Readonly<Record<string, string>>,
    file: Uint8Array,
    signal: AbortSignal,
  ): Promise<unknown> => {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file)]), "input.bin");
    for (const [name, value] of Object.entries(fields)) {
      form.append(name, value);
    }
    return send(path, { method: "POST", body: form }, signal);
  };

  return {
    asr: {
      async transcribe(call) {
        const reply = expectRecord(
          await postFile(
            SARVAM_ENDPOINTS.asrPath,
            { model: SARVAM_ENDPOINTS.asrModel, language_code: call.languageTag },
            call.audio,
            call.signal,
          ),
        );
        return {
          provider: SARVAM_PROVIDER,
          model: SARVAM_ENDPOINTS.asrModel,
          transcript: expectString(reply.transcript),
        };
      },
    },
    translate: {
      async translate(call) {
        const reply = expectRecord(
          await postJson(
            SARVAM_ENDPOINTS.translatePath,
            {
              input: call.text,
              source_language_code: call.languageTag,
              target_language_code: call.targetTag,
              model: SARVAM_ENDPOINTS.translateModel,
            },
            call.signal,
          ),
        );
        return {
          provider: SARVAM_PROVIDER,
          model: SARVAM_ENDPOINTS.translateModel,
          text: expectString(reply.translated_text),
        };
      },
    },
    tts: {
      async speak(call) {
        const reply = expectRecord(
          await postJson(
            SARVAM_ENDPOINTS.ttsPath,
            { inputs: [call.text], target_language_code: call.languageTag, model: SARVAM_ENDPOINTS.ttsModel },
            call.signal,
          ),
        );
        const audios = reply.audios;
        if (!Array.isArray(audios)) {
          throw new ProviderHttpError(502);
        }
        return {
          provider: SARVAM_PROVIDER,
          model: SARVAM_ENDPOINTS.ttsModel,
          audioBase64: expectString(audios[0]),
        };
      },
    },
    ocr: {
      async read(call) {
        const reply = expectRecord(
          await postFile(SARVAM_ENDPOINTS.visionPath, { model: SARVAM_ENDPOINTS.visionModel }, call.image, call.signal),
        );
        const text = expectString(reply.text);
        return {
          provider: SARVAM_PROVIDER,
          model: SARVAM_ENDPOINTS.visionModel,
          candidates: text.split("\n").filter((line) => line.trim().length > 0),
        };
      },
    },
    extract: {
      async extract(call) {
        const reply = expectRecord(
          await postJson(
            SARVAM_ENDPOINTS.extractPath,
            {
              model: SARVAM_ENDPOINTS.extractModel,
              temperature: 0,
              messages: [
                {
                  role: "system",
                  content:
                    'Return JSON {"facts":[{"key","value","span","source"}]}. Copy every span word for word from the transcript. Do not add urgency, diagnosis or triage.',
                },
                { role: "user", content: call.transcript },
              ],
            },
            call.signal,
          ),
        );
        const choices = reply.choices;
        const first = Array.isArray(choices) ? expectRecord(choices[0]) : undefined;
        const message = first === undefined ? undefined : expectRecord(first.message);
        const parsed = expectRecord(JSON.parse(expectString(message?.content)) as unknown);
        const facts: unknown[] = Array.isArray(parsed.facts) ? parsed.facts : [];
        const candidates: RawCandidate[] = facts.flatMap((item) => {
          const record = expectRecord(item);
          return [
            {
              key: expectString(record.key),
              value: expectString(record.value),
              span: expectString(record.span),
              source: expectString(record.source),
            },
          ];
        });
        return { provider: SARVAM_PROVIDER, model: SARVAM_ENDPOINTS.extractModel, candidates };
      },
    },
    lid: {
      async identify(call) {
        const reply = expectRecord(
          await postFile(
            SARVAM_ENDPOINTS.asrPath,
            { model: SARVAM_ENDPOINTS.asrModel, language_code: "unknown" },
            call.audio,
            call.signal,
          ),
        );
        return {
          provider: SARVAM_PROVIDER,
          model: SARVAM_ENDPOINTS.asrModel,
          languageTag: expectString(reply.language_code),
        };
      },
    },
    chat: undefined,
  };
}
