# Implementation Plan: 05-voice-intake

Work package WP05. Commit after each top-level task with the prefix `WP05 <task number>:`, for example `WP05 3: add language list`. Property tests are mandatory in this spec (fast-check, 200 runs, fixed seed). Never run a dev server, `vite` or a watcher. Use only zod, Dexie (through the spec 04 store), Base UI, shadcn/ui, Phosphor icons, Vitest, fast-check, Playwright and `@axe-core/playwright`. Add no new dependency. Task 1.1 needs the orchestrator to approve the `packages/core` write first (report Q5). Task 5.2 needs `LocalStore.deleteMedia` from spec 04 (report Q6). Stop and report `blocked` if either is missing.

- [ ] 1. Question set and emergency identifiers
  - [x] 1.1 Add `packages/core/src/questions.ts` with `QUESTION_GROUPS`, `QuestionSpec`, `loadQuestionSet` (strict zod, sorted by group rank then order, generic error) and `packages/core/data/questions.json`. Export them from the package index. Red-flag entries reuse spec 02 pack IDs.
    - _Requirements: 2.1_
  - [x] 1.2 Add `apps/web/src/emergency/ids.ts` exporting `EMERGENCY_SCREEN_ID = "emergency"` and `EMERGENCY_DIAL_TARGET = "tel:112"`. Import no React code.
    - _Requirements: 4.2_
  - [ ] 1.3 Property test for Property 2: for any question set and any answer and Back sequence, the asked order is red-flag first, then complaint, duration, medicines, allergies, each in set order, and Back never skips a question.
    - _Requirements: 2.1, 2.5_

- [ ] 2. Pure intake reducer and case builder
  - [x] 2.1 Add `apps/web/src/intake/machine.ts` with `IntakeStep`, `IntakeState`, `IntakeEvent` and `reduceIntake` as in design.md. The reducer does no I/O. After each answer it calls `evaluateRedFlags` and `routeRedFlags` from `@sancho/core`. An `emergency` action sets the step to `emergency` in the same call. A reviewed phrase in `phraseSeen` sets `triggered` from any step. Stop goes to the summary.
    - _Requirements: 2.4, 2.5, 4.1, 4.3, 4.4_
  - [x] 2.2 Add `apps/web/src/intake/caseBuilder.ts` with `buildCaseRecord`. It sets `languageDetected` and `capabilityAtCapture` from the chosen language, copies answers and red-flag state, and keeps the cloud consent record in the case payload (spec 04 Q3).
    - _Requirements: 1.3, 2.4_
  - [ ] 2.3 Property tests for Properties 4, 8 and 9. Property 8 uses spies on `fetch`, `localStorage` and `getUserMedia` to prove that a "yes" enters emergency synchronously with no I/O. Property 9 covers a reviewed phrase at any step.
    - _Requirements: 2.4, 4.1, 4.3, 4.4_

- [ ] 3. Language choice
  - [ ] 3.1 Add `apps/web/src/intake/LanguagePicker.tsx`. It lists registry entries by native name with `TierBadge`, demo languages first. "My language is not listed" starts a `record_only` case with `und`. The tag comes from `lookupLanguage`, never from a hard-coded union.
    - _Requirements: 1.1, 1.2_
  - [ ] 3.2 Property test for Property 1: for any registry and any listed or not-listed choice, the order and tiers are correct and the case stores `languageDetected` and `capabilityAtCapture`.
    - _Requirements: 1.1, 1.2, 1.3_

- [ ] 4. Prompt audio and microphone gating
  - [x] 4.1 Add `apps/web/src/audio/player.ts` with `promptAvailable`, `playPrompt` (never rejects, resolves `ended`, `error` or `stopped`), `stopPrompt` and `currentAudioElement`. It is the only file that creates prompt audio elements.
    - _Requirements: 2.2_
  - [x] 4.2 Add the question view in `apps/web/src/intake/QuestionView.tsx`. A prompt plays when audio exists, and the text is always shown. The microphone opens only on "ended" or Speak. Replay, Back and Stop are always present. Yes-no questions use `BigChoice` from spec 03 with its labels.
    - _Requirements: 2.2, 2.3, 2.4, 2.5_
  - [ ] 4.3 Property test for Property 3: for any sequence of prompt-ended, prompt-failed, Speak and Stop events, the microphone opens only after "ended" or Speak.
    - _Requirements: 2.2, 2.3_

- [ ] 5. Recording and save
  - [x] 5.1 Add `apps/web/src/intake/recorder.ts` with `pickRecordingMime`, `requestMicrophone` (returns null on failure), `startTake` (level meter from an `AnalyserNode`, countdown, auto-stop at `MAX_TAKE_MS` = 60000) and `Take`. Call `setRecordingActive` from spec 04 at start and stop. Call `getUserMedia` only when `canOpenMicrophone` is true.
    - _Requirements: 3.1, 3.4_
  - [ ] 5.2 Add `apps/web/src/intake/commit.ts` with `commitTake`. It saves the take through `LocalStore.saveMedia`, deletes the earlier media row for the same question through `LocalStore.deleteMedia`, and falls back to the pending map on a quota error. Play-back and re-record controls go in `QuestionView`. The screen advances only after `commitTake` resolves.
    - _Requirements: 3.2, 3.3_
  - [ ] 5.3 Property tests for Properties 5, 6 and 7: re-record keeps one blob per question; any `getUserMedia` rejection leaves `micAvailable` false and records nothing; `pickRecordingMime` chooses WebM/Opus when supported and MP4 otherwise, and takes stop at 60000 ms.
    - _Requirements: 3.1, 3.2, 3.3, 3.4_

