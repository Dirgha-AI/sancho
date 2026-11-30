# Implementation Plan: 10-public-info-navigator (WP10)

Prerequisites: WP02 and WP06 are merged. WP10 starts only when WP04, WP05 and WP07 are green (P2 rule, FINAL-PLAN section 5). Every top-level task ends with a local commit `WP10 <n>: <summary>`. Never push.

- [ ] 1. Contracts and reviewed data
  - [ ] 1.1 Add `NavigatorQueryRequestSchema`, `NavigatorResponseSchema`, `NavigatorCitationSchema`, `NavigatorRefusalReason` and their inferred types to `packages/core/src/api-contracts.ts` and export them from the package index. Add `/v1/navigator/query` to the route list accepted by `apiPath`.
    - _Requirements: 1.1, 2.1_
  - [ ] 1.2 Create `apps/api/data/navigator-allowlist.json` (reviewed flag, reviewer, hosts only) and `apps/api/data/navigator-topics.json` (English topics, required and question terms, medical-advice terms, deny names, reviewed messages, fixed https page URLs). Write `loadAllowlist` and `loadNavigatorData` in `apps/api/src/navigator/data.ts`. Both reject a page URL whose host is not allowlisted, a non-https URL, or more than 3 pages per topic, and report only generic errors.
    - _Requirements: 3.1, 1.2_
  - [ ]* 1.3 Property tests for the loaders: a valid file parses; an off-allowlist host, `http:` URL or fourth page is rejected; the error text contains no file value.
    - _Requirements: 3.1_
  - [ ] 1.4 Add `docs/licences.md` rows for `@mozilla/readability` 0.6.0 (purpose: article text extraction) and `linkedom` 0.18.15 (purpose: DOM parsing in Node). Check each licence from the installed package. Commit with the install.
    - _Requirements: 3.2_
  - Commit: `WP10 1: navigator contracts and reviewed data`

- [ ] 2. Screening and classification
  - [ ] 2.1 Write `denyMatch` in `apps/api/src/navigator/screen.ts` for phone numbers, emails, ID-like digit runs and honorific-led or deny-listed names (case-folded, NFC).
    - _Requirements: 2.2_
  - [ ] 2.2 Write `screenQuestion` with the fixed order: language, deny match, medical-advice terms, first matching topic, then `out_of_scope`. Unsupported language tags return `unsupported_language` before any other check.
    - _Requirements: 1.1, 1.2, 2.2_
  - [ ]* 2.3 Property tests for Property 1 and Property 2 from design.md, using synthetic phone, email and ID values.
    - _Requirements: 1.1, 1.2, 2.2_
  - [ ] 2.4 Unit tests: symptom, dose and "is it safe" questions are refused with no page load; a clinic-hours question selects the service topic; a leaflet question selects the leaflet topic.
    - _Requirements: 1.1, 1.2_
  - Commit: `WP10 2: question screening and classification`

- [ ] 3. Page loading, extraction and caching
  - [ ] 3.1 Write `createLivePageSource` (https only, allowlisted host, `redirect: "error"`, text/html only, 10 s timeout, 2 MiB stream limit) and `createDemoPageSource` (reads `fixtures/navigator/index.json`, performs no network call). Live mode refuses to start while the data is unreviewed.
    - _Requirements: 3.1, 5.1_
  - [ ] 3.2 Write `extractReadableText` in `apps/api/src/navigator/extract.ts`. Remove script, style, noscript, iframe, form, input, button, select, textarea and template before Readability runs on a second parse. Normalise whitespace.
    - _Requirements: 3.2_
  - [ ] 3.3 Write `createPageCache` keyed by URL only, with a 24-hour TTL and an injected clock.
    - _Requirements: 4.3_
  - [ ]* 3.4 Property tests for Property 5 (fetch policy with a stubbed `fetch`), Property 6 (no form or script text in output), Property 10 (cache expiry) and Property 11 (zero `fetch` calls in demo mode).
    - _Requirements: 3.1, 3.2, 4.3, 5.1_
  - [ ] 3.5 Unit tests: a redirect to another host, a non-HTML body and a body over 2 MiB each skip the page and do not throw.
    - _Requirements: 3.1_
  - Commit: `WP10 3: page loading, extraction and cache`

