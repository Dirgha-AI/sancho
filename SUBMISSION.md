# Sancho — Technical Summary

**Voice-first, offline-capable clinical intake with deterministic red-flag triage, quote-anchored briefs, Google ADK agent orchestration, and offline-verifiable Ed25519 approval receipts.**

**Built stack:** Multi-workspace Node/TypeScript gateway & PWA (`packages/core`, `packages/governance`, `packages/cloud-adapters`, `apps/api`, `apps/web`), Docker appliance (`docker compose up`), Python Google ADK `SequentialAgent` crew (`services/dirgha-crew`), deterministic metric & latency benchmarks ([`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)), and enterprise tenancy/security controls ([`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md)).

---

## The Problem

Patients who cannot read digital forms or type in English still have to navigate outpatient clinic intake. Unreliable clinic Wi-Fi stalls cloud forms, while free-form LLM chatbots risk missing critical warning signs or inventing diagnoses. Clinics also need tamper-evident records showing exactly what a clinician signed—verifiable even when the network goes down.

---

## How Sancho Solves It

1. **Pre-model deterministic red-flag triage (`@sancho/core` + `dirgha_crew/safety.py`):** Urgent warning signs (chest pain, breathing distress) execute synchronously in pure code before any AI model runs, routing straight to `tel:112` without waiting on network latency or API keys. Unreviewed language packs fail closed to `unclear`.
2. **Quote-anchored clinical briefs:** Every drafted summary entry keeps its exact original-language patient quote next to any translation. The schema strictly rejects `diagnosis`, `assessment`, `plan`, `triage`, and `urgency` keys, and medicine-strip OCR extracts remain flagged unconfirmed until human sign-off.
3. **Server-enforced human sign-off & automatic Ed25519 receipts:** `POST /v1/cases/:id/approve` checks clinician signatures against pinned `trustedPublicKeys` (`HTTP 403` fail-closed on missing/untrusted signatures), seals a seven-field BLAKE3 + Ed25519 `SignedReceipt` atomically across Memory/JSON/SQLite/Postgres stores, serves it via `GET /v1/cases/:id/receipt`, and enables instant WebCrypto verification (and 1-byte tamper detection) in the offline browser verifier at `/receipt`.
4. **Governed Google ADK multi-agent orchestration:** `services/dirgha-crew` defines a `SequentialAgent` `root_agent` (`frontline_voice -> safety_supervisor -> privacy_redaction -> clinical_brief`) with a mandatory Rule 14 `before_tool_callback` (`governance_gate`), deterministic emergency short-circuiting, span-verified `_read_transcript`, and HL7 FHIR R4 document Bundle export (`_fhir_export`).
5. **Enterprise tenancy & fail-closed configuration:** Supports SCIM 2.0 user provisioning (`/v1/scim/v2/Users` requiring `org_admin`), envelope encryption (`CmekManager` + KMS injection), PostgreSQL RLS (`PostgresRlsCaseStore`), and fail-closed startup guards whenever Postgres or CMEK flags are enabled without external backing stores.

---

## Verified Offline & Container Execution

| Check | Outcome |
| :--- | :--- |
| `npm run demo:offline` | Full intake -> triage -> brief -> approve -> server-issued receipt -> 1-byte tamper rejection with `0` outbound network calls |
| `node scripts/validate-fhir.mjs` | Offline structural validation pass across generated HL7 FHIR R4 document Bundles |
| `docker compose up --build` | Healthy API & PWA container serving `/v1/health` and `/receipt` on port `4000` with synthetic fixtures |
| `npm run bench` & `npm run eval:metrics` | In-process crypto/triage/redaction/HTTP benchmarks ([`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)) and deterministic fixture metric checks |
| `pytest services/dirgha-crew/tests` & `evals/adk/run.py` | Python TS-parity checks, tool-boundary enforcement, and offline ADK safety/FHIR/injection/DPDP eval suite |

---

## Scope Disclosures

- Repository fixtures, audio tones, and demonstration signing keys are **synthetic** (`synthetic: true`, zero real PHI).
- Live third-party ASR calls (Wispr Flow, Sarvam, Whisper) and live Gemini API network sessions require configured external keys; automated CI and bundled demos execute deterministically offline.
- HL7 FHIR R4 output passes repository structural checks; external HAPI FHIR profile validation, native-speaker review of `ta`/`ar` draft phrase packs, and clinical regulatory clearance remain deployment prerequisites.