- [ ] 6. Transcription and translation
  - [x] 6.1 Add `apps/web/src/intake/transcribe.ts` with `transcribeAnswer`, `translateAnswer` and `readLabel`. Each calls `apiPath` with a fixed route, sends `consentId` and `languageTag`, and maps 403 to `consent`, 503 and 422 to `unavailable`, and anything else to `failed`. Base64 uses chunked `btoa`. Error bodies never enter state.
    - _Requirements: 5.1, 5.2, 5.4_
  - [x] 6.2 Wire the results into the reducer as `transcript` events. Call the provider only when the case queue state is `sent` and cloud consent is granted. Otherwise store `waiting` and show "Saved. Waiting to be transcribed". Re-drive waiting answers on the `online` event and on the Retry tap. Never substitute English.
    - _Requirements: 5.1, 5.3, 5.4_
  - [ ] 6.3 Property tests for Properties 10 and 11: each ASR outcome keeps the original transcript with provenance or becomes `failed`; unavailable states store `waiting` and no other language; a translation is stored beside an unchanged original.
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [ ] 7. Emergency screen
  - [ ] 7.1 Add `apps/web/src/emergency/EmergencyScreen.tsx`. Render one large `<a href="tel:112">` labelled "Call 112", the reason from `RedFlagEvidence`, and the message from `resolveString` with kind `redFlag`. Render no avatar and make no network request. Import it statically in `App.tsx`, not lazily.
    - _Requirements: 4.2_
  - [ ] 7.2 Connect the reducer's `triggered` state to the screen. The emergency screen stays until the user taps Back to start. The case stays `triggered`. Add a Vitest server-render test that checks the link, the absence of an avatar element, and the absence of any `lazy` import in the module.
    - _Requirements: 4.2, 4.3_

- [ ] 8. Medicine label photo
  - [x] 8.1 Add `apps/web/src/intake/photo.ts` with `fitWithin` (longest side at most 1600, never upscaled) and `compressPhoto` (`createImageBitmap`, canvas, JPEG). Add `PhotoStep` with `<input type="file" accept="image/*" capture="environment">`, shown only when `currentConsent(...).granted.camera` is true.
    - _Requirements: 6.1_
  - [ ] 8.2 Call `readLabel` when online with cloud consent. Store results as `OcrCandidate` with `confirmed: false` and show them under the catalog key `ocr.unconfirmed` ("Unconfirmed"). Do not add any pill colour or shape code.
    - _Requirements: 6.2, 6.3_
  - [ ] 8.3 Property test for Property 12: any image gives a longest side at most 1600 with no upscale, and any OCR response yields only `confirmed: false` candidates.
    - _Requirements: 6.1, 6.2_

- [ ] 9. Summary and screen wiring
  - [ ] 9.1 Add `apps/web/src/intake/summary.ts` with `summaryStatus` and `waitingAnswers`. Add `SummaryView` showing exactly one status through `StatusBanner`, plus the list of waiting answers.
    - _Requirements: 7.1, 7.2_
  - [x] 9.2 Add `apps/web/src/intake/IntakeScreen.tsx`, the route container, and load it with `React.lazy` in `App.tsx` for route `intake`. Pass `screen="intake"` and `audio={currentAudioElement()}` to `AvatarSlot`. Add the intake catalog keys to every file in `apps/web/src/i18n/strings/` with review `missing` where no translation exists, so the spec 03 same-key-set test passes.
    - _Requirements: 2.1, 7.1_
  - [ ] 9.3 Property test for Property 13: `summaryStatus` returns exactly one of the three statuses for any queue state, and `waitingAnswers` returns exactly the `waiting` and `failed` questions.
    - _Requirements: 7.1, 7.2_

- [ ] 10. Browser and accessibility checks
  - [ ] 10.1 Add `tests/e2e/intake.spec.ts` with synthetic data only. Fake media devices are used. Cover: no `getUserMedia` and no `/v1/` request before consent; a "yes" red-flag answer offline shows `tel:112` with no network request; a `page.route` stub for `/v1/asr` returns a Hindi fixture; Tamil shows the not-supported path. Add an `e2e` script to `apps/web/package.json`.
    - _Requirements: 3.4, 4.1, 4.4, 5.1, 5.3_
  - [ ] 10.2 Run axe (`@axe-core/playwright`) on the intake, emergency and summary screens at 360x640 with 4x CPU throttling and slow 3G. Expect zero serious or critical violations.
    - _Requirements: 2.4, 4.2_
  - [ ] 10.3 Run `npm run typecheck`, `npm test -w apps/web`, `npm run e2e -w apps/web` and `npm run gates`. Write `orchestration/reports/WP05.md` (60 lines or fewer) with the results. Commit with the prefix `WP05 10:`.
    - _Requirements: 1.1-7.2_


