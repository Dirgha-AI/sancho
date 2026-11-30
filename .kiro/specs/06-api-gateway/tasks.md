# Implementation Plan: 06-api-gateway

Scope: `apps/api/**`, `fixtures/api/**`, and `packages/core/src/api-contracts.ts` (task 1 only, if the orchestrator adds it to the allowed paths). Read `design.md` first. Commit locally after each top-level task with the prefix shown. Never push. Never start a server or watcher: use `npm run typecheck -w apps/api` and `npm test -w apps/api` only.

- [x] 1. Route contracts in core
  - [x] 1.1 Add `packages/core/src/api-contracts.ts` with `ErrorCode`, `ErrorBody`, request and response schemas for the six provider routes, the case routes, `HealthResponse`, `ProvenanceSchema` (only if S02 did not export it) and `CaseListQuery`. Export them from the package index.
  - [x] 1.2 Test that each schema accepts a synthetic valid example and rejects an unknown key.
  - [ ]* 1.3 Property test for Property 3 schema part: invalid bodies fail with paths only.
  - _Requirements: 1.2, 1.3_
  - Commit: `WP06 1: add route contracts to core`

- [x] 2. Config, errors, logger and health
  - [x] 2.1 Extend S01 `ApiConfig` with `webOrigin` (from `WEB_ORIGIN`, default `http://127.0.0.1:5173`), `caseStore` (`json` or `memory`, default `json`) and `dataDir`. Keep `sarvamKeyPresent` as the only key signal.
  - [x] 2.2 Add `apps/api/src/errors.ts` (`ApiError`, `statusFor`, the error envelope) and `apps/api/src/logger.ts` (`createLogger` with `redact`).
  - [x] 2.3 Extend `GET /v1/health` to `{ status, demoMode, providers: { configured } }`. Update S01's health test to the new body.
  - [x] 2.4 Test that the logger drops any key outside `LogLine` and that `loadConfig` does not expose the key value.
  - _Requirements: 1.2, 2.3, 5.1_
  - Commit: `WP06 2: add config, error envelope, logger and health`

- [x] 3. Case store
  - [x] 3.1 Add `apps/api/src/store/case-store.ts` with the `CaseStore` interface, `MemoryCaseStore`, and `JsonFileCaseStore` (temp file, then rename, promise queue).
  - [x] 3.2 Implement upsert with append-only prescriptions and audit events (409 on removal), list sorting and cursor, and `hasCloudConsent`.
  - [x] 3.3 Add `apps/api/.data/` to `apps/api/.gitignore`. Do not touch the root `.gitignore`.
  - [x] 3.4 Unit tests for each store method, run against both implementations.
  - [ ]* 3.5 Property test for Property 16: both stores agree on random operation sequences.
  - [ ]* 3.6 Property test for Property 17: double post keeps one record and no lost approvals.
  - _Requirements: 6.1, 6.2_
  - Commit: `WP06 3: add case store with memory and JSON file backends`

- [x] 4. Body limits, consent gate, rate limit and CORS
  - [x] 4.1 Add `readBoundedJson` and `LIMITS` in `apps/api/src/middleware/body-limit.ts`. Return 413 before parsing when the body is too large.
  - [x] 4.2 Add `requireCloudConsent(store)` in `middleware/consent.ts`. It returns 403 `consent_required` when `consentId` is missing or not granted.
  - [x] 4.3 Add `createRateLimiter` (60 per 60 s, sliding window) keyed by socket address from `@hono/node-server/conninfo`, and wire Hono's built-in `cors` with `webOrigin` only.
  - [x] 4.4 Tests: 413 for a 10 MiB plus one byte audio body and a 5 MiB plus one byte image body; 403 with no provider spy calls; the 61st call returns 429; a foreign origin gets no allow header.
  - [ ]* 4.5 Property tests for Properties 12, 14 and 15.
  - _Requirements: 5.2, 5.4, 5.5_
  - Commit: `WP06 4: add body limits, consent gate, rate limit and CORS`

