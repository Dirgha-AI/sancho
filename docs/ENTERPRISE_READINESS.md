# Enterprise Security, Tenancy & Deployment Architecture

This document summarizes the security, data-isolation, governance, and clinical-safety controls implemented in **Dirgha AI · Sancho**, separating controls **implemented and verified in code today** from **deployment prerequisites** required before processing live patient records.

---

## 1. Security & Cryptographic Non-Repudiation Architecture

| Layer | Mechanism Implemented in Repo | Location | Verification Basis |
| :--- | :--- | :--- | :--- |
| **Clinician Sign-Off Gate** | Ed25519 signature required on `POST /v1/cases/:id/approve` whenever `CLINICIAN_TRUSTED_KEYS` is configured; invalid/missing signatures fail closed with `403 approval_signature_invalid` before persistence. | `apps/api/src/routes/cases.ts`, `apps/api/src/governance/approval-signature.ts` | API integration tests + `scripts/demo-approval-refusal.mjs` |
| **Signed Approval Receipts** | Seven-field BLAKE3 + Ed25519 `SignedReceipt` minted inside `POST /v1/cases/:id/approve` (via `@sancho/governance`), stored atomically alongside approval across Memory, JSON, SQLite, and Postgres stores, and exposed at `GET /v1/cases/:id/receipt`. Pinned via `RECEIPT_SIGNING_PRIVATE_KEY_PEM` (fail-closed on invalid PEM). | `apps/api/src/governance/receipt-issuance.ts`, `apps/api/src/store/` | Offline browser Ed25519 WebCrypto check in `/receipt` + API/store persistence tests |
| **Multi-Tenant Isolation** | Signed JWT RBAC middleware deriving `orgId`, `actorId`, and `roles` strictly from verified JWT claims (ignoring tenant spoof headers/params). | `apps/api/src/middleware/tenant.ts`, `apps/api/src/auth/` | Tenant isolation tests (`apps/api/test/e09-tenant.test.ts`) |
| **Row-Level Security (Postgres)** | SQL schema with RLS policies binding `cases`, `audit_events`, `provenance`, `consents`, and `case_receipts` to `current_setting('app.current_org_id', true)`. | `apps/api/src/store/postgres-rls-store.ts`, `apps/api/src/store/postgres-schema.sql` | Mock-pool SQL/parameter unit tests (`postgres-rls-store.test.ts`); live Postgres pool injected via `AppDeps.postgresPool` |
| **SCIM 2.0 Directory Sync** | Org-admin authenticated `/v1/scim/v2/Users` and `/scim/v2/Users` routes backed by `ScimListener` + tenant-scoped user directory; fails closed (`provider_unconfigured`) when directory is unset. | `apps/api/src/routes/scim.ts`, `apps/api/src/scim/scim-listener.ts` | HTTP route & RBAC suite (`scim-routes.test.ts`) |
| **Envelope Encryption (CMEK)** | AES-256-GCM envelope encryption + key-version rotation + revoked-key fail-closed checks; paired strictly with `cmekKeyId` via `AppDeps` / `getCmekHelper`. | `apps/api/src/crypto/cmek-manager.ts`, `apps/api/src/app.ts` | CMEK unit tests (`cmek-manager.test.ts`) + fail-closed `server.ts` guard |
| **Rule 14 Agent Tool Gate** | Both `@sancho/governance` (TS) and `dirgha_crew/tools.py` + ADK `before_tool_callback` (`governance_gate`) enforce deterministic allow-list + clinician-approval gating on `emit_medication_request`; `fhir_export` emits `MedicationRequest` only with a matching clinician approval event and excludes unapproved OCR items. | `packages/governance/src/policy.ts`, `services/dirgha-crew/dirgha_crew/` | Rule 14 refusal + adversarial prompt-injection + FHIR evals (`evals/adk/run.py`) |

---

## 2. Fail-Closed Startup & Clinical Safety Invariants

- **Safety before generation:** Urgent red flags (`chest pain`, `breathing difficulty`, `fainting`, `heavy bleeding`, or explicit danger answers) trigger deterministic `tel:112` escalation before any LLM brief runs (`packages/core/src/redflags/` and Python safety twin `dirgha_crew/safety.py`).
- **Fail-closed unreviewed rule pack:** Bundled phrase packs are marked `machine_draft`; non-explicit transcripts return `clinician_review_unclear` rather than clearing a case as safe, and live voice telephony (`livekit: null` in `apps/api/src/server.ts`) remains disabled until clinical review sets `REVIEWED_PACK = True`.
- **Fail-closed enterprise config:** In standalone CLI execution (`apps/api/src/server.ts`), requesting `CASE_STORE=postgres` without an embedded `postgresPool` or setting `SANCHO_CMEK_ENABLED=true` without a KMS provider terminates startup cleanly rather than silently storing data unencrypted or in volatile RAM.

---

## 3. Pilot vs. Production Prerequisites (Honest Boundary)

| Capability | Prototype / Deliverable Status | Production Hospital / Enterprise Prerequisite |
| :--- | :--- | :--- |
| **PWA, API, ADK `SequentialAgent`, FHIR R4, Ed25519 Receipts** | Implemented, built, and verified in automated suites & offline demo | Provision clinic TLS ingress, persistent KMS-wrapped receipt signing keys, and clinician-reviewed red-flag packs (`REVIEWED_PACK = True`) |
| **Postgres RLS & SCIM 2.0 & CMEK** | Wired in `createApp(options, deps)` + SQL schema + fail-closed CLI guards | Supply production `pg` pool (`AppDeps.postgresPool`), Cloud KMS adapter (`AppDeps.kms`), and IdP SCIM bearer provisioning |
| **Live Gemini / Vertex / LiveKit Voice** | ADK crew & LiveKit scaffolding present; offline deterministic demo mode active (`DEMO_MODE=true`) | Execute enterprise BAA / DPDP DPA, enable Google Cloud / Vertex billing, and run clinical ASR WER validation on target clinic accents |
| **Clinical & ASR Benchmarks** | Reproducible software latency/throughput + synthetic fixture harness (`docs/BENCHMARKS.md`) | Prospective IRB/clinic validation on real patient audio (real clinical sensitivity/specificity and ASR WER are `not_collected_in_prototype`) |
