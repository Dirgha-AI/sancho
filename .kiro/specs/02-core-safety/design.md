# Design: Core Safety

## Overview

`@sancho/core` is a pure TypeScript package shared by `apps/web` and `apps/api`. It contains validated data schemas, language and red-flag data loaders, deterministic routing, brief compilation, approved-reminder creation, redaction, and safe API-path construction. It has no DOM, network, storage, model, or provider imports. JSON data is bundled with the package; callers pass raw data to loaders, which validate it with zod.

The package treats model output as draft evidence. It never diagnoses, prescribes, changes a dose, or returns a reassuring or routine routing action. The emergency decision is synchronous and deterministic, so the caller can open `tel:112` without waiting for any other subsystem.

## Architecture

```mermaid
flowchart TD
  JSON[Registry, red-flag, greeting JSON] --> LOAD[Validated data loaders]
  LOAD --> LANG[Language lookup]
  LOAD --> FLAGS[Red-flag evaluator]
  CASE[CaseRecord input] --> BRIEF[Brief compiler]
  FLAGS --> ROUTE[Deterministic router]
  PRES[Prescription input] --> APPROVE[Approved instruction factory]
  APPROVE --> REM[Reminder builder]
  ANY[Case values] --> REDACT[Redactor]
  ROUTE --> WEB[Web emergency/review UI]
  BRIEF --> API[API and clinician UI]
  REM --> API
  REDACT --> LOG[Safe logging boundary]
```

`loadRegistry` and `loadRedFlagPack` reject malformed data at the boundary. Runtime lookup of an unknown language returns a record-only fallback. `evaluateRedFlags` consumes already loaded data and performs no I/O. `routeRedFlags` maps only the four defined screening states to three safe actions.

## Components and Interfaces

All schemas are strict zod objects and exported with inferred TypeScript types. Names below are public package exports.

```ts
export const ReviewStatus = z.enum(["reviewed", "machine_draft", "missing"]);
export const CapabilityTier = z.enum([
  "full_voice", "voice_no_tts", "transcribe_only", "record_only",
  "text_only", "unsupported",
]);
export const LanguageEntry = z.object({
  bcp47: z.string(), iso6393: z.string(), script: z.string(),
  dir: z.enum(["ltr", "rtl"]), nativeName: z.string(), englishName: z.string(),
  tier: CapabilityTier, review: z.object({
    consent: ReviewStatus, redFlags: ReviewStatus,
    medicineInstructions: ReviewStatus, tts: ReviewStatus,
  }).strict(),
}).strict();
export type LanguageEntry = z.infer<typeof LanguageEntry>;

export function loadRegistry(raw: unknown): readonly LanguageEntry[];
export function lookupLanguage(registry: readonly LanguageEntry[], tag: string): LanguageEntry;
export function normaliseLanguageTag(tag: string): string;
```

No TypeScript union contains language codes. The six-value tier and three-value review status are data validation enums, not language registries.

```ts
export const FactSource = z.enum(["patient_audio", "patient_text", "caregiver", "ocr_candidate", "clinician"]); // plan.md section 6
export const CaseRecordSchema: z.ZodType<CaseRecord>;
export const ReportedFactSchema: z.ZodType<ReportedFact>;
export const ConsentRecordSchema: z.ZodType<ConsentRecord>;
export const OcrCandidateSchema: z.ZodType<OcrCandidate>;
export const BriefSchema: z.ZodType<Brief>;
export const PrescriptionSchema: z.ZodType<Prescription>;
export const ApprovedInstructionSchema: z.ZodType<ApprovedInstruction>;
export const ReminderSchema: z.ZodType<Reminder>;
export const AuditEventSchema: z.ZodType<AuditEvent>;

export function createUuidV4(): string;
export function createCaseId(): string;
export function createConsentId(): string;
export function createAuditId(): string;
```

`ReportedFact` has `id`, `key`, string `value`, `source`, `confirmed`, `language`, optional `originalText`, and optional `draftLabel`. The schema requires `originalText` for `patient_audio`, `patient_text`, `caregiver` and `ocr_candidate` sources. `value` is always a string so numbers, strengths and units stay verbatim (R5.3). `CaseRecord` contains IDs and timestamps, the patient language tag, facts, consent records, transcripts/audio references, OCR candidates, red-flag answers and state, clinician observations, prescriptions, required intake keys, and audit events. Evidence references are opaque UUIDs rather than URLs. Concretely, `CaseRecord` has every field of the `plan.md` section 6 interface with the same names and enums (`id`, `createdAtISO`, `languageDetected`, `languagesSpoken`, `scriptsObserved`, `capabilityAtCapture`, `facts`, `originalAudioBlobId`, `transcriptOriginal`, `transcriptEnglish`, `translationStatus`, `ocrCandidates`, `redFlagState`, `clinicianStatus`), plus `answers` (question ID, answer value, audio blob ID, transcript status), `consentIds`, `prescriptions`, `provenance` and `auditEvents`.

