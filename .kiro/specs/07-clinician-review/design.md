# Design: 07-clinician-review

## Overview

The `/clinician` screens in `apps/web` turn an AI-drafted intake into a clinician decision. The decision logic lives in `apps/web/src/clinician/model/` as pure TypeScript with no React or DOM imports, so Vitest tests it in node mode. React screens in `apps/web/src/clinician/screens/` only render the model and call its functions. Brief compilation, approval validation, reminder text, redaction and API paths come from `@sancho/core` (spec 02). Cases come from the gateway (spec 06) when online and from the local Store (spec 04) in demo mode and offline.

Three changes to earlier specs are needed before WP07 builds. They are listed under Data Models as amendments A1 to A3. Spec 07 does not edit `packages/core`.

## Architecture

```mermaid
flowchart LR
  GW[Gateway: GET and POST /v1/cases, POST /v1/cases/:id/approve] --> SRC[CaseSource]
  LOCAL[Spec 04 Store: demo and offline] --> SRC
  SRC --> QUEUE[queue model: toQueueItems, sortQueue]
  SRC --> CASE[case model: facts, PrescriptionDraft]
  CORE[core: compileBrief, createApprovedInstruction, buildReminder, apiPath] --> CASE
  CASE --> UI[Screens: QueuePage, CasePage, ApproveDialog]
  UI -- "dialog confirm only" --> APPROVE[approveCase]
  APPROVE --> SRC
  AUDIO[Spec 05 shared player] --> UI
  I18N[Spec 03 resolveString, applyDocumentLanguage] --> UI
```

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | Logic lives in `apps/web/src/clinician/model/` with no React imports. Screens live in `apps/web/src/clinician/screens/`. | R1 to R5 need unit and property tests without a DOM. |
| D2 | `approveCase` takes `confirmedInDialog: true` (a literal type). Its only call site is the dialog's confirm handler. `nextApprovalStep` reaches `approving` only from `confirming`. | R5.2 and R5.4: no code path approves on one action. |
| D3 | The queue fetches every page of `needs_review` and sorts on the client. | Gateway list (spec 06) returns 20 items per page and has no sort. Server order cannot put `triggered` cases first across pages. |
| D4 | `matchClinicianRoute(pathname)` matches `/clinician` and `/clinician/cases/<uuid>`, like spec 03 D4 does for `/design`. No router library is added. | Routing is not in FINAL-PLAN section 4. Open question Q2. |
| D5 | Online cases come from the gateway. Demo mode and offline reads come from the local Store. | R1.3. |
| D6 | Approval calls `POST /v1/cases/:id/approve` when the case is synced and online. Otherwise the web app calls core `createApprovedInstruction`, saves the result in the local Store and queues the case for sync. Both paths use the same core function. | R5.3 says "Gateway or core". Open question Q3. |
| D7 | Fact decisions are saved with the case through `POST /v1/cases`, which appends the new audit events (spec 06 D8). The original `ReportedFact` is never overwritten. | R3.3. Needs amendment A1. |
| D8 | The draft prescription is a 07-local type that records the source of each field. It converts to core `Prescription` only at approval. The draft stays in memory (open question Q5). | Core `Prescription` has no per-field source. A draft is not an approved record. |
| D9 | The reminder preview calls `createApprovedInstruction` and then `buildReminder` on the draft. Neither writes anything. | R5.2 shows the exact text before approval. Both functions are pure. |
| D10 | Clinician UI strings are English catalog keys read through spec 03 `resolveString`. Patient text appears verbatim, with its own `lang` and `dir` from the registry. | The clinician view is English. Patient text must not be translated or changed. |
| D11 | The demo clinician is a fixed `DEMO_CLINICIAN_ID` (a UUID v4 constant) with the label "Demo clinician". It has no name, registration or contact fields. | R6.1 and R6.2. |

## Components and Interfaces

