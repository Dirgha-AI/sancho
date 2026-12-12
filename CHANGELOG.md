# Changelog

All notable changes to Sancho are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Personalised research plan & monotone guardrails:** `/research` consent -> scrubbed snapshot preview -> labelled REPLAY brief (synthetic papers, non-diagnostic) -> device-TTS summary; deterministic `guardAction`/`tighten` bridge (signals only tighten), guardrail explorer bounded pass over 240 states, 9,600-row decision-table tests. Final-tree gates (2026-12-12): 875 unit tests, e2e 54/54, 186.60 KiB initial route, Android APK 6,283,662 bytes.
- **Automatic API receipt issuance & in-repo `/receipt` verifier (live case lookup with caseId + token):** `POST /v1/cases/:id/approve` now signs a seven-field BLAKE3 + Ed25519 `SignedReceipt` (`RECEIPT_SIGNING_PRIVATE_KEY_PEM` or ephemeral key in demo mode), persists it atomically with the approval across Memory, JSON, SQLite, and Postgres stores, and serves it at `GET /v1/cases/:id/receipt` under `case_read` tenant RBAC. `/receipt` supports live case lookup (`?caseId=` + optional Bearer token) alongside strict pasted JSON validation, and `scripts/demo-offline.mjs` exercises server-issued receipts end to end.
- **Google ADK `SequentialAgent`, Python FHIR R4 & safety twin:** Wired `google.adk.agents.sequential_agent.SequentialAgent` as `root_agent` (`frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`), implemented Python safety (`dirgha_crew/safety.py`) and HL7 FHIR R4 (`dirgha_crew/fhir.py`) twins matching `packages/core`, span-verified `_read_transcript` and `_fhir_export`, deterministic emergency short-circuiting in `runner.py`, and adversarial eval corpora (`evals/adk/*.json`; the manifest declares 114 cases across 8 sets).
- **Enterprise tenancy & security wiring:** Wired `CmekManager` envelope encryption helpers (`AppDeps.kms` / `cmek` + `cmekKeyId`), wired `PostgresRlsCaseStore` selection via `AppDeps.postgresPool`, added fail-closed startup guards for `CASE_STORE=postgres` and `SANCHO_CMEK_ENABLED=true`, and added [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md).
- **Deterministic eval harness & latency benchmarks:** Added deterministic scoring against `machine_draft` vs review-flag-flipped harness packs and DPDP redaction (`evaluation/metrics.mjs`, `evaluation/fixtures/redaction.json`), plus `npm run bench` (`scripts/bench.mjs` → `evaluation/benchmarks.json` and [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)).
- **Offline prototype release:** Built `@sancho/core` (synchronous red-flag engine, schema-constrained brief compiler, FHIR R4 builder), `@sancho/governance` (Rule 14 evaluator, Ed25519 receipts, DPDP structured identifier redactor), Hono API gateway with store backends and Wispr Flow adapter port, offline-first React PWA (`apps/web`), Playwright E2E checks, and Docker Compose packaging.

### Removed

- **Removed (breaking):** SCIM provisioning routes `GET|POST|PUT|PATCH|DELETE /v1/scim/v2/Users` and `/scim/v2/Users` (and `AppDeps.scimDirectory`/`scimListener`/`onUserDeactivated`, `resolveScimListener`) are removed and now return 404 `not_found` in all modes; the shipped server never accepted a provisioning write (503, no directory was wired), so there is nothing to migrate — disable the IdP provisioning job and provision via the clinic IdP (OIDC-only; IdP owns lifecycle); TS embedders passing a directory get a compile error (intentional) and may pin the prior release or vendor the deleted files from git history.