- [x] 5. Demo fixtures and demo providers
  - [x] 5.1 Write synthetic fixtures in `fixtures/api/{asr,translate,tts,ocr,extract,lid}/`. Cover Hindi, Hinglish, Tamil, English and Arabic, one red-flag phrase and one OCR misread. Use no real health text.
  - [x] 5.2 Add `loadFixtures`, `pickFixture` (fixtureId first, then SHA-256 index) and `createDemoProviders` in `apps/api/src/providers/demo.ts`.
  - [x] 5.3 Add `supportsRoute` and the tier table from design D6 to `providers/router.ts`.
  - [ ]* 5.4 Property test for Property 1 (determinism, zero fetch calls) and Property 2 (fixture coverage).
  - _Requirements: 2.1, 2.2_
  - Commit: `WP06 5: add synthetic fixtures and demo providers`

- [x] 6. Live providers, timeout and selection
  - [x] 6.1 Add `providers/types.ts` with the six provider interfaces from design.
  - [x] 6.2 Add `withTimeout` (15 s, error mapping) in `providers/timeout.ts`. Test with fake timers.
  - [x] 6.3 Add Sarvam adapters in `providers/sarvam.ts` behind an injected `fetch`. Use `AbortSignal` from `withTimeout`. Pass the key only in the request header.
  - [x] 6.4 Add `createProviders` in `providers/factory.ts`. Routing refuses unsupported tiers with `unsupported_language` and never switches language.
  - [ ]* 6.5 Property tests for Properties 5, 6, 7 and 8.
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_
  - Commit: `WP06 6: add provider interfaces, Sarvam adapters and selection`

- [x] 7. Provider routes and extraction
  - [x] 7.1 Add `apps/api/src/extract.ts` (`toReportedFacts`) so that candidates pass only when their span is a verbatim substring.
  - [x] 7.2 Add the six provider routes in `apps/api/src/routes/providers.ts`. Each runs the checks in order: size, zod, rate limit, consent, router, provider, provenance, response zod, log line.
  - [x] 7.3 Make every provider response include provenance, and store it on the named case when `caseId` is present.
  - [x] 7.4 Ensure model output keys such as `urgency`, `diagnosis`, `triage` and `redFlag` are dropped and never reach the case.
  - [ ]* 7.5 Property tests for Properties 9, 10, 11, 13.
  - _Requirements: 1.1, 4.1, 4.2, 4.3, 5.1, 5.3_
  - Commit: `WP06 7: add provider routes, extraction checks and provenance`

- [x] 8. Case routes and approval
  - [x] 8.1 Add `apps/api/src/routes/cases.ts` for `POST /v1/cases`, `GET /v1/cases/:id`, `GET /v1/cases` and `POST /v1/cases/:id/approve`.
  - [x] 8.2 Validate path IDs as UUID v4 and query keys as `status` and `cursor` only. Return 404 for unknown IDs.
  - [x] 8.3 Approval calls `createApprovedInstruction`, returns 422 `incomplete_approval` with missing fields, and on success appends an `AuditEvent` through `appendAudit`.
  - [ ]* 8.4 Property tests for Properties 4 and 18.
  - _Requirements: 1.1, 1.3, 5.3, 6.2, 6.3_
  - Commit: `WP06 8: add case routes and audited approval`

- [x] 9. Wiring and gate run
  - [x] 9.1 Make `createApp(config, deps?)` build all routes, keeping S01's `createApp(config)` call valid. Update `server.ts` to read `SARVAM_API_KEY` from the environment and pass it to `createProviders`.
  - [x] 9.2 Add one route test per endpoint in demo mode, asserting the status and error envelope for each case in design.
  - [x] 9.3 Run `npm run typecheck -w apps/api` and `npm test -w apps/api`. Run `npm run gates` once and record the result in the report.
  - _Requirements: 1.1, 1.2, 2.3_
  - Commit: `WP06 9: wire routes and pass gates`

- [x] 99. Add `DELETE /v1/cases/:id` to the routes and both `CaseStore` implementations, with a test that a deleted case returns 404 and leaves no provenance behind. Add the route template to `apiPath` in core only if WP02 has merged; otherwise record it in the report.
  - _Requirements: 6.4_