```ts
// clinician/model/routes.ts
export type ClinicianRoute = { readonly kind: "queue" } | { readonly kind: "case"; readonly caseId: string };
export function matchClinicianRoute(pathname: string): ClinicianRoute | null; // case IDs must be UUID v4
export const DEMO_CLINICIAN_ID: string;

// clinician/model/queue.ts
export interface QueueItem {
  readonly id: string; readonly languageTag: string; readonly redFlagState: RedFlagState;
  readonly createdAtISO: string; readonly unknownCount: number;
}
export function toQueueItems(cases: readonly CaseRecord[]): QueueItem[];
// Keeps clinicianStatus "needs_review". unknownCount = compileBrief(c, c.requiredKeys).unknowns.length.
export function sortQueue(items: readonly QueueItem[]): QueueItem[];
// Order: triggered, then unclear, then the rest. Oldest first inside each group. Stable.
export function ageHours(createdAtISO: string, now: Date): number;

// clinician/model/source.ts
export interface CaseSource {
  listNeedsReview(): Promise<readonly CaseRecord[]>; // every page from the gateway, or the local Store
  get(id: string): Promise<CaseRecord | undefined>;
  save(record: CaseRecord): Promise<void>;
}
export function createGatewaySource(fetchFn: typeof fetch, origin: string): CaseSource; // paths from apiPath only
export function createLocalSource(store: LocalCaseStore): CaseSource; // LocalCaseStore = spec 04 Store, bound at WP07 start

// clinician/model/facts.ts
export type FactChip = "audio" | "transcript" | "photo" | "caregiver" | "clinician";
export function chipFor(source: FactSource): FactChip; // exhaustive, one to one
export type FactDecision =
  | { readonly kind: "confirm" } | { readonly kind: "reject" } | { readonly kind: "edit"; readonly value: string };
export function applyFactDecision(
  record: CaseRecord, factId: string, decision: FactDecision,
  actor: { readonly clinicianId: string; readonly now: string }, newAuditId: () => string,
): { readonly record: CaseRecord; readonly event: AuditEvent }; // throws on unknown factId
export function findTranscriptSpan(transcript: string, originalText: string): { start: number; end: number } | null;

// clinician/model/prescription.ts
export type DraftFieldName = "medicineName" | "strength" | "dose" | "frequency" | "duration" | "instructionText";
export interface DraftField { readonly value: string; readonly source: "typed" | "ocr_candidate"; readonly confirmed: boolean }
export interface PrescriptionDraft {
  readonly caseId: string; readonly languageTag: string;
  readonly fields: Readonly<Record<DraftFieldName, DraftField>>; // duration value may be "until review"
  readonly acknowledgedUnreviewed: boolean;
}
export function copyOcrCandidate(draft: PrescriptionDraft, field: DraftFieldName, candidate: OcrCandidate): PrescriptionDraft;
// Copies candidate text verbatim, sets source "ocr_candidate" and confirmed false.
export function confirmField(draft: PrescriptionDraft, field: DraftFieldName): PrescriptionDraft;
export function approvalState(draft: PrescriptionDraft, registry: readonly LanguageEntry[]): {
  readonly enabled: boolean; readonly missing: readonly DraftFieldName[];
  readonly unconfirmed: readonly DraftFieldName[]; readonly needsAcknowledgement: boolean;
};
export function previewReminder(input: {
  readonly draft: PrescriptionDraft; readonly clinicianId: string; readonly now: string;
  readonly registry: readonly LanguageEntry[];
}): { readonly ok: true; readonly instruction: ApprovedInstruction; readonly reminder: Reminder }
  | { readonly ok: false; readonly missing: readonly string[] };
// Calls createApprovedInstruction, then buildReminder. Writes nothing.

// clinician/model/approval.ts
export type ApprovalStep = "idle" | "confirming" | "approving" | "approved";
export type ApprovalEvent = "press_approve" | "dialog_confirm" | "dialog_cancel" | "saved" | "failed";
export function nextApprovalStep(step: ApprovalStep, event: ApprovalEvent): ApprovalStep;
export function approveCase(
  input: { readonly caseId: string; readonly draft: PrescriptionDraft; readonly clinicianId: string;
    readonly now: string; readonly confirmedInDialog: true; readonly registry: readonly LanguageEntry[] },
  deps: { readonly source: CaseSource; readonly approveOnGateway: ((caseId: string, body: unknown) => Promise<ApprovedInstruction>) | null;
    readonly newAuditId: () => string },
): Promise<{ readonly record: CaseRecord; readonly instruction: ApprovedInstruction }>;
// Refuses with incomplete_approval fields when approvalState is not enabled.
// Sets clinicianStatus "approved" and appends one AuditEvent.
```

Screens: `ClinicianLayout` (header with the "Demo clinician" label and the `lang` and `dir` of the active UI), `QueuePage`, `CasePage` with `BriefPanel` (heading from catalog key `brief.title`, "AI-drafted intake brief"), `FactRow` (value, decision status, source chip), `TranscriptPair` (original and English side by side), `OcrCandidates` (label "Unconfirmed, from photo" next to the source image), `PrescriptionForm`, and `ApproveDialog` (Base UI Dialog from `apps/web/src/ui/dialog.tsx`, showing the `previewReminder` text). The `FactRow` chip calls the spec 05 shared player for an `audio` fact. For a `transcript` fact it highlights `findTranscriptSpan` in the original transcript. Screens are lazy-loaded from `App.tsx` and never enter the initial route.

## Data Models

Used from spec 02, unchanged: `CaseRecord` (including `requiredKeys`), `ReportedFact`, `OcrCandidate`, `Prescription`, `ApprovedInstruction`, `Reminder`, `Brief`, `AuditEvent`, `FactSource`, `RedFlagState`.

Local to spec 07, in memory: `PrescriptionDraft` and `DraftField` (above).

Amendments required in spec 02 before WP07 starts. The orchestrator decides, and WP07 never edits `packages/core`:

