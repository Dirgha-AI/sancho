import { apiPath, AsrResponseSchema, OcrResponseSchema, ProvenanceSchema, TranslateResponseSchema, type AsrSegment, type Provenance } from "@sancho/core";
import { aggregateSpanConfidence } from "@/voice/guardVoice";
export type ProviderOutcome<T> = { ok: true; value: T; provenance: Provenance } | { ok: false; reason: "consent" | "unavailable" | "failed" };
export interface AsrAnswerResult {
  readonly transcript: string;
  /** Aggregate ASR confidence when the provider supplied one (X10); absent/`null` means unknown. */
  readonly confidence?: number | null;
  readonly languageTag?: string;
  readonly segments?: readonly AsrSegment[];
}
/**
 * Worst-segment confidence for one ASR result (X10): the minimum segment score when segments exist — any
 * segment without a usable score makes the aggregate unknown (`null`) — otherwise the provider aggregate,
 * otherwise `null`. This is the value fed to the voice guard, which treats missing/low as abstain.
 */
export function asrConfidenceOf(result: AsrAnswerResult): number | null {
  if (result.segments !== undefined && result.segments.length > 0) {
    return aggregateSpanConfidence(result.segments.map((segment) => segment.confidence));
  }
  return result.confidence ?? null;
}
function encode(bytes: Uint8Array): string { let result = ""; for (let i = 0; i < bytes.length; i += 0x8000) result += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(result); }
async function request<T>(url: string, body: unknown, parse: (value: unknown) => { result: T; provenance: Provenance }, fetcher: typeof fetch): Promise<ProviderOutcome<T>> { try { const response = await fetcher(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); if (response.status === 403) return { ok: false, reason: "consent" }; if (response.status === 503 || response.status === 422) return { ok: false, reason: "unavailable" }; if (!response.ok) return { ok: false, reason: "failed" }; const parsed = parse(await response.json()); return { ok: true, value: parsed.result, provenance: parsed.provenance }; } catch { return { ok: false, reason: "unavailable" }; } }
export function transcribeAnswer(input: { consentId: string; languageTag: string; audio: Uint8Array; signal: AbortSignal; fetch?: typeof fetch; caseId?: string; fixtureId?: string }): Promise<ProviderOutcome<AsrAnswerResult>> { return request(apiPath("/v1/asr", {}), { consentId: input.consentId, languageTag: input.languageTag, audioBase64: encode(input.audio), ...(input.caseId ? { caseId: input.caseId } : {}), ...(input.fixtureId ? { fixtureId: input.fixtureId } : {}) }, (value) => { const parsed = AsrResponseSchema.parse(value); ProvenanceSchema.parse(parsed.provenance); return parsed; }, input.fetch ?? fetch); }

/** One NDJSON event from `/v1/asr/stream` (X10), before the terminal result line. */
export interface AsrStreamClientEvent {
  readonly kind: "interim" | "final";
  readonly text: string;
  readonly confidence: number | null;
  readonly languageTag?: string;
  readonly segment?: AsrSegment;
  readonly segments?: readonly AsrSegment[];
  readonly utteranceIndex?: number;
}

function parseStreamEventLine(line: string): { event?: AsrStreamClientEvent; result?: { result: AsrAnswerResult; provenance: Provenance }; error?: boolean } {
  let parsed: unknown;
  try { parsed = JSON.parse(line) as unknown; } catch { return { error: true }; }
  if (typeof parsed !== "object" || parsed === null) return { error: true };
  const record = parsed as Record<string, unknown>;
  if (record.type === "result") {
    try {
      const validated = AsrResponseSchema.parse({ result: record.result, provenance: record.provenance });
      return { result: validated };
    } catch { return { error: true }; }
  }
  if (record.type === "error") return { error: true };
  if (record.type !== "interim" && record.type !== "final") return { error: true };
  const segments = Array.isArray(record.segments) ? (record.segments as AsrSegment[]) : undefined;
  const segment = record.segment !== undefined ? (record.segment as AsrSegment) : undefined;
  return {
    event: {
      kind: record.type,
      text: typeof record.text === "string" ? record.text : "",
      confidence: typeof record.confidence === "number" && Number.isFinite(record.confidence) ? record.confidence : null,
      ...(typeof record.languageTag === "string" ? { languageTag: record.languageTag } : {}),
      ...(segment === undefined ? {} : { segment }),
      ...(segments === undefined ? {} : { segments }),
      ...(typeof record.utteranceIndex === "number" ? { utteranceIndex: record.utteranceIndex } : {}),
    },
  };
}

