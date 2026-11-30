# Design: 05-voice-intake

## Overview

S05 builds the patient intake flow in `apps/web/src/intake`: language choice, red-flag questions first, voice or button answers with playback and re-record, a medicine label photo, and a completion summary. It also owns the emergency screen (`apps/web/src/emergency`) and the shared audio player (`apps/web/src/audio/player.ts`).

The flow rests on deterministic code. A pure reducer (`reduceIntake`) calls `evaluateRedFlags` and `routeRedFlags` from `@sancho/core` (spec 02). Nothing waits for ASR, translation, TTS, the avatar or the network before the emergency screen opens. Model output (transcripts, translations, OCR candidates) is stored as draft evidence beside its source.

Reused names, not redefined here:

- Spec 02: `RedFlagAnswer`, `RedFlagEvidence`, `RedFlagResult`, `RoutingDecision`, `evaluateRedFlags`, `routeRedFlags`, `loadRedFlagPack`, `CaseRecord`, `AnswerRecord` (from `answers`), `OcrCandidate`, `LanguageEntry`, `lookupLanguage`, `createCaseId`, `createUuidV4`, `apiPath`.
- Spec 03: `BigChoice`, `CHOICE_VALUES`, `ChoiceValue`, `TierBadge`, `StatusBanner`, `resolveString`, `ResolvedString`.
- Spec 04: `LocalStore` (`saveCase`, `saveMedia`, `setQueueState`), `createPendingWrites`, `QueueState`, `currentConsent`, `canOpenMicrophone`, `canSendToCloud`, `setRecordingActive`, `Route`/`navigate`, `EMERGENCY` route id `"emergency"`.
- Spec 06: `POST /v1/asr`, `/v1/translate`, `/v1/ocr`, the `{ result, provenance }` body, and `ErrorBody`.
- Spec 09: `AvatarSlot` props `screen` and `audio`, and `EMERGENCY_SCREEN_ID` from `apps/web/src/emergency/ids.ts`.

## Architecture

```mermaid
flowchart LR
  APP[App.tsx] -->|React.lazy| INT[IntakeScreen]
  APP -->|static import| EMG[EmergencyScreen]
  INT --> RED[reduceIntake, pure]
  RED --> CORE[core: evaluateRedFlags, routeRedFlags]
  RED -->|emergency step| EMG
  INT --> PLAY[audio/player.ts]
  PLAY --> AV[currentAudioElement, read by spec 09 AvatarSlot]
  INT --> REC[intake/recorder.ts: getUserMedia, MediaRecorder]
  REC --> STORE[S04 LocalStore: saveMedia, saveCase]
  INT --> TR["intake/transcribe.ts: apiPath /v1/asr, /v1/translate, /v1/ocr"]
  TR --> GW[spec 06 gateway]
```

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | `reduceIntake` enters the emergency step in the same call that records a "yes" answer. `EmergencyScreen` is a static import in `App.tsx`. The answer is saved after the screen opens. | R4.1 and R4.4. Offline emergency must not wait for a lazy chunk or the Store. |
| D2 | The red-flag pack (spec 02) is the only source of red-flag text and phrases. The question set stores only order and group. Red-flag question IDs match pack question IDs. | One source for review status. |
| D3 | "Stop" ends the flow and shows the summary. Unanswered red-flag questions give `not_screened` or `unclear`, so routing returns clinician review (unclear). | R2.5 and product-safety "unclear, clinician review". |
| D4 | A reviewed red-flag phrase in a late transcript opens the emergency screen whatever the current step is. The case is marked `triggered`. | Product-safety says "at once". R4.3 says "if still in the flow". See Q1 in the report. |
| D5 | Transcription and translation run only when the case queue state is `sent` and cloud consent is granted. | Spec 06 D2 rejects a provider call whose consent is not on a stored case. Spec 04 Q3 accepted the case upload before ASR. |
| D6 | The intake never calls `/v1/tts` at run time. Prompt audio is pre-generated, reviewed and listed in `public/prompts/manifest.json`. A question without audio shows text, and the microphone opens only on Speak. | R2.2. Keeps provider calls off the answer path. |
| D7 | `getUserMedia` runs only after `canOpenMicrophone` is true. Photos use `<input type="file" accept="image/*" capture="environment">` only after `currentConsent(...).granted.camera` is true. | Product-safety: no mic or camera before consent. The file input avoids a camera permission path in app code. |
| D8 | Translation runs only for tier `full_voice`, which is the tier spec 06 D6 allows for `translate`. | R5.2 says "the tier supports translation". Spec 06 is the only place that defines this. See Q3. |
| D9 | Button answers store `value` only, with no audio and `transcriptStatus: "none"`. | Yes, no and unsure need no transcript. |
| D10 | The summary status comes from the queue state only (`summaryStatus`). | R7.1 has exactly three statuses. |
| D11 | Only `player.ts` creates prompt and reminder `HTMLAudioElement`s. Spec 09 and spec 08 read `currentAudioElement()`. | Cross-spec contract (spec 05 owns the player). |
| D12 | The mic level meter uses its own `AudioContext` and `AnalyserNode`, separate from the avatar graph in spec 09. | The meter must not depend on avatar code. |