```ts
// A1: ReportedFact gains
clinicianDecision: "none" | "confirmed" | "edited" | "rejected"; // default "none"
clinicianValue?: string;                                         // set only when "edited"
// A2: ReportedFact gains, for evidence links (R2.2)
evidenceRef?: string;                                            // audio blob ID or answer ID, UUID v4
span?: { start: number; end: number };                           // offsets in transcriptOriginal
// A3: AuditEvent metadata may hold previous and new fact values, stored encrypted in the Store.
//     redact() still removes them from logs and URLs.
```

Audit events for fact changes use the actions `fact_confirmed`, `fact_edited`, `fact_rejected` and `prescription_approved`. Approval events also record whether an unreviewed-language acknowledgement was given.

## Correctness Properties

**Property 1.** For any list of cases, `sortQueue(toQueueItems(cases))` contains only `needs_review` cases, lists every `triggered` case before every `unclear` case, lists those before every other case, and orders each group by ascending `createdAtISO`. _Validates: Requirements 1.1, 1.2_
**Property 2.** For any case, its `QueueItem` shows the same language tag, red-flag state and unknown count as the case, and `ageHours` returns the elapsed hours from `createdAtISO` to `now`. _Validates: Requirements 1.1_
**Property 3.** For any case list, the gateway source and the local source return the same queue order, so demo mode and online mode show the same triage. _Validates: Requirements 1.3_
**Property 4.** For any `ReportedFact`, `chipFor` returns one chip that depends only on `source`, and the original `originalText` is shown unchanged next to any English translation with `lang` and `dir` from the registry. _Validates: Requirements 2.2, 2.3_
**Property 5.** For any OCR candidate, the rendered candidate carries the label "Unconfirmed, from photo" and is never placed in `facts` without a clinician decision. _Validates: Requirements 2.4_
**Property 6.** For any clinician-facing string the app generates, no whole word matches "diagnosis", "safe" or "routine", while patient transcript text is excluded from the check. _Validates: Requirements 2.6_
**Property 7.** For any fact and any sequence of confirm, edit and reject decisions, the original `value` and `originalText` are unchanged, the decision status matches the last decision, and each decision adds exactly one `AuditEvent` holding the previous and new values. _Validates: Requirements 3.1, 3.2, 3.3_
**Property 8.** For any draft, `approvalState` is enabled exactly when every required field is filled and every `ocr_candidate` field is confirmed, and `approveCase` never writes when it is not enabled. _Validates: Requirements 4.2, 5.1_
**Property 9.** For any draft in a language whose registry `medicineInstructions` review is not `reviewed`, `approvalState` is enabled only when `acknowledgedUnreviewed` is true. _Validates: Requirements 4.3_
**Property 10.** For any sequence of approval events, `approveCase` runs only after `press_approve` followed by `dialog_confirm`, and a successful approval yields one `ApprovedInstruction`, one `AuditEvent` and `clinicianStatus` "approved". _Validates: Requirements 5.2, 5.3, 5.4_
**Property 11.** For any complete draft, the dialog text equals `buildReminder(instruction).text` for the instruction from `previewReminder`, character for character, and medicine name, strength and instruction text are copied without change. _Validates: Requirements 4.1, 5.2_
**Property 12.** For any demo render of a clinician route, the "Demo clinician" label is present, and the demo profile has no name, registration or contact field. _Validates: Requirements 6.1, 6.2_

## Error Handling

- Gateway list or get fails: the queue shows the local Store cases and a notice "Showing cases saved on this device". It does not show an empty queue as if it were complete.
- Save conflict (409): the screen reloads the case and shows "This case changed elsewhere. Reload before deciding." No decision is lost silently.
- Approval refused (422 `incomplete_approval`): the screen lists the fields by name and keeps the draft.
- Approval offline: the local path runs and the case stays queued for sync. The screen says so.
- Audio missing for an `audio` fact: the chip is disabled with a notice. The transcript remains available.
- Unknown case ID: "Case not found", with a link back to the queue.
- No message contains transcript, medicine or name text. Errors use catalog keys.

## Testing Strategy

- **Vitest, node mode**: unit tests for every model function, plus route matching and the exhaustive `chipFor` switch.
- **fast-check**: Properties 1 to 12 as mandatory sub-tasks, at least 200 runs each with a fixed seed. Generators use synthetic values only (UUIDs, fixed names such as "Test Medicine A").
- **Component render**: `renderToStaticMarkup` checks for the labels, the "Demo clinician" label, `lang` and `dir` attributes, and button types.
- **Playwright (`tests/e2e/clinician.spec.ts`)**: runs in demo mode against `vite preview`. It runs `@axe-core/playwright` on the queue and case pages with zero serious or critical violations, and checks the 360 by 640 layout. The test asserts that no URL contains a case field.
- **Snapshots**: none for case or fixture data.
- **Gates**: `npm run gates`, and `npx playwright test tests/e2e/clinician.spec.ts`. No new dependency is added, so `docs/licences.md` is unchanged.
