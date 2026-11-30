# Tasks: 11-quality-gates

Work package WP11. Allowed paths: `tests/**`, `fixtures/**`, `scripts/**`, `docs/perf.md`, `docs/test-report.md`. After each top-level task, commit locally with the prefix `WP11 <n>:`. Never push.

**Orchestrator preconditions (not worker tasks).** Before WP11 starts, the orchestrator must:
- add to WP11's allowed paths: root `package.json` (scripts `test`, `e2e`, `report`, and the new devDependencies), the `docs/licences.md` rows, `apps/web/vite.config.ts` (only `preview.proxy` for `/v1`), and `.gitignore` (`tests/results/`);
- change the e2e paths in specs 04, 05, 07 and 08 from `apps/web/e2e/` to `tests/e2e/`.

Do not run any command that keeps running, such as a dev server or a watcher. Playwright starts and stops its own servers.

- [ ] 1. Synthetic fixtures
  - [x] 1.1 Write the language list and the red-flag fixtures for Hindi, Tamil, English and Arabic, with the registry tags, plus one `unsupported` tag. _Requirements: 1.1, 1.2_
  - [x] 1.2 Write 30 red-flag fixtures: 10 positive, 10 negative and 10 ambiguous, with at least 2 of each kind per demo language. Map each to a `RoutingDecision` action. _Requirements: 1.2_
  - [x] 1.3 Write at least 5 OCR fixtures in `fixtures/synthetic/ocr/labels.json`. Each has at least one misread and a truth value, and each candidate is unconfirmed. _Requirements: 1.3_
  - [x] 1.4 Add `scripts/make-fixture-audio.mjs` (node built-ins only) to write deterministic WAV tones, and write `fixtures/README.md`. The README says how each fixture was made and that no real patient data is used. _Requirements: 1.1, 1.4_
  - [ ]* 1.5 Write property tests P7 and P8 for `coverageProblems` and `ocrProblems`. _Requirements: 1.2, 1.3_

- [ ] 2. Unit and property runner
  - [x] 2.1 Create `tests/vitest.config.ts` with `resolve.conditions: ["source"]`, the node environment, a setup file, and a JSON reporter writing `tests/results/unit.json`. _Requirements: 5.1_
  - [x] 2.2 Create `tests/lib/pbt.ts` exporting `PBT_SETTINGS` (seed `20261118`, `numRuns` 200). Wire the setup file to `fc.configureGlobal`. Point the root `test` script at this config. _Requirements: 5.1_

- [ ] 3. Playwright harness
  - [x] 3.1 Create `tests/e2e/playwright.config.ts`. It starts `vite preview` on port 4173 and the built API on port 8787 with `DEMO_MODE` set to `true` and `SARVAM_API_KEY` set to an empty string. It runs one Chromium worker at 360 by 640 with the fake media flags, and writes a JSON result to `tests/results/e2e.json`. _Requirements: 2.1_
  - [x] 3.2 Create `tests/e2e/helpers.ts` (`grantConsent`, `seedCase`, `recordRequests`) and `tests/lib/leak.ts` (`leaksCaseContent`). _Requirements: 2.5_
  - [x] 3.3 Create `tests/e2e/routes.ts` with the patient routes from `SCREEN_IDS`, the clinician routes, and the excluded `/design` route. _Requirements: 3.1_
  - [ ]* 3.4 Write property test P6 for `leaksCaseContent`. _Requirements: 2.5_

- [ ] 4. Demo flow end to end
  - [x] 4.1 `tests/e2e/demo-flow.spec.ts`, demo steps 1 to 4: the registry and offline badge, consent before the microphone, offline recording saved, and cloud send only after consent. Every title has its tags. _Requirements: 2.1_
  - [x] 4.2 Same file, demo steps 5 to 8: original and English shown together, OCR candidates unconfirmed, the brief with unknowns, and a red-flag "yes" that shows `tel:112` with the network offline. _Requirements: 2.1, 2.2_
  - [x] 4.3 Same file, demo steps 9 and 10: no reminder row exists before both approval actions, and sharing requires confirmation. Count rows in the `DB_NAME` database without decrypting them. _Requirements: 2.1, 2.4_
  - [x] 4.4 `tests/e2e/offline.spec.ts`: a case recorded offline survives a reload, and after the network returns it is posted to `/v1/cases` exactly once. _Requirements: 2.3_
  - [ ] 4.5 `tests/e2e/rtl.spec.ts`: Arabic renders with `dir="rtl"`, `lang="ar"` and computed RTL direction, and `recordRequests` finds no case content in any URL. _Requirements: 2.5_

- [ ] 5. Accessibility and touch targets
  - [x] 5.1 `tests/e2e/accessibility.spec.ts` runs `@axe-core/playwright` on every patient and clinician route and fails on any serious or critical violation, using `blockingViolations`. _Requirements: 3.1_
  - [x] 5.2 Add the 56 by 56 px check with `touchTargetProblem` to every visible interactive element on patient routes. Elements that are screen-reader only are exempt. _Requirements: 3.2_
  - [ ]* 5.3 Write property tests P3 and P4. _Requirements: 3.1, 3.2_

- [ ] 6. Performance budgets
  - [x] 6.1 `tests/e2e/perf.spec.ts` measures `/start` with 4x CPU throttling. It records load time, LCP, JS heap and build-manifest gzip transfer bytes in `tests/results/perf.json`; no slow-3G result is claimed. _Requirements: 4.1_
  - [x] 6.2 Measure gzip of each JS and CSS response body at level 9, and fail with `transferProblem` when a route exceeds 200 KiB. _Requirements: 4.2_
  - [ ]* 6.3 Write property tests P5 and P9. _Requirements: 4.1, 4.2_

- [ ] 7. Report and gates
  - [x] 7.1 Create `scripts/lib/report.mjs` with `parsePropertyDefs`, `renderTestReport`, `renderPerf` and `sanitiseError`. The report lists every property with its requirement IDs. _Requirements: 5.2, 6.1_
  - [x] 7.2 Create `scripts/report.mjs`. It writes `docs/test-report.md` and `docs/perf.md`, records the commit and dirty flag, and exits 1 when a mandatory property or a gate fails. _Requirements: 6.1, 6.2_
  - [x] 7.3 Update `scripts/lib/gates.mjs` to add the `e2e` step. Write `tests/results/gates.json` with `gateRecords`, and run the report in a `finally` block. _Requirements: 6.2_
  - [x] 7.4 Create `tests/manual-checks.md` with `## Known gaps` and `## Checked by hand` lists, one item per line. _Requirements: 6.1_
  - [ ]* 7.5 Write property tests P1 and P2. _Requirements: 5.2, 6.1, 6.2_

- [ ] 8. First full run
  - [ ] 8.1 Run `npm run gates` with network access off, after the browser is installed. Keep failures as recorded. Do not edit tests to pass. Commit the regenerated `docs/test-report.md` and `docs/perf.md`. _Requirements: 6.1, 6.2_
