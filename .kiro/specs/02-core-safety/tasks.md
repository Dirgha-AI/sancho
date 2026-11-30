# Implementation Plan: 02-core-safety

Work package WP02. Commit after each top-level task with the prefix `WP02 <task number>:`. The property tests are mandatory in this spec because it is the safety core; each one cites its design property and runs at least 200 cases with a fixed seed.

- [x] 1. Create the `@sancho/core` package structure and public exports under `packages/core/src`, with no DOM, network, storage, or provider imports.
  - _Requirements: 1.1-1.5, 2.1-2.4, 3.1-3.7, 4.1-4.4, 5.1-5.3, 6.1-6.3, 7.1-7.2_

- [x] 2. Implement the JSON-backed language registry, strict zod validation, canonical tag normalization, region fallback, and record-only unknown-language fallback. Add reviewed-status data fixtures for Hindi, Hinglish, Tamil, English, Arabic, French, and Spanish.
  - _Requirements: 1.1-1.5_
  - [x] 2.1. Add fast-check properties for case/underscore normalization, region fallback, and the absence of English fallback for unknown tags.
    - _Requirements: 1.3-1.4_

- [x] 3. Implement strict zod schemas and inferred types for `CaseRecord`, `ReportedFact`, `ConsentRecord`, `OcrCandidate`, `Brief`, `Prescription`, `ApprovedInstruction`, `Reminder`, and `AuditEvent`. Enforce source-dependent original text and UUID v4 ID factories.
  - _Requirements: 2.1-2.4_
  - [x] 3.1. Add round-trip, unknown-key rejection, source/original-text, and UUID property tests using synthetic values.
    - _Requirements: 2.2-2.4_

- [x] 4. Implement red-flag pack loading and the synchronous pure evaluator. Add reviewed question/phrase fixtures, explicit answer precedence, NFC/case folding, whole-word matching for spaced scripts, and substring matching for scripts without word separators.
  - _Requirements: 3.1-3.7_
  - [x] 4.1. Add fast-check properties covering trigger precedence, explicit-negative behavior, unclear outcomes, Unicode normalization, and match offsets.
    - _Requirements: 3.2-3.7_

- [x] 5. Implement deterministic routing from red-flag results to emergency, clinician-review, or clinician-review-unclear decisions. Keep the emergency decision free of asynchronous work and expose only `tel:112` as its dial target.
  - _Requirements: 4.1-4.4_
  - [x] 5.1. Add a property test proving every possible result maps to an allowed action and never to routine, safe, or no-action output.
    - _Requirements: 4.1-4.4_

- [x] 6. Implement the brief compiler with source-linked facts, original/English text pairs, clinician observations, evidence, OCR candidates marked unconfirmed, unknown required keys, red-flag evidence, and `AI-drafted` labels. Do not create assessment, diagnosis, or plan fields.
  - _Requirements: 5.1-5.3_
  - [x] 6.1. Add properties for source preservation, exact number/medicine/strength text preservation, draft labels, and forbidden-section absence.
    - _Requirements: 5.1-5.3_

- [x] 7. Implement approved-instruction validation, missing-field results, reviewed greeting lookup, and exact reminder generation from clinician-approved prescriptions only.
  - _Requirements: 6.1-6.3_
  - [x] 7.1. Add properties proving incomplete prescriptions cannot produce instructions and complete instructions cannot gain or change medicine text.
    - _Requirements: 6.1-6.3_

- [x] 8. Implement deep-copy redaction and fixed-template UUID-only `apiPath` construction. Cover transcripts, audio/photo references, medicine fields, names, phone numbers, free text, extra parameters, invalid UUIDs, and query-string rejection.
  - _Requirements: 7.1-7.2_
  - [x] 8.1. Add properties proving redaction does not mutate input and invalid paths cannot contain supplied health data.
    - _Requirements: 7.1-7.2_

- [x] 9. Add package-level integration tests, synthetic fixtures, typecheck/lint configuration as needed by the existing monorepo, and verify `npm run gates` without adding a dependency.
  - _Requirements: 1.1-1.5, 2.1-2.4, 3.1-3.7, 4.1-4.4, 5.1-5.3, 6.1-6.3, 7.1-7.2_

- [x] 10. Amendments A1 to A3 (work package WP02b). Add `reviewStatus`, `clinicianValue` and `evidenceRef` to `ReportedFact`, and `factKey`, `before` and `after` to `AuditEvent`, as the design's Data Models section describes. Extend `redact` to cover the new fields. Keep all earlier tests green.
  - _Requirements: 2.5, 2.6, 2.7_
  - [x] 10.1 Add properties: for any edited fact, `value` is unchanged and `clinicianValue` is set; for any audio or transcript fact, `evidenceRef` is present and its span text equals the transcript slice; for any audit event, `redact` removes `before` and `after`.
    - _Requirements: 2.5, 2.6, 2.7_

- [x] 11. Amendment A4 (work package WP02b). Add the structured `schedule` to `Prescription` and `ApprovedInstruction` and export `dueTimes` as the design describes.
  - _Requirements: 6.4_
  - [x] 11.1 Add properties: for any valid schedule and window, `dueTimes` returns sorted instants inside the window, one per listed time per day, none before `startDate` and none after the last day when `durationDays` is set; across a DST change in a zone that has one, no due time is duplicated or skipped.
    - _Requirements: 6.4_