## Components and Interfaces

### Core additions (`packages/core`, new in S05, see Q5)

```ts
// packages/core/src/questions.ts
export const QUESTION_GROUPS = ["red_flag", "complaint", "duration", "medicines", "allergies"] as const;
export type QuestionGroup = (typeof QUESTION_GROUPS)[number];
export interface QuestionSpec { readonly id: string; readonly group: QuestionGroup; readonly answer: "yes_no" | "open"; readonly order: number; readonly promptKey: string }
export function loadQuestionSet(raw: unknown): readonly QuestionSpec[]; // zod, strict; sorted by group rank, then order; generic error
```

`packages/core/data/questions.json` holds the fixed list. Red-flag entries reuse the pack IDs. Text lives in spec 03 catalog keys `q.<id>`.

### Emergency (`apps/web/src/emergency/`)

```ts
// ids.ts (no React imports, so spec 09 can read it without loading intake)
export const EMERGENCY_SCREEN_ID = "emergency" as const;
export const EMERGENCY_DIAL_TARGET = "tel:112" as const;

// EmergencyScreen.tsx (static import in App.tsx)
export interface EmergencyScreenProps { readonly reason: RedFlagEvidence | null; readonly reasonText: ResolvedString; readonly message: ResolvedString; readonly onBack: () => void }
export function EmergencyScreen(props: EmergencyScreenProps): React.JSX.Element;
// One large <a href="tel:112"> labelled "Call 112". Renders no avatar, makes no network request, and uses no lazy chunk.
```

### Intake state (`apps/web/src/intake/machine.ts`, pure)

```ts
export type IntakeStep =
  | { readonly kind: "language" }
  | { readonly kind: "question"; readonly index: number; readonly phase: "prompting" | "ready" | "recording" | "review" }
  | { readonly kind: "photo" }
  | { readonly kind: "emergency" }
  | { readonly kind: "summary" };
export interface IntakeState {
  readonly caseId: string; readonly language: LanguageEntry; readonly questions: readonly QuestionSpec[];
  readonly step: IntakeStep; readonly answers: readonly AnswerRecord[]; readonly redFlag: RedFlagResult;
  readonly triggered: boolean; readonly micAvailable: boolean;
}
export type IntakeEvent =
  | { readonly type: "promptEnded" } | { readonly type: "speak" } | { readonly type: "back" } | { readonly type: "stop" }
  | { readonly type: "choice"; readonly value: ChoiceValue } // repeat is handled by the screen; stop maps to "stop"
  | { readonly type: "takeSaved"; readonly questionId: string; readonly audioBlobId: string }
  | { readonly type: "transcript"; readonly questionId: string; readonly status: "done" | "failed" | "waiting"; readonly transcriptOriginal?: string; readonly transcriptEnglish?: string; readonly provenance?: Provenance }
  | { readonly type: "micUnavailable" } | { readonly type: "phraseSeen"; readonly text: string };
export function reduceIntake(state: IntakeState, event: IntakeEvent): IntakeState; // no I/O
```

