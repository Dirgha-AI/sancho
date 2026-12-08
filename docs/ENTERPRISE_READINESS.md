# Enterprise Readiness & Security Controls

**Sancho × Dirgha — Multilingual Healthcare Intake Architecture & Security Controls**

Sancho × Dirgha separates core safety, identity provisioning, data encryption at rest, tenant isolation, and tamper-evident auditability behind explicit fail-closed boundaries. This document distinguishes controls verified directly in code/CI from customer deployment configuration. Repository fixtures are synthetic (`synthetic: true`, zero real PHI); live model/ASR credentials, reviewed phrase packs, and external FHIR/clinical validation remain deployment prerequisites (see Scope Disclosures in `SUBMISSION.md`).

---

## Control Matrix

| Control Area | Implemented in Repository | Deployment Prerequisite |
| :--- | :--- | :--- |
| **Tenant RBAC & Auth** | Bearer token verification (`Apps/api` middleware), tenant-scoped `case_read` / `case_write` / `case_approve` / `org_admin` claims | Connect clinic IdP public keys/JWKS |
| **SCIM 2.0 Provisioning** | `/v1/scim/v2/Users` & `/scim/v2/Users` (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) gated strictly to `org_admin` bearer claims (`apps/api/src/routes/scim.ts`) | Configure enterprise IdP (Okta, Entra ID, Google Workspace) provisioning target |
| **Customer-Managed Keys (CMEK)** | Envelope helper `CmekManager` (`AppDeps.kms` / `AppDeps.cmek` + `cmekKeyId`) and fail-closed startup guard when `SANCHO_CMEK_ENABLED=true` (`apps/api/src/index.ts`, `packages/governance/src/cmek.ts`) | Wire production Cloud KMS / HSM provider adapter |
| **PostgreSQL Row-Level Security (RLS)** | `PostgresRlsCaseStore` & tenant session DDL selecting isolated case/receipt records (`AppDeps.postgresPool`) with fail-closed startup guard on `CASE_STORE=postgres` | Provision managed Postgres instance and apply repository migrations |
| **Cryptographic Clinician Sign-off** | `POST /v1/cases/:id/approve` enforces pinned `trustedPublicKeys` (`403` fail-closed otherwise), seals 7-field BLAKE3 + Ed25519 `SignedReceipt` across all store backends, exposed at `GET /v1/cases/:id/receipt` | Inject clinic-issued clinician Ed25519 public keys via `CLINICIAN_TRUSTED_KEYS` and hardware-backed signing keys |
| **Clinical Safety Boundary** | Synchronous zero-I/O red-flag triage (`@sancho/core` & `safety.py`), fail-closed `unclear` state on unreviewed packs (`ta`/`ar` drafts), schema rejection of diagnosis/assessment/plan/triage/urgency keys | Native-speaker clinician sign-off to promote phrase packs beyond `machine_draft` |
| **LOKAHI Rust/WASM Rule 14 Gate** | Compiled `packages/governance/wasm/lokahi_gate.wasm` (`wasm32-unknown-unknown`, 16,581 bytes) via `@sancho/governance/lokahi-wasm`; Python mirror in the ADK `before_tool_callback`. Exact post-W8 `lokahiWasm` bench: classify `283,560.0 ops/s` (p50 `0.002 ms`, 30,000 samples), red-flag gate `1,454,122.4 ops/s` (p50 `0.000 ms`, 30,000 samples) — see `docs/BENCHMARKS.md` | Rebuild/re-verify the artefact after any Rust gate change; keep upstream parity fixtures green |
| **Arniko DPDP Redaction (cloud dispatch)** | Deterministic Aadhaar, PAN, phone, and e-mail scrubbing (`packages/governance/src/redact.ts` + Python `redact.py`) before downstream logging/cloud dispatch; bench `55,534.3 ops/s` (p50 `0.016 ms`, 30,000 samples) | Legal review & optional NER/gazetteer extension for unstructured names/addresses |
| **Gemini + Google ADK + MCP/HTTP Bridge** | Direct Gemini adapter (`apps/api/src/providers/gemini.ts`, `PROVIDER_MODE=gemini`, key only via `x-goog-api-key` header, `gemini-2.5-flash`); 4-agent ADK `SequentialAgent`; `mcp_server.py` (JSON-RPC 2.0 stdio, governed read-only tools) and `http_server.py` (`GET /health`, `POST /v1/crew/run`, `POST /v1/tools/call`); gateway bridge (`apps/api/src/routes/crew.ts`) behind `DIRGHA_CREW_URL`, rate limit, tenant auth, and `requireCloudConsent`, failing closed `provider_unconfigured` when unconfigured | Configure live `GEMINI_API_KEY`/ASR credentials via Secret Manager; complete live-model `adk eval` verification (needs a key) |
| **Voice + Tap PWA & Capacitor 8 Android** | Offline-first PWA (`apps/web/`, `< 200 KiB` initial gzip budget), separate mic/camera/cloud consent toggles, visual card fallback, on-device queue; Capacitor 8 shell (`@capacitor/android 8.6.2`, Kotlin `SanchoAlarms`/`SanchoAudio`/`SanchoVault`) | Device/clinic pilot validation; live voice binding pending clinical review |
| **Realtime voice / telephony foundation** | ADR 0002, LiveKit media/SIP boundary, call contracts/store, admission control, fail-closed worker skeleton, case-bound voice-session authorization, recording-off prototype fix | Production voice remains disabled until clinical review, durable recording consent, SIP sandbox, load/drain tests, contracts, and pilot sign-off; see `docs/decisions/0002-voice-media-plane.md` |
| **Container & Cloud Run Deployment** | `docker-compose.yml`, `services/dirgha-crew/Dockerfile` (sidecar port `8100`), `deploy/cloudrun-sancho.yaml` (gateway port `4000`, secrets only via Secret Manager `secretKeyRef`, readiness/liveness on `/v1/health`) | Replace image placeholders, provision Secret Manager keys and identity; manifests are ready config, not a live-deployment claim |
| **HL7 FHIR R4 Interoperability** | Deterministic `DocumentReference` + composition bundle export (`packages/core/src/fhir.ts`, Python `fhir.py`); `MedicationRequest` gated on clinician approval events | Validate against facility EHR / ABDM sandbox profile with external HAPI validator |

---

## Startup Fail-Closed Guarantees

When running the standalone gateway (`apps/api/src/index.ts`):
- `CASE_STORE=postgres` fails immediately on boot if Postgres connection dependencies are unconfigured—preventing accidental fallback to an in-memory store.
- `SANCHO_CMEK_ENABLED=true` fails immediately on boot if KMS wrapping dependencies are unconfigured—preventing unencrypted persistence when CMEK is mandated.
- `POST /v1/cases/:id/approve` refuses unsigned or unrecognized-key payloads whenever `CLINICIAN_TRUSTED_KEYS` is enabled.
- `POST /v1/crew/run` (gateway -> dirgha-crew sidecar) fails closed with `provider_unconfigured` when `DIRGHA_CREW_URL` is unset/invalid, and otherwise applies rate limiting, tenant auth, and `requireCloudConsent` before forwarding only crew fields (consent/case identifiers and trust anchors never reach the sidecar payload).

---

## Audit & Supply Chain Hygiene

- **License & Notice Governance:** `npm run licences` and `npm run notices -- --check` validate Apache-2.0 compatible dependency manifests.
- **Security Scan & Size Budget:** `npm run security-audit` scans tracked source files for unsafe patterns/leaked secrets; `npm run size` enforces `< 200 KiB` initial-route gzip budget for clinic PWA delivery over low-bandwidth connections.
