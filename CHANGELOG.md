# Changelog

All notable changes to Sancho are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed
- **Parchment banner removed.** `assets/banner.png` and the README image line added in #39 are removed; the evidence manifest is refreshed for the README hash.

### Added
- **Drift gate workflow.** `.github/workflows/drift-gate.yml` calls the org-wide reusable gate (`Dirgha-AI/.github/.github/workflows/drift-gate.yml`, pinned to a commit SHA) on every pull request and push to `main`; it fails on version, manifest, naming and doc drift for this repository.

### Security
- **GitHub Actions pinned to commit SHAs.** Every `uses:` in `.github/workflows/android-emulator.yml`, `.github/workflows/docker-smoke.yml` and `.gitea/workflows/ci.yml` is pinned to a full 40-hex commit SHA (14 references). Regression test: `tests/workflow-pins.test.ts`.

### Fixed

- **E06 touch-target e2e check tolerates sub-pixel layout rounding.** A correct
  56px control can measure 55.99993896484375 in Chromium; the spec now allows
  0.05px around the 56px contract, so a real 55px regression still fails.


### Added

- **Voice UX completion (SA3 slice):** hold-to-talk control with a tap mirror
  (press-and-hold or quick tap to latch; keyboard and cancel paths), spoken
  read-back of patient answers through a pluggable TTS adapter with an honest
  unavailable state and on-device-only offline path, teach-back prompt,
  barge-in/stop that cancels in-flight TTS and recording, and
  system-initiated repair for empty/no-speech/low-confidence transcripts.
  Clinician dictation is wired into prescription fields and fact rows behind
  explicit confirm/reject before applying (fact edits are audited). Voice
  telemetry is allowlisted and PHI-free; tests cover en/hi/ta/ar RTL,
  reduced motion, live regions and fake-clock latency budgets. Docs:
  `docs/VOICE-UX.md`. Android device smoke remains outstanding.
- **Lazy per-locale web catalogs:** the initial route now carries only the
  fallback copy (English universal fallback, Hindi clinical fallback);
  `hi-Latn`, `ta`, `ar`, `fr` and `es` load as separate chunks when they
  become the active language, with the stored language preloaded before the
  first render and atomic switches. Surface registries (explainer, check-in,
  clinician, research, family) merge through the same live catalog registry,
  so a locale that loads later still receives their keys. No catalog copy
  changed; the 200 KiB initial-route budget is unchanged.
- **Shared-device & patient handover (SA5):** device profiles and session lock with a lock/handover screen; per-subject local storage partitions (hashed subject references, separate encrypted Dexie database per subject) so handover A → lock → B shows no previous-subject cases, uploads or chat; subject-scoped export and delete-all; offline capture/queue isolation across handover; explicit caregiver-proxy and minor-guardian consent flags with an 18th-birthday boundary; local hash-chained device audit entries for lock, handover, access, wipe and consent.
- **API shared-device endpoints and audit:** `GET /v1/me/export`, `DELETE /v1/me/data`, `POST /v1/device/lock`, `POST /v1/device/handover`, and `GET|POST /v1/me/proxy-consent` with live-mode subject binding, per-subject purge through the deletion register, and PHI-free `device_lock`, `device_handover`, `subject_access`, `subject_access_denied`, `subject_wipe`, `caregiver_proxy_consent` and `minor_guardian_consent` ledger entries. Docs in `docs/SHARED-DEVICES.md`.