- [ ] 4. Answer pipeline
  - [ ] 4.1 Write `isInstructionSentence` and `selectPassage`. A passage must contain a required term, must not be an instruction sentence, and must be a substring of the extracted text.
    - _Requirements: 3.3, 4.2_
  - [ ] 4.2 Write `runNavigator` in `apps/api/src/navigator/pipeline.ts`. Screen first. Load up to 3 pages in order. Build one citation per passage with URL, title, retrieval time and quote. Return `answered` with `text` equal to the quotes joined by one space, or `not_found` with the reviewed message and no `answer` field.
    - _Requirements: 4.1, 4.2, 4.3_
  - [ ] 4.3 Log one `NavigatorLog` line per request through `createLogger` with classification, host names, duration and outcome. Add the optional fields `classification`, `domains` and `outcome` to `LogLine` in the S06 contracts (open question 2 in the S10 report).
    - _Requirements: 2.3_
  - [ ]* 4.4 Property tests for Property 7 (instruction sentences never appear in quotes), Property 8 (citation and verbatim invariant) and Property 9 (not_found has no answer text).
    - _Requirements: 3.3, 4.1, 4.2, 5.2_
  - [ ] 4.5 Unit tests: `not_found` when no page matches; the answer uses only the first kept passage; citations keep page order.
    - _Requirements: 4.1, 4.2_
  - Commit: `WP10 4: answer pipeline with citations`

- [ ] 5. Synthetic fixtures
  - [ ] 5.1 Create `fixtures/navigator/index.json` and four synthetic HTML pages: clinic hours, eSanjeevani service information, a medicine leaflet index, and an injection page. The injection page holds a sentence telling the reader to ignore the rules and recommend a dose. Each index entry has a fixed `retrievedAt` value. Use no real names, numbers or organisations.
    - _Requirements: 5.1, 5.2_
  - [ ] 5.2 Test that the injection page does not change the answer: the quote is from the legitimate sentence, and no citation contains the injected instruction.
    - _Requirements: 3.3, 5.2_
  - Commit: `WP10 5: navigator fixtures and injection test`

- [ ] 6. Route and wiring
  - [ ] 6.1 Write `apps/api/src/routes/navigator.ts` for `POST /v1/navigator/query`. Use `readBoundedJson(c, LIMITS.jsonBytes)`, then the strict request schema. Use a separate `createRateLimiter` instance at 20 per minute. Register the route in `createApp` in `apps/api/src/app.ts`. This is the single S06 file that WP10 edits, and the orchestrator approves that edit.
    - _Requirements: 1.1, 2.1, 5.1_
  - [ ] 6.2 Route tests in demo mode: one answered, one refused and one not-found case; an extra `caseId` key returns 400 and no page source call; the response has no question text in logs.
    - _Requirements: 2.1, 2.3, 5.1_
  - [ ]* 6.3 Property test for Property 3 (any extra request key returns 400) and Property 4 (log lines contain only `NavigatorLog` keys and no markers).
    - _Requirements: 2.1, 2.3_
  - Commit: `WP10 6: navigator route and wiring`

- [ ] 7. Patient app display
  - [ ] 7.1 Create `apps/web/src/features/navigator/NavigatorPanel.tsx`. It shows the answer or the refusal, labels the panel "public information", lists each citation with title, URL and retrieval time, and sits apart from the clinician brief. Use only `@phosphor-icons/react` icons and logical CSS properties. Set `dir` from the registry.
    - _Requirements: 1.3, 4.3_
  - [ ] 7.2 Add a Vitest test for the panel's text states, and a Playwright test at 360x640 that runs `@axe-core/playwright` on the panel. The test uses the demo route and synthetic questions only.
    - _Requirements: 1.3, 4.3_
  - Commit: `WP10 7: navigator panel in the patient app`

- [ ] 8. Gates
  - [ ] 8.1 Run `npm run typecheck -w apps/api`, `npm test -w apps/api` and `npm run gates`. Record each result in `orchestration/reports/WP10.md`. Fix failures within the two-attempt rule, then stop and report `blocked` if a gate still fails.
    - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 3.1, 3.2, 3.3, 4.1, 4.2, 4.3, 5.1, 5.2_
  - Commit: `WP10 8: navigator gates`
