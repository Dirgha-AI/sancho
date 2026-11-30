# Implementation Plan: 07-clinician-review

Work package WP07. Commit after each top-level task with the prefix `WP07 <task number>:`. Allowed paths: `apps/web/src/clinician/`, `apps/web/src/ui/` (only to add generated shadcn components), `apps/web/src/i18n/strings/en.json` (clinician keys only), `tests/e2e/clinician.spec.ts`, and their tests. Do not edit `packages/core`, `apps/api` or `FINAL-PLAN.md`.

Property tests are mandatory in this spec. Each runs at least 200 cases with a fixed seed and uses synthetic values only.

Task 6 is blocked until the orchestrator merges amendments A1 to A3 from design.md into spec 02 and `packages/core`. If they are not merged, stop and report `blocked`.

- [x] 1. Add routes and demo identity in `apps/web/src/clinician/model/routes.ts`. Match `/clinician` and `/clinician/cases/<uuid>` only, and export `DEMO_CLINICIAN_ID`.
  - _Requirements: 6.1, 6.2_
  - [x] 1.1 Write a fast-check property for Property 12: for any clinician route, the demo profile has no name, registration or contact field, and the label is present.
    - _Requirements: 6.1, 6.2_

- [x] 2. Implement the queue model in `queue.ts`: `toQueueItems`, `sortQueue` and `ageHours`. Use `compileBrief` from `@sancho/core` for unknown counts.
  - _Requirements: 1.1, 1.2_
  - [x] 2.1 Write fast-check properties for Property 1 (ordering and filtering) and Property 2 (row content and age).
    - _Requirements: 1.1, 1.2_

- [ ] 3. Implement `CaseSource` in `source.ts`. The gateway source reads every `needs_review` page through `apiPath('/v1/cases', { status, cursor })`. The local source wraps the spec 04 Store. Bind the local source to the Store export when the spec 04 design is frozen. Until then, test against an in-memory fake that implements `LocalCaseStore`.
  - _Requirements: 1.1, 1.3_
  - [ ] 3.1 Write a fast-check property for Property 3: the gateway source and the local source return the same queue order for the same cases.
    - _Requirements: 1.3_

- [x] 4. Implement the fact view model in `facts.ts`: `chipFor` (exhaustive switch over `FactSource`), `findTranscriptSpan`, and the OCR candidate view with the label "Unconfirmed, from photo". Build the brief from `compileBrief` and the heading from catalog key `brief.title`.
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5_
  - [x] 4.1 Write fast-check properties for Property 4 (chip mapping and original text kept beside the translation) and Property 5 (OCR candidates are never facts without a decision).
    - _Requirements: 2.2, 2.3, 2.4_

- [ ] 5. Add clinician strings to `apps/web/src/i18n/strings/en.json` with the review flags required by spec 03. Use only neutral wording such as "AI-drafted intake brief", "clinician review" and "reminder".
  - _Requirements: 2.1, 2.6_
  - [ ] 5.1 Write a fast-check property for Property 6: no generated clinician string contains the whole words "diagnosis", "safe" or "routine". Patient transcript text is excluded.
    - _Requirements: 2.6_

- [ ] 6. Implement the fact decision function `applyFactDecision` in `facts.ts`. It may change only the decision fields from amendment A1, and it appends one audit event per decision.
  - _Requirements: 3.1, 3.2, 3.3_
  - [ ] 6.1 Write a fast-check property for Property 7: for any sequence of decisions, the original value and original text are unchanged, the status matches the last decision, and each decision adds one audit event with the previous and new values.
    - _Requirements: 3.1, 3.2, 3.3_

- [x] 7. Implement the prescription draft in `prescription.ts`: `copyOcrCandidate`, `confirmField`, `approvalState` and `previewReminder`. Preview calls `createApprovedInstruction` and then `buildReminder`, and writes nothing.
  - _Requirements: 4.1, 4.2, 4.3, 5.1, 5.2_
  - [x] 7.1 Write fast-check properties for Property 8 (enabled only when all required fields are filled and every OCR field is confirmed) and Property 9 (unreviewed languages need acknowledgement).
    - _Requirements: 4.2, 4.3, 5.1_
  - [x] 7.2 Write a fast-check property for Property 11: the dialog reminder text equals `buildReminder(instruction).text` exactly, and medicine name, strength and instruction text are unchanged.
    - _Requirements: 4.1, 5.2_

- [x] 8. Implement the approval flow in `approval.ts`: `nextApprovalStep` and `approveCase`. `approveCase` takes the literal `confirmedInDialog: true`. Use the gateway approve route when `approveOnGateway` is set, and otherwise the local path.
  - _Requirements: 5.1, 5.2, 5.3, 5.4_
  - [x] 8.1 Write a fast-check property for Property 10: approval runs only after `press_approve` then `dialog_confirm`, and a success yields one instruction, one audit event and status "approved".
    - _Requirements: 5.2, 5.3, 5.4_

- [ ] 9. Build the React screens in `apps/web/src/clinician/screens/`: `ClinicianLayout`, `QueuePage`, `CasePage`, `BriefPanel`, `FactRow`, `TranscriptPair`, `OcrCandidates`, `PrescriptionForm`, and `ApproveDialog` on the `ui/dialog.tsx` Base UI Dialog. Use `resolveString`, `applyDocumentLanguage` and `TierBadge` from spec 03. Lazy-load the screens from `App.tsx`. Use the spec 05 shared player for audio chips.
  - _Requirements: 1.1, 2.1, 2.2, 2.3, 2.4, 2.5, 4.1, 5.2, 6.1_
  - [ ] 9.1 Add `renderToStaticMarkup` tests for the labels, the "Demo clinician" label, `lang` and `dir` on source and translation, `type="button"` on every control, and the "Approve and create reminder" action being disabled until `approvalState` is enabled.
    - _Requirements: 2.3, 4.2, 5.1, 6.1_

- [x] 10. Wire the sign-in: demo mode selects `DEMO_CLINICIAN_ID` automatically. Show "Demo clinician" in the layout on every clinician route.
  - _Requirements: 6.1, 6.2_
  - [x] 10.1 Add a test that the demo session object has only `clinicianId` and `label` keys.
    - _Requirements: 6.2_

- [ ] 11. Add `tests/e2e/clinician.spec.ts`, which runs in demo mode against `vite preview`. Cover the queue order, the approval dialog's two actions, and the unconfirmed OCR label. Run `@axe-core/playwright` on the queue and case pages with zero serious or critical violations. At 360 by 640, check that no layout overflows. Assert that no URL contains case content.
  - _Requirements: 1.1, 2.4, 2.6, 5.2, 6.1_

- [ ] 12. Run `npm run gates` and `npx playwright test tests/e2e/clinician.spec.ts`. Confirm that `docs/licences.md` has no new row, since this spec adds no dependency. Write `orchestration/reports/WP07.md`.
  - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1, 3.2, 3.3, 4.1, 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 6.1, 6.2_
