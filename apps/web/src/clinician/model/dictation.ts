import type { CaseRecord } from "@sancho/core";
import { evaluateTranscriptResult, withinLatencyBudget } from "@/voice/voiceUx";
import type { VoiceRepairReason } from "@/voice/voiceTelemetry";
import { applyFactDecision } from "./facts";
import type { DraftFieldName, PrescriptionDraft } from "./prescription";

/**
 * Clinician dictation (prescription fields and fact rows).
 *
 * A dictation result is only a draft: it stays in `pending_confirm` until the
 * clinician explicitly confirms or rejects it. Rejecting (or a repair result)
 * never mutates the prescription or the case record; confirming applies the
 * text and records the clinician actor/audit event through existing paths.
 */

export type DictationTarget =
  | { readonly kind: "prescription"; readonly field: DraftFieldName }
  | { readonly kind: "fact"; readonly factId: string };

export type DictationStatus = "dictating" | "pending_confirm" | "repair" | "confirmed" | "rejected" | "unavailable";

export interface DictationResult {
  readonly text: string;
  readonly confidence?: number | null;
  /** Defaults to true; a non-final result is never applied. */
  readonly final?: boolean;
}

export interface DictationProvider {
  readonly name: string;
  availability(): { readonly available: boolean; readonly reason?: string };
  transcribeOnce(): Promise<DictationResult>;
}

export interface DictationSession {
  readonly target: DictationTarget;
  readonly status: DictationStatus;
  readonly text?: string;
  readonly repairReason?: VoiceRepairReason;
  readonly startedAtMs?: number;
}

export function beginDictation(target: DictationTarget, nowMs = 0): DictationSession {
  return { target, status: "dictating", startedAtMs: nowMs };
}

export function receiveDictation(
  session: DictationSession,
  result: DictationResult,
  nowMs = session.startedAtMs ?? 0,
): DictationSession {
  if (result.final === false) {
    return { ...session, status: "repair", repairReason: "empty", text: undefined, startedAtMs: nowMs };
  }
  const evaluation = evaluateTranscriptResult({ text: result.text, confidence: result.confidence ?? null });
  if (evaluation.kind === "repair") {
    return { ...session, status: "repair", repairReason: evaluation.reason, text: undefined, startedAtMs: nowMs };
  }
  return { ...session, status: "pending_confirm", text: evaluation.text, startedAtMs: nowMs };
}

export function confirmDictation(session: DictationSession): DictationSession {
  if (session.status !== "pending_confirm" || session.text === undefined || session.text.trim() === "") return session;
  return { ...session, status: "confirmed" };
}

export function rejectDictation(session: DictationSession): DictationSession {
  if (session.status === "confirmed") return session;
  return { ...session, status: "rejected", text: undefined };
}

/** Applies a confirmed prescription dictation; anything unconfirmed is a no-op. */
export function applyDictationToPrescription(draft: PrescriptionDraft, session: DictationSession): PrescriptionDraft {
  if (session.status !== "confirmed" || session.target.kind !== "prescription" || session.text === undefined) return draft;
  const field = session.target.field;
  return {
    ...draft,
    fields: {
      ...draft.fields,
      [field]: { value: session.text, source: "dictated", confirmed: true },
    },
  };
}

/** Applies a confirmed fact-row dictation as an audited edit; anything unconfirmed is a no-op. */
export function applyDictationToFact(
  record: CaseRecord,
  session: DictationSession,
  actor: { readonly clinicianId: string; readonly now: string },
  newAuditId: () => string,
): CaseRecord {
  if (session.status !== "confirmed" || session.target.kind !== "fact" || session.text === undefined) return record;
  return applyFactDecision(record, session.target.factId, { kind: "edit", value: session.text }, actor, newAuditId).record;
}

/** Budget check helper for the UI layer: dictation apply should stay snappy. */
export function dictationApplyWithinBudget(startedAtMs: number, nowMs: number): boolean {
  return withinLatencyBudget("dictationApply", startedAtMs, nowMs);
}

interface RecognitionResultLike {
  readonly 0?: { readonly transcript?: string; readonly confidence?: number };
  readonly isFinal?: boolean;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { resultIndex?: number; results: ArrayLike<RecognitionResultLike> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}

type RecognitionCtor = new () => SpeechRecognitionLike;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

/**
 * Browser SpeechRecognition-backed dictation provider. Returns final
 * transcripts only; availability is honest when the WebView has no speech
 * recognition engine.
 */
export function createBrowserDictationProvider(languageTag = "en-IN"): DictationProvider {
  return {
    name: "browser-sr",
    availability(): { readonly available: boolean; readonly reason?: string } {
      return recognitionCtor() === null ? { available: false, reason: "no_speech_recognition" } : { available: true };
    },
    transcribeOnce(): Promise<DictationResult> {
      const Ctor = recognitionCtor();
      if (Ctor === null) return Promise.resolve({ text: "", final: true });
      return new Promise<DictationResult>((resolve, reject) => {
        let settled = false;
        const rec = new Ctor();
        rec.lang = languageTag;
        rec.continuous = false;
        rec.interimResults = false;
        const finish = (result: DictationResult): void => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        const fail = (error: Error): void => {
          if (settled) return;
          settled = true;
          reject(error);
        };
        rec.onresult = (event) => {
          let text = "";
          let confidence: number | null = null;
          for (let i = event.resultIndex ?? 0; i < event.results.length; i += 1) {
            const entry = event.results[i];
            const part = entry?.[0]?.transcript ?? "";
            if (part.trim() !== "") text = `${text} ${part}`.trim();
            const score = entry?.[0]?.confidence;
            if (typeof score === "number" && Number.isFinite(score)) {
              confidence = confidence === null ? score : Math.min(confidence, score);
            }
          }
          finish({ text, confidence, final: true });
        };
        rec.onerror = (event) => fail(new Error(event.error ?? "dictation_failed"));
        rec.onend = () => finish({ text: "", final: true });
        try {
          rec.start();
        } catch {
          fail(new Error("dictation_failed"));
        }
      });
    },
  };
}