```ts
export type RedFlagState = "triggered" | "negative_by_explicit_answer" | "unclear" | "not_screened";
export type RedFlagAnswer = "yes" | "no" | "unsure" | "unparseable" | "missing";
export type RedFlagEvidence =
  | { kind: "question"; questionId: string }
  | { kind: "phrase"; matchedText: string; start: number; end: number };
export type RedFlagResult = { state: RedFlagState; evidence: readonly RedFlagEvidence[] };

export function loadRedFlagPack(raw: unknown): RedFlagPack;
export function evaluateRedFlags(input: RedFlagInput): RedFlagResult;
export function routeRedFlags(result: RedFlagResult): RoutingDecision;
```

A pack contains strict question records with an ID, language-keyed text, and review status, plus language-keyed phrase lists and review status. `evaluateRedFlags` first returns `triggered` for any explicit yes or reviewed phrase match. It returns `negative_by_explicit_answer` only when every configured answer is explicit no and no phrase matched. Missing, unsure, unparseable, absent, or unreviewed-pack conditions return `unclear`. Text matching compares `s.normalize("NFC").toLowerCase()` on both sides; scripts without case are unaffected. Scripts that use spaces require non-letter boundaries; scripts without word separators use normalized substring matching. Phrase offsets are reported against the original transcript using JavaScript string offsets.

```ts
export type RoutingDecision =
  | { action: "emergency"; dialTarget: "tel:112"; evidence: readonly RedFlagEvidence[] }
  | { action: "clinician_review_unclear"; evidence: readonly RedFlagEvidence[] }
  | { action: "clinician_review"; evidence: readonly RedFlagEvidence[] };

export function compileBrief(caseRecord: CaseRecord, requiredKeys: readonly string[]): Brief;
```

`Brief` has only reported facts, clinician observations, evidence, unknowns, and red-flag state/evidence. Every model-produced item carries the literal label `AI-drafted`. Translated text is paired with original text. The compiler copies numbers, medicine names, and strengths from source text and never creates assessment, diagnosis, or plan sections.

```ts
export type MissingFieldResult = { ok: false; missing: readonly string[] };
export type ApprovedResult = { ok: true; value: ApprovedInstruction } | MissingFieldResult;
export function createApprovedInstruction(input: unknown): ApprovedResult;
export function buildReminder(instruction: ApprovedInstruction, greeting?: string): Reminder;

export function redact<T>(value: T): T;
export function apiPath(route: string, params: Record<string, unknown>): string;
```

`createApprovedInstruction` accepts only a prescription with clinician ID, approval timestamp, medicine name, strength, dose, frequency, duration or `until review`, and patient-language instruction text whose review status is `reviewed`, or `machine_draft` with `acknowledgedUnreviewed: true` set by the clinician (spec 07, requirement 4.3). It returns missing field names without exposing input values. `buildReminder` copies the approved medicine name, strength, and instruction exactly and may prepend only a reviewed fixed greeting. `redact` deep-copies values, preserves structural IDs/statuses, and replaces transcript, audio/photo references, medicine fields, names, phone numbers, and free-text values with `[redacted]`. `apiPath` accepts only fixed route templates and UUID parameters, rejects extra or non-UUID parameters, and emits a query string only for `GET /v1/cases`, where `status` must be a case-status enum value and `cursor` a UUID. Route templates are those in spec 06, requirement 1.1, plus `/v1/navigator/query`.

## Data Models

**Amendments A1 to A3 (18 November 2026, from S07).** `ReportedFact` gains `reviewStatus: z.enum(["drafted", "confirmed", "edited", "rejected"])` (default `drafted`), optional `clinicianValue: string` (required when `edited`; `value` never changes), and optional `evidenceRef: { answerId: uuid, audioBlobId?: uuid, span?: { start: int, end: int, text: string } }` (required for `patient_audio` and `patient_text`). `confirmed` stays and equals `reviewStatus` being `confirmed` or `edited`. `AuditEvent` gains optional `factKey`, `before` and `after` strings; `redact` replaces `before`, `after` and `clinicianValue`. **Amendment A4 (from S08):** `Prescription` gains `schedule: { timesOfDay: string[] (1-6, "HH:MM"), startDate: "YYYY-MM-DD", durationDays?: int 1-365, untilReview?: true }` with exactly one of `durationDays` or `untilReview`. The free-text `frequency` and `duration` stay for display. `dueTimes(schedule, from, to, timeZone)` is pure, uses `Intl.DateTimeFormat` for the zone, and returns sorted ISO instants.


