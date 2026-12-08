import { bundledRedFlagPack, evaluateRedFlags, routeRedFlags, type QuestionSpec, type LanguageEntry, type RedFlagResult, type Provenance, type OcrCandidate } from "@sancho/core";
import type { ChoiceValue } from "@/ui/BigChoice";
export type IntakeStep = { kind: "language" } | { kind: "question"; index: number; phase: "prompting" | "ready" | "recording" | "review" } | { kind: "photo" } | { kind: "emergency" } | { kind: "summary" };
export interface IntakeAnswer { questionId: string; value: "yes" | "no" | "unsure" | "spoken" | "missing"; inputMode: "button" | "voice"; audioBlobId?: string; transcriptStatus: "none" | "waiting" | "done" | "failed"; transcriptOriginal?: string; transcriptEnglish?: string; provenance?: Provenance }
export interface IntakeState { caseId: string; language: LanguageEntry; questions: readonly QuestionSpec[]; step: IntakeStep; answers: readonly IntakeAnswer[]; redFlag: RedFlagResult; triggered: boolean; micAvailable: boolean; consent: { microphone: boolean; camera: boolean; cloud: boolean; consentId?: string }; queueState: "local_only" | "queued" | "sent" | "rejected"; ocrCandidates?: readonly OcrCandidate[] }
export type IntakeEvent = { type: "promptEnded" } | { type: "promptUnavailable" } | { type: "speak" } | { type: "back" } | { type: "stop" } | { type: "continue" } | { type: "photoDone" } | { type: "ocrSaved"; candidates: readonly OcrCandidate[] } | { type: "choice"; value: ChoiceValue } | { type: "takeSaved"; questionId: string; audioBlobId: string } | { type: "transcript"; questionId: string; status: "done" | "failed" | "waiting"; transcriptOriginal?: string; transcriptEnglish?: string; provenance?: Provenance } | { type: "micUnavailable" } | { type: "recordingFailed" } | { type: "phraseSeen"; text: string };
function screen(state: IntakeState, index: number): IntakeStep { return { kind: "question", index, phase: "prompting" }; }
/** A take that never started must not leave the question claiming it is recording. */
function recordingReset(step: IntakeStep): IntakeStep { return step.kind === "question" && step.phase === "recording" ? { ...step, phase: "ready" } : step; }
function redFlag(state: IntakeState, answers: readonly IntakeAnswer[], transcript?: string): RedFlagResult { const explicit: Record<string, "yes" | "no" | "unsure" | "unparseable" | "missing"> = {}; for (const answer of answers) if (state.questions.find((q) => q.id === answer.questionId)?.group === "red_flag") explicit[answer.questionId] = answer.value === "spoken" ? "missing" : answer.value; return evaluateRedFlags({ language: state.language.bcp47, languagesSpoken: [state.language.bcp47], answers: explicit, transcript, pack: bundledRedFlagPack }); }
function next(state: IntakeState, index: number): IntakeStep { return index + 1 < state.questions.length ? screen(state, index + 1) : state.consent.camera ? { kind: "photo" } : { kind: "summary" }; }
export function reduceIntake(state: IntakeState, event: IntakeEvent): IntakeState {
  if (event.type === "stop") return { ...state, step: { kind: "summary" } };
  if (event.type === "continue" && state.step.kind === "question") {
    const question = state.questions[state.step.index];
    // yes/no questions keep their explicit choices; an open question may be left
    // unanswered (it is recorded as missing, never as an answer) so a patient is
    // never trapped when voice input is unusable.
    const maySkip = question !== undefined && question.answer !== "yes_no" && state.step.phase !== "prompting";
    if (state.step.phase === "review" || maySkip) return { ...state, step: next(state, state.step.index) };
  }
  if (event.type === "photoDone") return { ...state, step: { kind: "summary" } };
  if (event.type === "ocrSaved") return { ...state, ocrCandidates: [...(state.ocrCandidates ?? []), ...event.candidates] };
  if (event.type === "back") { if (state.step.kind !== "question") return state; return { ...state, step: state.step.index > 0 ? screen(state, state.step.index - 1) : { kind: "language" } }; }
  if ((event.type === "promptEnded" || event.type === "promptUnavailable") && state.step.kind === "question") return { ...state, step: { ...state.step, phase: "ready" } };
  if (event.type === "speak" && state.step.kind === "question") return state.micAvailable ? { ...state, step: { ...state.step, phase: "recording" } } : state;
  if (event.type === "micUnavailable") return { ...state, micAvailable: false, step: recordingReset(state.step) };
  if (event.type === "recordingFailed") return { ...state, step: recordingReset(state.step) };
  if (event.type === "takeSaved") { const existing = state.answers.find((a) => a.questionId === event.questionId); const answers = existing ? state.answers.map((a) => a.questionId === event.questionId ? { ...a, audioBlobId: event.audioBlobId, inputMode: "voice" as const, value: "spoken" as const, transcriptStatus: "waiting" as const } : a) : [...state.answers, { questionId: event.questionId, value: "spoken" as const, inputMode: "voice" as const, audioBlobId: event.audioBlobId, transcriptStatus: "waiting" as const }]; return { ...state, answers, step: state.step.kind === "question" ? { ...state.step, phase: "review" } : state.step }; }
  if (event.type === "transcript") { const answers = state.answers.map((a) => a.questionId === event.questionId ? { ...a, transcriptStatus: event.status, transcriptOriginal: event.transcriptOriginal, transcriptEnglish: event.transcriptEnglish, provenance: event.provenance } : a); const result = redFlag(state, answers, event.transcriptOriginal); return { ...state, answers, redFlag: result, triggered: result.state === "triggered" || state.triggered, step: result.state === "triggered" ? { kind: "emergency" } : state.step }; }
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
