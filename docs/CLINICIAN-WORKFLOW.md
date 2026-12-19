# Clinician workflow

This page documents the clinician workspace slice added for workflow breadth:
per-fact review, SOAP notes and templates, orders/labs/meds sections with
linked evidence quotes, simple slot scheduling, two-step approval, queue
handoff and role inboxes, PHI-redacted handoff summaries, and offline queue
read.

The workspace is still clinician-in-the-loop only. Templates and section
labels are drafting aids; they never approve, prescribe, or diagnose without
an explicit clinician action. Synthetic fixtures are used in tests and demos.

## Surfaces

- **Inbox and role inbox** (`/clinician`): the existing triage inbox remains
  the front door. Below it, the role inbox filters queue items by role
  (`clinician`, `supervisor`) and hands an item to the other role. Handoff
  writes a `queue_handoff` audit event in the model; the role inbox renders
  only queue metadata (case id, flag label, status, language), never patient
  words.
- **Case workspace** (`/clinician/cases/:id`): keeps the audio evidence,
  brief playback, structured prescription form, FHIR export and audit
  timeline. The new `ClinicianWorkflow` section adds:
  - **Per-fact review**: every fact row has Confirm, Edit (inline value) and
    Reject controls. Actions preserve the original fact value and evidence
    link, and append `fact_confirmed` / `fact_edited` / `fact_rejected` audit
    events.
  - **SOAP note**: four labelled sections plus blank, respiratory review and
    follow-up templates. Saving a non-empty note appends
    `soap_note_updated` with the filled-section count.
  - **Orders, labs and meds**: three separate sections; each new item can
    carry a linked evidence quote and optional reference. Adding an item
    appends `section_item_added` with structural flags only.
  - **Scheduling**: a simple date/start/end slot form, 08:00–18:00 opening
    window, overlap refusal and `schedule_booked` audit entry.
  - **Two-step approval**: Request approval → second, different clinician
    sign-off. Unsigned signers, same-signer attempts, sign-off before request
    and cancelling an approved case are refused. Successful request, second
    sign-off and cancel actions append audit events.
  - **Handoff summary**: a plain-text summary built from patient words, the
    SOAP note and linked evidence quotes. Structured identifiers are redacted
    before display; the UI states that names and addresses are not covered.

## Keyboard, aria and 320px layout

All workflow controls are native `button`, `input`, `select` and `textarea`
elements with explicit `type="button"` where applicable, visible labels or
`aria-label`s, `role="group"` for the role filter, `role="status"` / `role="alert"`
for outcome messages, and `focus-visible` outlines. The layout uses
`min-w-0`, `break-words`, responsive `sm:` / `lg:` grids and wrapping button
rows so the workspace stacks cleanly at 320px without fixed wide widths.

## Offline read

The clinician inbox saves a queue snapshot to browser storage
(`sancho.clinician.offline.v1`) after a successful store read. The snapshot
contains queue metadata only: case id, role, status, red-flag state,
timestamp and language. Transcript and raw patient words are not stored; an
optional free-text handoff note is passed through the structured-identifier
redactor. When the case store read fails, the inbox renders the last saved
snapshot (labelled as offline) instead of falling back to demo fixtures. A
corrupt or missing snapshot is ignored safely.

## PHI redaction scope

Handoff summaries and offline notes use the existing structured-identifier
redactor (`Aadhaar`, `PAN`, `phone`, `email`). The redaction pack is
`machine_draft`; names and addresses are not covered and this slice makes no
full de-identification claim. Audit events carry structural metadata only
(booleans and counts), never free-text patient values.

## Audit events

Workflow actions append structural `AuditEvent` entries to the case audit
timeline:

| Action | Trigger |
| :--- | :--- |
| `fact_confirmed`, `fact_edited`, `fact_rejected` | Per-fact review |
| `soap_note_updated` | Save SOAP note |
| `section_item_added` | Add order, lab or medicine item |
| `schedule_booked` | Book a free slot |
| `approval_requested` | First step of two-step approval |
| `approval_second_signed` | Second, different clinician sign-off |
| `approval_cancelled` | Cancel a pending approval |
| `approval_refused` | Refused unsigned/same-signer/early/approved action |
| `queue_handoff` | Hand off a queue item to another role |

## Verification

Targeted commands used for this slice:

```sh
npx vitest run apps/web/src/clinician --root apps/web
npx vitest run apps/web/src/clinician/model/workflow.test.ts apps/web/src/clinician/screens/ClinicianWorkflow.test.tsx --root apps/web
npm run typecheck -w apps/web
node scripts/check-docs.mjs
```

The queue performance budget is asserted in the workflow tests: sorting and
filtering a 2,000-item fixture must complete under 500 ms, and rendering a
300-item role inbox fixture with `renderToStaticMarkup` must complete under
1500 ms on the shared 2-core host.

## Remaining / not run in this slice

- Browser axe scan, 320/768/1440 screenshots and Playwright e2e were not run
  here (no browser runtime in this worker). Run the existing clinician e2e
  specs plus an axe pass on `/clinician` and the case workspace before
  release.
- Clinician dictation remains a stub (`voiceIntent` model only); no live ASR
  or microphone flow is wired into these controls.
- Workflow state (SOAP note, section entries, slots, two-step approval,
  handoffs) is client-side in this slice and is not yet persisted through the
  case-store API; only audit entries appended to the case record follow the
  existing save path.
- i18n: new clinician strings are English `reviewed`; hi/ta/ar entries are
  English `machine_draft` until localized copy is reviewed.