- **CDS Hooks, explainable rules and audit interoperability (SA11):** authenticated CDS Hooks discovery (`GET /v1/cds-services`) and `patient-view` / `order-select` card endpoints over the deterministic red-flag screen and medication-order guardrails; a validated `sancho.rules/v1` JSON rule schema with derivation graphs, citation refs and canonical SHA-256 rule/trace fingerprints (golden traces pinned); clinician override log (`POST|GET /v1/cds/overrides`) with closed reason codes, hashed free-text notes, durable JSON option and `cds_override_recorded` ledger rows; FHIR R4 `AuditEvent` + `Provenance` export at `GET /v1/audit/export` with broken-chain refusal; and a Postgres `audit_ledger_events` backend/table (append-only trigger + FORCE RLS) alongside the durable JSON file ledger. Cards, traces, overrides and audit rows are structural/PHI-free by construction. Docs: `docs/CDS-HOOKS.md`.
- **Clinician workflow breadth:** per-fact confirm/edit/reject rows, SOAP note with templates, orders/labs/meds sections with linked evidence quotes/refs, simple slot scheduling with overlap refusal, two-step approval (request + second different clinician sign-off, unsigned/same-signer refusals, cancel path), queue handoff and role inbox, PHI-redacted handoff summaries, and offline queue snapshot read with fallback from the case store. Keyboard-native controls, aria labels/roles, responsive 320px layout, structural audit entries, and a queue fixture performance budget are covered by targeted model/screen tests; see `docs/CLINICIAN-WORKFLOW.md` for scope, verification commands and remaining browser axe/screenshot/e2e runs.
**FHIR R4/R5 + profile-shaped bundles + IPS (SA8 slice):** resource builders and reverse mappers for Encounter, Condition, AllergyIntolerance, Immunization and DiagnosticReport; profile-shaped document bundles carrying NRCeS IG 6.5.0 `meta.profile` URLs for OPConsult/Prescription/Wellness/HealthDocument/DiagnosticReport/Discharge/Immunization/Invoice plus synthetic PHI-free fixtures; IPS R4 patient summary Composition with the required Problem List, Allergies and Intolerances, Medication Summary and Immunizations sections (minimal LOINC code set with attribution); R5 read/adapt path for mechanical R5 resource differences; offline structural validator extended with reference integrity, profile URL registry checks, required fields and a code-system licence register (SNOMED CT/ICD not bundled); `GET /v1/cases/:id/fhir?profile=ips|<ndhm profile>` with fail-closed consent gating; offline web export for IPS/profile bundles. External HL7 validator was not run for these bundles and no NRCeS/IPS conformance is claimed; see `docs/FHIR.md`.
- **Identity, RBAC, MFA + SMART on FHIR launch (SA7):**
  - Live browser OIDC login (`/v1/auth/config|login|callback|session|logout`) with Authorization Code + PKCE, discovery, state/nonce/id_token validation, server-side sessions in an `HttpOnly; SameSite=Lax` cookie (no tokens in response bodies or browser storage) and configurable session TTL/expiry (`session_expired`).
  - Built-in RFC 6238 TOTP enrollment/verify/step-up (`/v1/auth/mfa/*`) with replay prevention, failed-attempt throttling, subject/org-bound short-lived step-up tokens, and `SANCHO_MFA_REQUIRED` gating on sensitive actions (IdP `amr` claims also accepted). WebAuthn/passkeys are delegated to the IdP (`amr`) and documented honestly.
  - Documented API RBAC route/action matrix (`apps/api/src/middleware/role-matrix.ts`); family and shared-summary routes now enforce `case_write`/`case_read`, and `support_readonly` keeps tenant-wide case read without write.
  - Config-gated SMART on FHIR App Launch 2.x (`/.well-known/smart-configuration`, JWKS, `/v1/smart/authorize|token|context`, synthetic granular-scope `/v1/smart/fhir/Patient*`): EHR + standalone launch contexts, granular `patient/*.rs` scopes, `fhirUser`, PKCE, refresh rotation with narrowing-only scope, client registration/launch-context config validation, and token/scope/tenant negative tests. In-memory state and ephemeral signing key are documented limits; SMART tokens never authenticate tenant routes.
  - Web live-session banner with online/offline/expired states (assertive alert, 56px sign-in target, saved-work wording, English/Hindi, no local data clearing).
  - Tests: mock-IdP OIDC e2e, TOTP/step-up, RBAC matrix, SMART conformance + negative cases, CSRF/Origin/CORS, web session/expiry UX and no-storage source check; docs in `docs/IDENTITY.md`, `docs/ARCHITECTURE.md`, `docs/api/OPENAPI.md`.