/**
 * Streaming transcription (X10): posts the same batch body to `/v1/asr/stream` and reports each interim/
 * final event through `onEvent` as NDJSON lines arrive; resolves with the terminal validated result (the
 * batch `transcribeAnswer` shape, so callers feed `asrConfidenceOf` identically). The batch route remains
 * the fallback for callers that pass no callback need — this never replaces it.
 */
export async function transcribeAnswerStream(
  input: { consentId: string; languageTag: string; audio: Uint8Array; signal: AbortSignal; fetch?: typeof fetch; caseId?: string; fixtureId?: string },
  onEvent?: (event: AsrStreamClientEvent) => void,
): Promise<ProviderOutcome<AsrAnswerResult>> {
  const fetcher = input.fetch ?? fetch;
  try {
    const response = await fetcher(apiPath("/v1/asr/stream", {}), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ consentId: input.consentId, languageTag: input.languageTag, audioBase64: encode(input.audio), ...(input.caseId ? { caseId: input.caseId } : {}), ...(input.fixtureId ? { fixtureId: input.fixtureId } : {}) }),
      signal: input.signal,
    });
    if (response.status === 403) return { ok: false, reason: "consent" };
    if (response.status === 503 || response.status === 422) return { ok: false, reason: "unavailable" };
    if (!response.ok) return { ok: false, reason: "failed" };
    const lines: string[] = [];
    if (response.body !== null && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n");
        buffer = parts.pop() ?? "";
        lines.push(...parts);
      }
      buffer += decoder.decode();
      if (buffer) lines.push(buffer);
    } else {
      lines.push(...(await response.text()).split("\n"));
    }
    let outcome: ProviderOutcome<AsrAnswerResult> = { ok: false, reason: "failed" };
    for (const line of lines) {
      if (!line.trim()) continue;
      const parsed = parseStreamEventLine(line);
      if (parsed.event !== undefined) onEvent?.(parsed.event);
      else if (parsed.result !== undefined) outcome = { ok: true, value: parsed.result.result, provenance: parsed.result.provenance };
      else if (parsed.error === true && outcome.ok === false) outcome = { ok: false, reason: "failed" };
    }
    return outcome;
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
export function translateAnswer(input: { consentId: string; languageTag: string; text: string; signal: AbortSignal; fetch?: typeof fetch; caseId?: string }): Promise<ProviderOutcome<{ text: string }>> { return request(apiPath("/v1/translate", {}), { consentId: input.consentId, languageTag: input.languageTag, targetTag: "en", text: input.text, ...(input.caseId ? { caseId: input.caseId } : {}), ...(import.meta.env.VITE_DEMO_MODE !== "false" ? { fixtureId: "demo-translation" } : {}) }, (value) => TranslateResponseSchema.parse(value), input.fetch ?? fetch); }
export function readLabel(input: { consentId: string; languageTag: string; image: Uint8Array; signal: AbortSignal; fetch?: typeof fetch; caseId?: string }): Promise<ProviderOutcome<{ candidates: readonly string[] }>> { return request(apiPath("/v1/ocr", {}), { consentId: input.consentId, languageTag: input.languageTag, imageBase64: encode(input.image), ...(input.caseId ? { caseId: input.caseId } : {}), ...(import.meta.env.VITE_DEMO_MODE !== "false" ? { fixtureId: "demo-ocr" } : {}) }, (value) => OcrResponseSchema.parse(value), input.fetch ?? fetch); }
