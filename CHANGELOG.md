# Changelog

All notable changes to Sancho are recorded here. Dates are commit dates.

## [Unreleased]

### Added

- **API receipt auto-issuance & live `/receipt` verifier (`S1`):** `POST /v1/cases/:id/approve` now signs a seven-field BLAKE3 + Ed25519 `SignedReceipt` (`RECEIPT_SIGNING_PRIVATE_KEY_PEM` or ephemeral key), stores it atomically with the approval across Memory, JSON, SQLite, and Postgres stores, and serves it at `GET /v1/cases/:id/receipt` under `case_read` tenant RBAC. `/receipt` supports live case lookup (`?caseId=` + optional Bearer token) and strict pasted JSON validation; `scripts/demo-offline.mjs` now exercises server-issued receipts end to end.
- **Google ADK `SequentialAgent`, Python FHIR R4 & safety twin (`S2`):** Wired `google.adk.agents.sequential_agent.SequentialAgent` as `root_agent` (`frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`), implemented Python safety (`dirgha_crew/safety.py`) and HL7 FHIR R4 (`dirgha_crew/fhir.py`) deterministic twins of `packages/core`, real `_read_transcript` span verification and `_fhir_export`, deterministic emergency short-circuiting in `runner.py`, and adversarial eval corpora (`evals/adk/{redflags,fhir,injection,dpdp}.json`, 125/125 passing).
- **Enterprise tenancy & security wiring (`S3`):** Mounted SCIM 2.0 provisioning routes (`/v1/scim/v2/Users` and `/scim/v2/Users` requiring `org_admin` claims), wired `CmekManager` envelope helper (`AppDeps.kms` / `cmek` + `cmekKeyId`), wired `PostgresRlsCaseStore` selection via `AppDeps.postgresPool`, added fail-closed standalone startup guards for `CASE_STORE=postgres` and `SANCHO_CMEK_ENABLED=true`, and added [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md).
- **Deterministic eval harness & latency benchmarks (`S4`):** Replaced `NOT_AVAILABLE` stubs in `evaluation/metrics.mjs` with deterministic scoring against shipped `machine_draft` vs review-flag-flipped harness packs and DPDP redaction (`evaluation/fixtures/redaction.json`), and added `npm run bench` (`scripts/bench.mjs` → `evaluation/benchmarks.json` + [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)).
- Wispr Flow REST speech-to-text adapter behind the `AsrProvider` port, a timed
  finale script/pack, and `npm run demo:offline` — the intake → red-flag → brief →
  approval → Ed25519 receipt path on bundled fixtures with global fetch refusing
  every call (`cd8858a`, 2026-12-05). The adapter is covered by stub-transport
  tests; it was not exercised against a live Wispr Flow key.
- FHIR R4 bundle validation script (`scripts/validate-fhir.mjs`, `07d1216`).

### Changed

- Updated `.env.example` with `RECEIPT_SIGNING_PRIVATE_KEY_PEM`, `CLINICIAN_TRUSTED_KEYS`, `CMEK_KEY_ID`, and accurate fail-closed enterprise wiring documentation.
- Documentation hygiene pass (2026-12-06): README/SUBMISSION claims aligned accurately to verified capabilities; absolute local paths and personal identifiers removed from public status docs.

## Earlier

- White UI polish, Docker workspace build fix, and roadmap docs (`f4a594f`,
  2026-12-04).
- Offline receipt verifier, server-enforced clinician approval signature,
  governed four-agent ADK crew with offline evals, and FHIR R4 export in the
  TypeScript core (late November – December 2026 commits).