- **Multilingual catalog completeness and review gates (SA4):** added complete `ta`, `ar`, `fr`, `es` and `hi-Latn` catalogs across the patient, check-in, clinician, explainer, family and research surfaces, with `hi` gaps filled. All non-English copy is marked `machine_draft` honestly; no native review is claimed. Added an explicit `signoff: {reviewer, date}` record required before any non-English clinical entry may be marked `reviewed`.
- **Stricter i18n gate:** `scripts/check-docs.mjs` now fails on missing/empty entries, reviewed-identical-to-English placeholders, reviewed clinical copy without native sign-off, and clinical-kind mismatches; generated `docs/i18n-coverage.md` reflects the new locale coverage and sign-off rule.
- **Chat language honesty:** Settings lists a language for chat only when the free-text chat screen is wired for it and the locale has complete real chat copy; translated catalog chat keys for other locales do not silently surface English chat.
- **ICU plurals and fallback labelling:** localized plural message for sharing expiry (with Arabic plural arms), and an English fallback in a non-English locale is now marked both `draft` and `notReviewed` rather than silently showing English.
- **i18n tests:** added catalog completeness/review gate tests, pseudo-locale expansion/placeholder checks, and updated resolver/property/check-docs tests for all seven registry locales.
- **Android/PWA release and low-end hardening (SA13):** `npm run release:android` rehearses a signed AAB/APK release without the Android toolchain (validates keystore env inputs, the Gradle signing config, version sync and the web build; prints a redacted command plan and never logs a secret); `npm run sbom:mobile` emits a deterministic CycloneDX 1.5 SBOM of the mobile/web artifacts with a 0-copyleft runtime gate and a `--gradle-sbom` merge path for the full Gradle graph; `npm run pwa:release` checks installability, the stamped build version, precache cache-busting, the offline shell and the recording-aware update prompt; a low-end device profile (`data-device-profile`/`data-reduced-motion`) with a startup-budget evaluator; a simulated airplane-mode queue/replay e2e; TalkBack/VoiceOver markup contracts; and `docs/ops/RELEASE-ANDROID.md` with the honest Play checklist.
- **SA14 sovereign deployment, evidence & freeze:** air-gapped compose override (`deploy/airgap/docker-compose.airgap.yml`, `pull_policy: never` for every service) with an offline image-transfer procedure in `docs/SOVEREIGN-DEPLOYMENT.md`; static air-gap validator (`scripts/ops/airgap-check.mjs`: pinned-image allowlist, loopback-only ports, local networks only, no analytics/telemetry markers in shipped source/HTML/compose/env, blank provider credentials in the sovereign env example); one-command backup → restore → integrity, deletion (with failing negative control) and tampered-backup-refusal drill (`scripts/ops/sovereign-drill.mjs`); hash-sealed evidence manifest generator/checker (`scripts/ops/evidence-pack.mjs`); docs claims checker (`scripts/ops/claims-check.mjs`) for stale/unsupported medical, regulatory, compliance, GxP, accuracy and guarantee claims; freeze/handoff state note in `docs/FREEZE.md`; coverage in `scripts/test/sovereign-freeze.test.mjs`.
- **ABDM M1-M4 adapter + sandbox harness (`apps/api/src/abdm/`):** M2 consent
  state machine (granted/denied/expired/revoked, fail-closed access with a
  pinned artifact digest), M3 data transfer (consent-gated health-information
  request, checksum-verified data push, transaction replay protection, FHIR
  collection bundle assembly) and M4 HIP/HIU registry callbacks, all behind an
  injectable transport with modeled `REQUEST-ID`/`TIMESTAMP`/`X-CM-ID`/
  `X-HIP-ID`/`X-HIU-ID`/`X-SIGNATURE` headers. Inbound envelopes are freshness-
  checked (5-minute replay window), writes are idempotent per key with conflict
  on a changed payload, and log events/errors carry only allowlisted tokens
  (no PII). A fixture-replay sandbox harness (`runAbdmSandboxScenario`) drives
  M1-M4 end to end offline with a fixed clock, plus synthetic granted/denied/
  expired/revoked scenarios. Docs: `docs/ABDM-ADAPTER.md` (includes the owner
  sandbox checklist). No live sandbox calls; no route/UI wiring.
