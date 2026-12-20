import { bundledRedFlagPack, evaluateRedFlags, routeRedFlags, type QuestionSpec, type LanguageEntry, type RedFlagResult, type Provenance, type OcrCandidate } from "@sancho/core";
import type { ChoiceValue } from "@/ui/BigChoice";
import { decideVoiceCommand, voiceGuardConsent, voiceGuardRecord, type VoiceGuardRecord } from "@/voice/guardVoice";
import { decideReadBack, type ReadBackChoice, type ReadBackReason, type ReadBackStatus } from "./readback";
export type IntakeStep = { kind: "language" } | { kind: "question"; index: number; phase: "prompting" | "ready" | "recording" | "review" } | { kind: "photo" } | { kind: "emergency" } | { kind: "summary" };
export interface IntakeAnswer { questionId: string; value: "yes" | "no" | "unsure" | "spoken" | "missing"; inputMode: "button" | "voice"; audioBlobId?: string; transcriptStatus: "none" | "waiting" | "done" | "failed"; transcriptOriginal?: string; transcriptEnglish?: string; provenance?: Provenance; asrConfidence?: number | null; readBackStatus?: ReadBackStatus; readBackAttempts?: number; readBackReason?: ReadBackReason }
export interface IntakeState { caseId: string; language: LanguageEntry; questions: readonly QuestionSpec[]; step: IntakeStep; answers: readonly IntakeAnswer[]; redFlag: RedFlagResult; triggered: boolean; micAvailable: boolean; consent: { microphone: boolean; camera: boolean; cloud: boolean; consentId?: string }; queueState: "local_only" | "queued" | "sent" | "rejected"; ocrCandidates?: readonly OcrCandidate[]; guard?: VoiceGuardRecord }
export type IntakeEvent = { type: "promptEnded" } | { type: "speak" } | { type: "back" } | { type: "stop" } | { type: "continue" } | { type: "photoDone" } | { type: "ocrSaved"; candidates: readonly OcrCandidate[] } | { type: "choice"; value: ChoiceValue } | { type: "takeSaved"; questionId: string; audioBlobId: string } | { type: "transcript"; questionId: string; status: "done" | "failed" | "waiting"; transcriptOriginal?: string; transcriptEnglish?: string; provenance?: Provenance; asrConfidence?: number | null } | { type: "micUnavailable" } | { type: "phraseSeen"; text: string } | { type: "readBack"; questionId: string; choice: ReadBackChoice } | { type: "languageChanged"; language: LanguageEntry };
function screen(state: IntakeState, index: number): IntakeStep { return { kind: "question", index, phase: "prompting" }; }
function redFlag(state: IntakeState, answers: readonly IntakeAnswer[], transcript?: string): RedFlagResult { const explicit: Record<string, "yes" | "no" | "unsure" | "unparseable" | "missing"> = {}; for (const answer of answers) if (state.questions.find((q) => q.id === answer.questionId)?.group === "red_flag") explicit[answer.questionId] = answer.value === "spoken" ? "missing" : answer.value; return evaluateRedFlags({ language: state.language.bcp47, languagesSpoken: [state.language.bcp47], answers: explicit, transcript, pack: bundledRedFlagPack, reviewedLocales: [] }); }
function next(state: IntakeState, index: number): IntakeStep { return index + 1 < state.questions.length ? screen(state, index + 1) : state.consent.camera ? { kind: "photo" } : { kind: "summary" }; }
export function reduceIntake(state: IntakeState, event: IntakeEvent): IntakeState {
  if (event.type === "stop") {
    // Red-flag arbitration first: a triggered screen routes to emergency, never to the summary exit.
    if (state.triggered || state.redFlag.state === "triggered") return { ...state, triggered: true, step: { kind: "emergency" } };
    // Cancel is a safety exit: the guard records its posture but cannot trap the patient (see guardVoice).
    const outcome = decideVoiceCommand({ command: "cancel", consent: voiceGuardConsent(state.consent), redFlagState: state.redFlag.state, languageTag: state.language.bcp47, asrConfidence: null });
    return outcome.kind === "emergency" ? { ...state, triggered: true, step: { kind: "emergency" } } : { ...state, step: { kind: "summary" }, guard: voiceGuardRecord(outcome) };
  }
  if (event.type === "languageChanged") {
    const switched = { ...state, language: event.language };
    const result = redFlag(switched, state.answers);
    const triggered = result.state === "triggered" || state.triggered;
    return { ...switched, redFlag: result, triggered, step: triggered && state.step.kind === "question" ? { kind: "emergency" } : state.step };
  }
  if (event.type === "continue" && state.step.kind === "question") {
    // Readback gate (review): a saved spoken take advances only after review.
    if (state.step.phase === "review") return { ...state, step: next(state, state.step.index) };
    // Mid-recording: "Save answer" is the advance; never drop a live take.
    if (state.step.phase === "recording") return state;
    const question = state.questions[state.step.index]!;
    const answered = state.answers.find((a) => a.questionId === question.id && a.value !== "missing");
    if (answered) return { ...state, step: next(state, state.step.index) };
    // Explicit tap with no answer yet (tap-only / mic-declined path): record
    // the didn't-catch as `missing` — never fabricate spoken/yes/no. Open
    // questions advance on that explicit tap; yes/no safety questions stay
    // put until Yes/No/Not-sure is tapped, so they never advance answer-less.
    const missing: IntakeAnswer = { questionId: question.id, value: "missing", inputMode: "button", transcriptStatus: "none" };
    const answers = [...state.answers.filter((a) => a.questionId !== question.id), missing];
    const result = redFlag(state, answers);
    return question.answer === "yes_no"
      ? { ...state, answers, redFlag: result }
      : { ...state, answers, redFlag: result, step: next(state, state.step.index) };
  }
  if (event.type === "photoDone") return { ...state, step: { kind: "summary" } };
  if (event.type === "ocrSaved") return { ...state, ocrCandidates: [...(state.ocrCandidates ?? []), ...event.candidates] };
  if (event.type === "back") { if (state.step.kind !== "question") return state; return { ...state, step: state.step.index > 0 ? screen(state, state.step.index - 1) : { kind: "language" } }; }
  if (event.type === "promptEnded" && state.step.kind === "question") return { ...state, step: { ...state.step, phase: "ready" } };
  if (event.type === "speak" && state.step.kind === "question") {
    // Declined/unavailable mic: stay in the answering phase (honest banner,
    // buttons-only advance) instead of entering a recording phase that can
    // never start — no getUserMedia loop, no silent stall.
    if (!state.consent.microphone || !state.micAvailable) return { ...state, micAvailable: false };
    return { ...state, step: { ...state.step, phase: "recording" } };
  }
  if (event.type === "micUnavailable") return { ...state, micAvailable: false };
  if (event.type === "takeSaved") { const existing = state.answers.find((a) => a.questionId === event.questionId); const answers = existing ? state.answers.map((a) => a.questionId === event.questionId ? { ...a, audioBlobId: event.audioBlobId, inputMode: "voice" as const, value: "spoken" as const, transcriptStatus: "waiting" as const, transcriptOriginal: undefined, transcriptEnglish: undefined, readBackStatus: "pending" as const, readBackReason: undefined } : a) : [...state.answers, { questionId: event.questionId, value: "spoken" as const, inputMode: "voice" as const, audioBlobId: event.audioBlobId, transcriptStatus: "waiting" as const, readBackStatus: "pending" as const, readBackAttempts: 0 }]; return { ...state, answers, step: state.step.kind === "question" ? { ...state.step, phase: "review" } : state.step }; }
  if (event.type === "readBack" && state.step.kind === "question" && state.step.phase === "review") { const answer = state.answers.find((a) => a.questionId === event.questionId); if (!answer || answer.inputMode !== "voice") return state; const decision = decideReadBack(answer.readBackAttempts ?? 0, event.choice); const updated: IntakeAnswer = { ...answer, readBackAttempts: decision.retriesUsed, readBackStatus: decision.outcome === "reprompt" ? "pending" : decision.outcome, readBackReason: decision.reason }; const answers = state.answers.map((a) => a.questionId === event.questionId ? updated : a); if (decision.outcome === "reprompt") return { ...state, answers, step: { ...state.step, phase: "recording" } }; if (decision.outcome === "confirmed") return { ...state, answers, step: next(state, state.step.index) }; return { ...state, answers }; }
  if (event.type === "transcript") {
    const answers = state.answers.map((a) => a.questionId === event.questionId ? { ...a, transcriptStatus: event.status, transcriptOriginal: event.transcriptOriginal, transcriptEnglish: event.transcriptEnglish, provenance: event.provenance, asrConfidence: event.asrConfidence ?? null } : a);
    // Red-flag arbitration first, order untouched: a triggered screen routes to emergency before any guard mapping.
    const result = redFlag(state, answers, event.transcriptOriginal);
    if (result.state === "triggered") return { ...state, answers, redFlag: result, triggered: true, step: { kind: "emergency" } };
    // Voice answer command: clinician_review holds at the existing review (tap-confirmation) phase without
    // advancing; refuse marks the transcript failed (never accepted as done); allow/clamp advance.
    const outcome = decideVoiceCommand({ command: "answer", consent: voiceGuardConsent(state.consent), redFlagState: result.state, languageTag: state.language.bcp47, asrConfidence: event.asrConfidence ?? null });
    const guard = voiceGuardRecord(outcome);
    if (outcome.kind === "blocked") return { ...state, answers: answers.map((a) => a.questionId === event.questionId ? { ...a, transcriptStatus: "failed" as const } : a), redFlag: result, triggered: state.triggered, guard };
    if (outcome.kind === "execute" || outcome.kind === "execute_draft") {
      const index = state.step.kind === "question" ? state.step.index : -1;
      const step = index >= 0 && state.questions[index]?.id === event.questionId ? next(state, index) : state.step;
      return { ...state, answers, redFlag: result, triggered: state.triggered, step, guard, ...(outcome.kind === "execute_draft" ? { queueState: "local_only" as const } : {}) };
    }
    return { ...state, answers, redFlag: result, triggered: state.triggered, guard };
  }
  if (event.type === "phraseSeen") { const result = redFlag(state, state.answers, event.text); return result.state === "triggered" ? { ...state, redFlag: result, triggered: true, step: { kind: "emergency" } } : state; }
  if (event.type === "choice" && state.step.kind === "question") {
    if (event.value === "repeat" || event.value === "stop") return event.value === "stop" ? { ...state, step: { kind: "summary" } } : state;
    const question = state.questions[state.step.index]!; const value = question.answer === "yes_no" ? event.value : "spoken";
    const answer: IntakeAnswer = { questionId: question.id, value: value as IntakeAnswer["value"], inputMode: "button", transcriptStatus: "none" };
    const answers = [...state.answers.filter((a) => a.questionId !== question.id), answer]; const result = redFlag(state, answers); const emergency = routeRedFlags(result).action === "emergency";
    return { ...state, answers, redFlag: result, triggered: state.triggered || emergency, step: emergency ? { kind: "emergency" } : next(state, state.step.index) };
  }
  return state;
}