`reduceIntake` recomputes `redFlag` with `evaluateRedFlags` after every answer and calls `routeRedFlags`. Any `emergency` action moves the step to `emergency` and sets `triggered`. A `phraseSeen` event for a reviewed phrase does the same from any step (D4).

### Effects and persistence (`apps/web/src/intake/`)

```ts
// caseBuilder.ts (pure)
export function buildCaseRecord(state: IntakeState, consent: ConsentRecord | null, now: Date): CaseRecord;
// languageDetected and capabilityAtCapture come from state.language. Answers and redFlag state are copied.

// commit.ts
export async function commitTake(deps: { saveMedia: LocalStore["saveMedia"]; pending: { add(r: CaseRecord, s: QueueState): void } }, input: { caseId: string; questionId: string; kind: "audio"; bytes: Uint8Array; mime: string; record: CaseRecord; queueState: QueueState }): Promise<{ audioBlobId: string; persisted: boolean }>;
// Resolves after saveMedia succeeds, or after the pending map takes the record on a quota error. The screen moves on only after this resolves (R3.2).
```

### Recording and prompts

```ts
// recorder.ts
export const MAX_TAKE_MS = 60000;
export function pickRecordingMime(isSupported: (type: string) => boolean): "audio/webm;codecs=opus" | "audio/mp4" | null;
export interface Take { readonly bytes: Uint8Array; readonly mime: string; readonly durationMs: number }
export function requestMicrophone(getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>): Promise<MediaStream | null>; // null on any failure (R3.4)
export function startTake(stream: MediaStream, opts: { onLevel: (rms: number) => void; onRemaining: (ms: number) => void }): { stop(): Promise<Take> };
// Stops itself at MAX_TAKE_MS and sets durationMs to MAX_TAKE_MS. Level meter uses an AnalyserNode (D12).

// apps/web/src/audio/player.ts
export function promptAvailable(tag: string, questionId: string, manifest: ReadonlySet<string>): boolean;
export function playPrompt(url: string): Promise<"ended" | "error" | "stopped">; // never rejects
export function stopPrompt(): void;
export function currentAudioElement(): HTMLAudioElement | null;
```

### Transcription and OCR (`apps/web/src/intake/transcribe.ts`)

```ts
export type ProviderOutcome<T> = { readonly ok: true; readonly value: T; readonly provenance: Provenance } | { readonly ok: false; readonly reason: "consent" | "unavailable" | "failed" };
export function transcribeAnswer(input: { consentId: string; languageTag: string; audio: Uint8Array; signal: AbortSignal; fetch?: typeof fetch }): Promise<ProviderOutcome<{ transcript: string }>>;
// POST apiPath("/v1/asr", {}) with { consentId, languageTag, audioBase64 }. Base64 is built in chunks with btoa.
export function translateAnswer(input: { consentId: string; languageTag: string; text: string; signal: AbortSignal; fetch?: typeof fetch }): Promise<ProviderOutcome<{ text: string }>>; // target "en"
export function readLabel(input: { consentId: string; languageTag: string; image: Uint8Array; signal: AbortSignal; fetch?: typeof fetch }): Promise<ProviderOutcome<{ candidates: readonly string[] }>>;
// Maps 403 to "consent", 503 and 422 to "unavailable", everything else to "failed". Error bodies are not read into state.
```

### Photo (`apps/web/src/intake/photo.ts`)

```ts
export const PHOTO_MAX_SIDE = 1600;
export function fitWithin(width: number, height: number, maxSide?: number): { width: number; height: number }; // never upscales
export function compressPhoto(file: Blob): Promise<{ bytes: Uint8Array; mime: "image/jpeg" }>; // createImageBitmap, canvas, toBlob JPEG
```