- **Offline speech packs and guarded local STT boundary:** added a speech-pack manifest with model id, languages, size, registered SHA-256 checksum and licence/provenance fields, plus a fail-closed download/verify/remove manager with an injectable fetcher (offline fixture tests). Added a guarded on-device STT provider with an injectable adapter that returns text, confidence and language, fails closed on low-confidence/empty/unsupported/aborted inputs, reports honest `model_unavailable`/`runtime_unavailable` states and exposes installed-only language coverage. Settings now downloads/verifies/removes real packs instead of toggling a local flag; see [`docs/OFFLINE-STT.md`](docs/OFFLINE-STT.md). Device smoke and an on-device runtime adapter remain open.
- **Consent and privacy compliance pack (SA6):** standalone offline DPDP notice at `/privacy` with itemised data/purposes, rights, one-tap withdrawal, DPO/grievance contact (owner-set placeholder), all 22 Eighth Schedule language options with honest English-draft fallback, versioned notice snapshots with BLAKE3 digest verification, consent history/export with PHI-stripping allowlist, fail-closed decline/withdraw/expiry matrix, retention policy surface, privacy-safe consent audit lines, HIPAA safeguard mapping doc, breach runbook stub and owner legal-review checklist. No certification claims; legal review remains an owner item.
- **Terminology and coding (SA10):** terminology licence register and code-system catalog for SNOMED CT (NRCeS/MLDS terms, metadata only), LOINC (attribution, capped), ICD-10/ICD-11 (WHO terms, metadata only), UCUM (licence flagged unverified) and a local clean-room fixture; fail-closed `loadTerminologyRegister`, `loadCachedSubset`, `searchCachedSubset`/`mapFactKeyToCode` mapping helpers, and FHIR R4 `buildCoding`/`buildCodeableConcept` builders; `scripts/terminology-licence-gate.mjs` (`npm run terminology:gate`) rejects unlicensed, mislabelled, over-cap or unattributed bundled terminology content; offline cached clean-room fixture with PHI-free tests; clinician `CodingPicker` combobox with ARIA labels, keyboard navigation and visible attribution; `docs/TERMINOLOGY.md` with licence citations and honest limits.
- **Clinical safety content review/sign-off workflow:** clinician review record schema (pack kind/id, canonical locale, exact SHA-256 pack hash, reviewer role/id, review date, decision, Ed25519 signature fields), governance signing/verification with pinned-key trust, append-only memory/JSON review-state stores, and `POST`/`GET /v1/reviews` clinician routes. Red-flag phrase matching is gated per locale by signature-verified approved records matching the exact pack hash; pending/stale/rejected/invalid states and the bundled `machine_draft` pack stay fail-closed, including server case recompute. Same schema/gate helpers cover consent, medicine and TTS packs.
- **Synthetic safety routing harness:** 1,505 invented PHI-free utterances across seven locales (`fixtures/synthetic/safety-corpus/`), generator (`npm run make-safety-corpus`) and harness (`npm run eval-safety`) reporting n, sensitivity/specificity over adjudicated synthetic positive/negative spoken fixtures, tap `yes` → `tel:112` and spoken unclear → clinician review. Fixtures are labelled synthetic and non-clinical; docs in `docs/CLINICAL-REVIEW.md`. Unit tests cover the offline tap emergency path and fail-closed spoken review hold.

### Changed