- `ConsentRecord`: UUID, consent kind, granted boolean, recorded timestamp, and language. Microphone/camera and cloud-processing consent remain distinct.
- `OcrCandidate`: UUID, source photo reference, candidate text, original language, and `confirmed: false`; clinician approval is outside this package and must create an audit event.
- `Prescription`: UUID, clinician ID, approval timestamp, medicine name, strength, dose, frequency, duration-or-until-review, patient language, and reviewed instruction text.
- `AuditEvent`: UUID, timestamp, actor type/ID, action, case ID, and redacted-safe metadata. It records approval actions but never stores secrets or raw patient text in logs.
- `Brief`: strict sections only: `reportedFacts`, `clinicianObservations`, `evidence`, `unknowns`, and `redFlags`.
- All timestamps are ISO strings. All IDs generated by the package are UUID v4 strings. String fields containing patient content remain in case data but must pass through `redact` before logs or URLs.

## Correctness Properties

**Property 1.** For any valid registry entry, zod parsing succeeds, its review fields are present, and lookup preserves its canonical language data. _Validates: Requirements 1.1, 1.2_
**Property 2.** For any unknown or region-variant language tag, lookup uses normalized spelling for matching, preserves the exact requested tag in the record-only fallback, and never returns an English entry. _Validates: Requirements 1.3, 1.4_
**Property 3.** For any valid case model value, JSON round-tripping and schema parsing produce a deep-equal value, while an unknown object key is rejected. _Validates: Requirements 2.1, 2.2, 2.3_
**Property 4.** For any generated case, consent, or audit identifier, the result matches UUID v4 syntax and contains no supplied patient content. _Validates: Requirements 2.4_
**Property 5.** For any red-flag input, an explicit yes or reviewed phrase match yields `triggered`; otherwise an explicit-all-no input yields `negative_by_explicit_answer`, and every other input yields `unclear`. _Validates: Requirements 3.2, 3.3, 3.4, 3.5, 3.7_
**Property 6.** For any red-flag result, routing returns emergency only for `triggered`, clinician review for explicit-negative, and clinician review unclear for unclear/not-screened, with no routine or safe action. _Validates: Requirements 4.1, 4.2, 4.3, 4.4_
**Property 7.** For any case record compiled into a brief, the brief contains no assessment, diagnosis, or plan key, preserves source/original text alongside translations, and labels model-produced items `AI-drafted`. _Validates: Requirements 5.1, 5.2, 5.3_
**Property 8.** For any incomplete prescription, approved-instruction creation returns every missing required field and creates no instruction; for any complete prescription, the reminder preserves approved medicine and instruction text exactly. _Validates: Requirements 6.1, 6.2, 6.3_
**Property 9.** For any value passed to `redact`, the result is a non-mutating copy with sensitive/free-text fields replaced, and for any invalid route or parameter `apiPath` throws without emitting health data. _Validates: Requirements 7.1, 7.2_
## Error Handling

Malformed JSON data fails at the loader boundary with a generic validation error that excludes raw values. Unknown language and unreviewed red-flag packs degrade to record-only and unclear outcomes respectively. Invalid case data is rejected by strict schemas. Approval creation is a data result, not an exception, so callers can render missing fields. Invalid API routes and UUID parameters throw a generic programmer/configuration error. UUID generation throws only when the platform cannot provide a secure UUID source. No error includes transcript, OCR text, medicine data, or names.

## Testing Strategy

Use Vitest for schema, loader, normalization, routing, brief, reminder, redaction, and API-path unit tests. Use `fast-check` for the correctness properties above, with generated synthetic text and UUIDs only. Include fixtures for Hindi/Hinglish, Tamil, English, Arabic RTL, French, and Spanish; include mixed scripts, punctuation, case variants, `_` tags, region fallbacks, and strings at least 40% longer than English. Test red-flag evaluation offline with spies that prove no I/O is performed. Test that no snapshot or failure message contains synthetic health text. Run package typecheck, unit tests, lint, and the repository gates via `npm run gates` in implementation work.
