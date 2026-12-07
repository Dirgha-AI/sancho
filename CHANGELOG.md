# Changelog

All notable changes to Sancho are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Automatic API receipt issuance & live `/receipt` verifier:** `POST /v1/cases/:id/approve` now signs a seven-field BLAKE3 + Ed25519 `SignedReceipt` (`RECEIPT_SIGNING_PRIVATE_KEY_PEM` or ephemeral key in demo mode), persists it atomically with the approval across Memory, JSON, SQLite, and Postgres stores, and serves it at `GET /v1/cases/:id/receipt` under `case_read` tenant RBAC. `/receipt` supports live case lookup (`?caseId=` + optional Bearer token) alongside strict pasted JSON validation, and `scripts/demo-offline.mjs` exercises server-issued receipts end to end.
- **Google ADK `SequentialAgent`, Python FHIR R4 & safety twin:** Wired `google.adk.agents.sequential_agent.SequentialAgent` as `root_agent` (`frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`), implemented Python safety (`dirgha_crew/safety.py`) and HL7 FHIR R4 (`dirgha_crew/fhir.py`) twins matching `packages/core`, span-verified `_read_transcript` and `_fhir_export`, deterministic emergency short-circuiting in `runner.py`, and adversarial eval corpora (`evals/adk/*.json`, `125` eval cases).
- **Enterprise tenancy & security wiring:** Mounted SCIM 2.0 provisioning routes (`/v1/scim/v2/Users` and `/scim/v2/Users` requiring `org_admin` claims), wired `CmekManager` envelope encryption helpers (`AppDeps.kms` / `cmek` + `cmekKeyId`), wired `PostgresRlsCaseStore` selection via `AppDeps.postgresPool`, added fail-closed startup guards for `CASE_STORE=postgres` and `SANCHO_CMEK_ENABLED=true`, and added [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md).
- **Deterministic eval harness & latency benchmarks:** Added deterministic scoring against `machine_draft` vs review-flag-flipped harness packs and DPDP redaction (`evaluation/metrics.mjs`, `evaluation/fixtures/redaction.json`), plus `npm run bench` (`scripts/bench.mjs` → `evaluation/benchmarks.json` and [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)).
- **Offline prototype release:** Built `@sancho/core` (synchronous red-flag engine, schema-constrained brief compiler, FHIR R4 builder), `@sancho/governance` (Rule 14 evaluator, Ed25519 receipts, DPDP structured identifier redactor), Hono API gateway with store backends and Wispr Flow adapter port, offline-first React PWA (`apps/web`), Playwright E2E checks, and Docker Compose packaging.
- **Android build artifacts & reproducibility probe:** the Android CI job now rebuilds the release APK from cleaned outputs and fails if its SHA-256 changes, and uploads the debug/release APKs with `sha256sums.txt` as the `android-apks` artifact.
- **Android simulation tests:** Robolectric tests for reminder alarm scheduling, boot/reminder receiver behaviour, and recording session-id validation run in the per-push `testDebugUnitTest` gate; manual-only emulator workflows cover connected tests (`.gitea/workflows/android-emulator.yml` on the local runner; `.github/workflows/android-emulator.yml` on free public-repo GitHub runners with KVM).
- **Developer surface:** `GET /v1/openapi.json` serves the implemented API contract (drift-guarded against core route templates by `apps/api/test/openapi.test.ts`; consultation/navigator templates documented as unimplemented, not advertised), plus `docs/developer-quickstart.md`, a Docker smoke workflow (`.github/workflows/docker-smoke.yml`), draft `CLA.md`, `docs/licensing-and-certification.md`, and `docs/pilot-partner-brief.md`.

### Fixed

- **Android API reachability & release gates:** web fetch call sites now resolve core `apiPath` routes through `apps/web/src/net/api-url.ts` (`VITE_API_BASE_URL` build-time origin; relative/offline when unset; invalid bases rejected with `invalid_api_base_url`). Android gains abort-on-error lint, opt-in `key.properties` signing with keystores git-ignored, the instrumented-test package fix (`org.dirgha.sancho`), narrowed FileProvider paths, `android:release`/`android:bundle` scripts, an Android CI job, and `docs/android-build.md` plus `docs/model-provenance.md` (no weights are bundled).