- **Shell icons no longer ship every weight:** the demo build's initial route is 190.58 KiB gzip, down from 201.90 KiB, putting it ~6.4 KiB inside the 200 KiB limit after #33's fail-closed lazy split. The page-weight was Phosphor: each icon module carries all six weights, and `PhoneCall`/`Warning` were hoisted into the entry's static imports (and `modulepreload`) because two lazy screens shared them. The eager shell (`AppShell`, `MobileNav`, `StatusBanner`, `InfoTip`, `PageHeader`) and the four `PhoneCall` / `Warning` call sites now use `apps/web/src/ui/glyph.tsx`, a local single-weight subset of the same MIT-licensed Phosphor paths. No route, string, i18n catalog or behaviour changed.

- **Initial route split back under the size budget:** the initial route is 186,078 B gzip (182 KiB), down from 202,857 B (198 KiB), leaving ~18 KiB of headroom under the 200 KiB limit instead of ~2 KiB. The page-weight came from `@sancho/core`'s barrel: the i18n hook imported `bundledRegistry` from the package root, so Rolldown's package-level chunking pulled the case/FHIR/approval schemas and their zod graph into the first paint. Changes: `@sancho/core` now exports `./language/registry` and `apps/web/src/i18n/*` plus the design gallery import that subpath; a `codeSplitting` group keeps the language registry in its own chunk; the clinician queue/case screens and the medicine-reminder host are lazy with Suspense fallbacks (both were already role-gated or background-only). No route, string or behaviour was removed.

### Fixed