### Summary (`apps/web/src/intake/summary.ts`)

```ts
export type SummaryStatus = "saved_on_phone" | "waiting_for_network" | "sent_to_clinician";
export function summaryStatus(queueState: QueueState): SummaryStatus;
// local_only and rejected -> saved_on_phone; queued -> waiting_for_network; sent -> sent_to_clinician (Q4 for rejected)
export function waitingAnswers(answers: readonly AnswerRecord[]): readonly string[]; // questionIds with transcriptStatus "waiting" or "failed"
```

### Screens

`IntakeScreen.tsx` is the route container, loaded with `React.lazy`. It holds `LanguagePicker` (lists the registry demo languages first, shows `TierBadge`, and offers "My language is not listed" with `und`), `QuestionView` (prompt text, Replay, Back, Stop, `BigChoice` for yes-no, Speak and record controls), `PhotoStep`, and `SummaryView`. It passes `screen="intake"` and `audio={currentAudioElement()}` to `AvatarSlot`.

## Data Models

- **`AnswerRecord`** (spec 02 `answers`, with amendment A4 requested in Q2):
  `questionId`, `language`, `value: "yes" | "no" | "unsure" | "spoken" | "missing"`, `inputMode: "button" | "voice"`, `audioBlobId?` (UUID, from the Store), `transcriptStatus: "none" | "waiting" | "done" | "failed"`, `transcriptOriginal?`, `transcriptEnglish?`, `translationStatus?: "none" | "waiting" | "done" | "failed"`, `provenance?: Provenance`, `answeredAtISO`.
- **`Provenance`** (named in spec 06 Data Models; spec 02 must add `ProvenanceSchema`, see Q2): `provider`, `model`, `language`, `consentId`, `timestamp`, `retentionNote`.
- **`OcrCandidate`** (spec 02): `confirmed: false`, `candidate`, `language`, source photo `blobId`. The UI always labels it "Unconfirmed".
- **Capture fields on `CaseRecord`:** `languageDetected` and `capabilityAtCapture` are set when the language is chosen (R1.3). `languagesSpoken` lists the tags used in answers.
- **Media rows** (spec 04): audio is `kind: "audio"`, one row per question. Re-recording deletes the old row for that question before the new one is written.
- **Prompt manifest:** `public/prompts/manifest.json`, a list of `"<tag>/<questionId>"` strings. The file is generated when prompt audio is reviewed.

## Correctness Properties