- Decorative Phosphor icons on the patient dashboard and the page header are `aria-hidden`, so screen readers skip them.
- The web build stamps `meta[name=build]` (root package version, optional `SANCHO_BUILD_ID`) instead of shipping the `__BUILD_ID__` placeholder, and the diagnostics screen reads that meta.
- The PWA audit accepts `/app` (the built manifest's home alias) as `start_url`.

## [0.2.2] - 2026-12-13

### Changed

- **Documentation truth pass (360 audit):** README version references, repo map, provider precedence and the malformed benchmark-table remnant corrected; CHANGELOG release sections added; Android `versionName`/`versionCode` aligned to the tag; SCIM, Postgres-store and operator-runbook text brought back in line with the shipped code; `SUPPORT.md` added and the dead `docs/model-provenance.md` link removed; sovereign compose and schema honesty notes corrected; `docker-smoke` retargeted to `main` with its fictional OpenAPI step replaced; dead e2e helpers removed and lazy-fallback accessibility waits added.

## [0.2.1] - 2026-12-13

### Added

- **Standalone sovereign boot:** the API server now wires `CASE_STORE=postgres` through the shared pg pool factory into `PostgresRlsCaseStore` (no DDL at boot; the compose init scripts apply the schema), with the committed schema aligned to the store and the restricted `sancho_app` role.

### Fixed

- **Intermittent board PHI false positive:** `assertNoPhi` no longer scans machine-minted identifier fields (`keyLabel`, board/brief/case ids); roughly 5% of random `pinned:<16hex>` fingerprints contain a phone-shaped digit run and failed `POST /v1/lab/brief` with a generic 500. Regression test included.
- **E2E intake specs rewritten for the chat front door** (`/intake` now aliases the chat); the RTL and persona flows drive the real chat surfaces, with the Tamil persona leg and the case-store seeding test removed because no such surface exists. Demo-mode e2e harness sets `SANCHO_DEMO_AUTO_CONSENT=true`, mirroring the deployed demo.

### Removed

- Internal, strategy, submission and prototype-only material from the public tree (evaluation harnesses, unwired realtime-voice lane, store metadata, Cloud Run template, agent rules); it remains in git history. Root package renamed `sancho-voice-clinic` → `sancho`.

## [0.2.0] - 2026-12-13

### Added

- **One-repo landing:** the Route-A stacks, the P0 integration stack and the family stack merged into `Dirgha-AI/sancho` main (2,100+ tests green at the rehearsal tips), plus the research guided demo with session-persisted consent and the chat front door. Lazy route/catalog splits keep the initial route under the 200 KiB budget.

### Added

- **Personalised research plan & monotone guardrails:** `/research` consent -> scrubbed snapshot preview -> labelled REPLAY brief (synthetic papers, non-diagnostic) -> device-TTS summary; deterministic `guardAction`/`tighten` bridge (signals only tighten), guardrail explorer bounded pass over 240 states, 9,600-row decision-table tests.
- **Automatic API receipt issuance & in-repo `/receipt` verifier (live case lookup with caseId + token):** `POST /v1/cases/:id/approve` now signs a seven-field BLAKE3 + Ed25519 `SignedReceipt` (`RECEIPT_SIGNING_PRIVATE_KEY_PEM` or ephemeral key in demo mode), persists it atomically with the approval across Memory, JSON, SQLite, and Postgres stores, and serves it at `GET /v1/cases/:id/receipt` under `case_read` tenant RBAC. `/receipt` supports live case lookup (`?caseId=` + optional Bearer token) alongside strict pasted JSON validation, and `scripts/demo-offline.mjs` exercises server-issued receipts end to end.
- **Google ADK `SequentialAgent`, Python FHIR R4 & safety twin:** Wired `google.adk.agents.sequential_agent.SequentialAgent` as `root_agent` (`frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`), implemented Python safety (`dirgha_crew/safety.py`) and HL7 FHIR R4 (`dirgha_crew/fhir.py`) twins matching `packages/core`, span-verified `_read_transcript` and `_fhir_export`, deterministic emergency short-circuiting in `runner.py`.
- **Enterprise tenancy & security wiring:** Wired `CmekManager` envelope encryption helpers (`AppDeps.kms` / `cmek` + `cmekKeyId`), wired `PostgresRlsCaseStore` selection via `AppDeps.postgresPool`, added fail-closed startup guards for `CASE_STORE=postgres` and `SANCHO_CMEK_ENABLED=true`.
- **Offline prototype release:** Built `@sancho/core` (synchronous red-flag engine, schema-constrained brief compiler, FHIR R4 builder), `@sancho/governance` (Rule 14 evaluator, Ed25519 receipts, DPDP structured identifier redactor), Hono API gateway with store backends and Wispr Flow adapter port, offline-first React PWA (`apps/web`), Playwright E2E checks, and Docker Compose packaging.

### Removed

- **Removed (breaking):** SCIM provisioning routes `GET|POST|PUT|PATCH|DELETE /v1/scim/v2/Users` and `/scim/v2/Users` (and `AppDeps.scimDirectory`/`scimListener`/`onUserDeactivated`, `resolveScimListener`) are removed and now return 404 `not_found` in all modes; the shipped server never accepted a provisioning write (503, no directory was wired), so there is nothing to migrate — disable the IdP provisioning job and provision via the clinic IdP (OIDC-only; IdP owns lifecycle); TS embedders passing a directory get a compile error (intentional) and may pin the prior release or vendor the deleted files from git history.
- **Clean-repo consolidation (v0.1.0):** Removed internal and prototype-only material from the public tree — strategy/business/submission docs, the offline evaluation harnesses (`evaluation/`, `evals/`, `scripts/clef-eval/`, `scripts/bench.mjs` and their tests), the unwired realtime-voice lane (`infra/voice/`, `agents/`), store-listing metadata (`fastlane/`), the unused Cloud Run template (`deploy/cloudrun-sancho.yaml`), and demo-recording scripts. Shipped product code and its unit/e2e/gate suites are unchanged in behaviour; removed material remains available in git history.

## Unreleased

- perf(security): the shared-device gate is now a dependency-free eager shell (`gateState.ts`) that reads `session.locked` / `activeSubjectId` synchronously before any patient surface renders. The handover, audit chain, store, export and recorder load only after the gate passes, and a rejected lazy import leaves the device locked. Initial route on #23 drops from 264.35 KiB to 200.57 KiB gzip; the 200.00 KiB limit is unchanged, so #23 still needs 0.57 KiB (see PR).