**Property 1.** For any registry and any choice of a listed language or "not listed", the list shows demo languages first with each entry's own tier, and "not listed" creates a `record_only` case with the chosen tag or `und`, storing `languageDetected` and `capabilityAtCapture`. _Validates: Requirements 1.1, 1.2, 1.3_
**Property 2.** For any question set and any sequence of answers and Back presses, the asked order is red-flag questions first, then complaint, duration, medicines and allergies, each in set order, and Back never skips a question. _Validates: Requirements 2.1, 2.5_
**Property 3.** For any sequence of prompt-ended, prompt-failed, Speak and Stop events, the microphone opens only after "ended" or Speak, and never while a prompt plays. _Validates: Requirements 2.2, 2.3_
**Property 4.** For any `BigChoice` press on a yes-no question, the stored value is `yes`, `no` or `unsure`, `repeat` and `stop` create no answer, and an unanswered question stores `missing`. _Validates: Requirements 2.4, 2.5_
**Property 5.** For any sequence of recordings on one question, only the last `audioBlobId` remains on that answer, the earlier media row is deleted, and the screen advances only after `commitTake` resolves. _Validates: Requirements 3.2, 3.3_
**Property 6.** For any `getUserMedia` rejection, no recording starts, `micAvailable` becomes false, and the flow continues with button answers only. _Validates: Requirements 3.4_
**Property 7.** For any media-type support map, `pickRecordingMime` returns the WebM/Opus type when supported and MP4 otherwise, and any take stops at 60000 ms. _Validates: Requirements 3.1_
**Property 8.** For any red-flag answer set containing "yes", `reduceIntake` enters the emergency step in the same synchronous call, and `evaluateRedFlags` and `routeRedFlags` perform no I/O (proven with spies). _Validates: Requirements 4.1, 4.4_
**Property 9.** For any transcript containing a reviewed red-flag phrase, from any step, the state becomes `triggered` and the emergency step is entered. _Validates: Requirements 4.3_
**Property 10.** For any ASR outcome, the answer keeps the original-language transcript with provenance, or is `failed`. When ASR is unavailable (offline, no cloud consent, case not `sent`, or tier not supported), the status is `waiting` and no other language is stored. _Validates: Requirements 5.1, 5.3, 5.4_
**Property 11.** For any `full_voice` answer with a successful translation, `transcriptEnglish` is stored beside `transcriptOriginal`, and `transcriptOriginal` is unchanged. _Validates: Requirements 5.2_
**Property 12.** For any image, `compressPhoto` returns a longest side of 1600 px or less and never upscales, and for any OCR response every candidate has `confirmed: false`. No code path reads pill colour or shape. _Validates: Requirements 6.1, 6.2, 6.3_
**Property 13.** For any queue state and answer list, `summaryStatus` returns exactly one of the three statuses, and `waitingAnswers` returns exactly the questions whose transcript status is `waiting` or `failed`. _Validates: Requirements 7.1, 7.2_

## Error Handling

- **Quota on save.** `commitTake` adds the record to the in-memory pending map. The banner `storage_pending` shows, and `IntakeScreen` does not start the next recording until the map flushes (spec 04 cross-spec rule).
- **Mic failure.** `micAvailable` is false. The question view shows "Microphone is not available. Use the buttons." Button answers still work.
- **Prompt failure.** `playPrompt` resolves "error". Text stays visible, and the microphone waits for Speak.
- **Provider failure.** `ProviderOutcome` maps to the answer's `transcriptStatus`. Retry is a tap or the next `online` event. No provider error text is shown or logged.
- **Emergency.** No error path blocks `EmergencyScreen`. A missing reviewed message shows the notice from spec 03 with the "Call 112" control still rendered.
- **Logs.** No intake module writes to the console. Errors carry codes only (product-safety: no health data in logs).

## Testing Strategy

- **Property tests (mandatory, `apps/web/src/intake/__tests__/*.property.test.ts`, fast-check, 200 runs, fixed seed):** Properties 1 to 13. Synthetic inputs only. The emergency property (8) and the no-I/O check use spies on `fetch`, `localStorage` and `getUserMedia`.
- **Vitest unit tests (node):** `fitWithin`, `pickRecordingMime`, `summaryStatus`, `buildCaseRecord`, `loadQuestionSet`, `transcribeAnswer` with a stubbed `fetch`. Tests check that error bodies never reach state.
- **Playwright (Chromium, `tests/e2e/intake.spec.ts`), against `vite preview`:** fake media devices (`--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`). Checks:
  - No `getUserMedia` call and no `/v1/` request before consent.
  - Offline after load: answer "yes" to a red flag, and the emergency screen with `tel:112` appears with no network request.
  - A `/v1/asr` route stub returns a fixture transcript for Hindi. Tamil is checked for the not-supported path.
  - axe on the intake, emergency and summary screens at 360 by 640, with 4x CPU throttling and slow 3G. Zero serious or critical violations.
- **Budget:** the intake chunk is outside the initial route. `EmergencyScreen` is inside it, and `npm run size` keeps the initial route at or below 200 KB gzip.
- **Commands:** `npm run typecheck`, `npm test -w apps/web`, `npm run e2e -w apps/web` (Playwright starts and stops its own server), and `npm run gates` at the end of WP05.
