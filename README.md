# Sancho

**Voice-first clinical intake for patients who cannot read or type — urgent safety checks run in deterministic rules before any AI model, and a clinician approval can be checked with an offline Ed25519 receipt.**

Many patients cannot read a standard clinic intake form, and busy outpatient doctors have very little time per patient. Sancho turns intake into a spoken or large-tap conversation — demonstrated in Hindi, Hinglish and English, with Tamil and Arabic present in the language registry/fixtures at lower, unreviewed tiers — and hands the clinician a short, evidence-linked brief. It never diagnoses or prescribes, and it never names a medicine or dose on its own: a patient-facing instruction needs a human clinician's approval.

**In 30 seconds:** who it is for (patients who cannot read or type, and the clinician who receives them) · problem (paper forms assume literacy, connectivity and staff time) · how it works in 3 steps (1. patient speaks or taps in their language with per-permission consent; 2. deterministic red-flag rules run first — chest pain or breathing trouble goes straight to a `tel:112` emergency screen, and anything unclear goes to a clinician, never to "safe"; 3. the clinician reviews a brief that keeps the patient's own words beside every fact, and only a signed approval can issue an instruction, verifiable offline) · value (a usable intake where a form fails, with evidence the clinician can check) · technology (see table below) · what is novel (the gate *before* the model, fail-closed "unclear" for an unreviewed phrase pack, verbatim source quotes on every drafted fact, and offline-verifiable signed receipts).

> **Honest scope up front:** Sancho is an engineering prototype using synthetic demo data only. The live voice lane is disabled in the shipped server (`livekit: null`, `apps/api/src/server.ts`) until the spoken red-flag pack has qualified clinician review (`REVIEWED_PACK = False`, `infra/voice/agent/sancho_voice/gate.py`). Live Gemini voice is roadmap, not wired — see "Technology used, and where".

---

## How it works

```mermaid
flowchart LR
  P["1. Patient Voice / Tap<br/>(Offline-ready PWA)"] --> E{"2. Urgent Red Flags?<br/>(In-process rules)"}
  E -- Yes --> C112["Emergency Screen<br/>One-tap Call 112"]
  E -- No --> R["3. Privacy Redaction<br/>(On-device / DPDP)"]
  R --> B["4. 15-Sec Clinician Brief<br/>(Source quotes + unconfirmed OCR)"]
  B --> S["5. Doctor Sign-Off<br/>(Ed25519 Signed Receipt)"]
  S --> V["6. Offline Receipt Check (/receipt)<br/>& HL7 FHIR R4 Export"]
```

- **Patient intake without literacy or connectivity:** Five large tap choices or voice capture (demonstrated in Hindi, Hinglish and English), with separate explicit toggles for microphone, camera, and doctor sharing. With cloud sharing off, nothing leaves the device. Tamil (`full_voice` registry tier) and Arabic (`transcribe_only` tier) exist in the bundled registry and fixtures with machine-draft, unreviewed packs — they are not claimed as live spoken clinical languages.
- **Urgent safety before any AI model:** Explicit chest pain, breathing trouble, fainting, or heavy bleeding escalates directly to an emergency screen and `tel:112` — even in airplane mode. When the phrase pack is unreviewed, a transcript with no explicit danger answer returns *unclear* and goes to a clinician; it is never converted into "safe".
- **Evidence-first clinician workspace:** Every extracted fact links back to the patient's original words and is labelled AI-drafted, unknown fields stay visible, and medicine-strip photos remain tagged as unconfirmed candidates until a clinician reviews them.
- **Signed approvals, checked two ways:** When trusted clinician public keys are configured (`CLINICIAN_TRUSTED_KEYS`), the API refuses an unsigned or invalidly signed approval with `403 approval_signature_invalid` before storing anything (the zero-key demo build accepts unsigned approvals — see `scripts/demo-approval-refusal.mjs`). `POST /v1/cases/:id/approve` automatically seals the stored approval into a seven-field BLAKE3 + Ed25519 receipt (signing key pinned via `RECEIPT_SIGNING_PRIVATE_KEY_PEM` or ephemeral per process), persists it alongside the approval across Memory, JSON, SQLite, and Postgres stores, and serves it at `GET /v1/cases/:id/receipt`. The browser `/receipt` page loads live case receipts via `?caseId=` / case-ID input (with optional Bearer token for `DEMO_MODE=false`) or verifies pasted `SignedReceipt` JSON offline; altering any field fails verification.
- **Four-agent ADK `SequentialAgent` + FHIR R4 export + enterprise isolation:** `services/dirgha-crew` wires `google-adk` `SequentialAgent` as `root_agent` (`frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`) behind a Rule 14 tool gate, plus a deterministic offline runner with emergency short-circuiting, `_read_transcript` span validation, and real HL7 FHIR R4 document bundle export mirroring `packages/core/src/fhir.ts`. The API additionally wires SCIM 2.0 user provisioning (`/v1/scim/v2/Users` under `org_admin` RBAC), CMEK AES-256-GCM envelope encryption helpers, and Postgres RLS store/schema guards (failing CLI startup closed unless an embedder pool/KMS provider is supplied — see [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md)).

### Technology used, and where

| Technology | Actually used in this build | Where |
| :--- | :--- | :--- |
| Deterministic red-flag rules (TypeScript, no I/O) | **Live** — the shipped demo path | `packages/core/src/redflags/` |
| React 19 PWA + Hono API | **Live** | `apps/web`, `apps/api` |
| Google ADK (Python) | **Live `SequentialAgent` `root_agent`** over all 4 agents + Rule 14 gate + emergency short-circuit; offline runner calls no live model | `services/dirgha-crew/dirgha_crew/agents.py`, `runner.py` |
| Gemini model | Model name is configurable (`GEMINI_TEXT_MODEL`, default `gemini-flash-latest`) but the demo calls **no live Gemini model** | `services/dirgha-crew/dirgha_crew/agents.py` |
| Gemini Live / Vertex Agent Engine | **Roadmap only** — not implemented in the voice agent (`infra/voice/.env.example`: "Gemini Live is not implemented in this voice agent") | Phase 3 below |
| Ed25519 + BLAKE3 receipts | **Live end-to-end** — auto-issued on `POST /v1/cases/:id/approve`, persisted in stores, served on `GET /v1/cases/:id/receipt`, verified in `/receipt` | `apps/api/src/governance/receipt-issuance.ts`, `packages/governance`, `apps/web/src/receipt/` |
| Enterprise tenancy (SCIM, CMEK, Postgres RLS) | **Wired into `createApp(options, deps)` + fail-closed CLI guards** (requires embedder `postgresPool`/`kms` or fails startup closed) | `apps/api/src/routes/scim.ts`, `crypto/cmek-manager.ts`, `store/postgres-rls-store.ts`, `docs/ENTERPRISE_READINESS.md` |
| HL7 FHIR R4 | **Live** TypeScript + Python (`dirgha_crew`) document bundle builders; repo validation is the offline structural check (external HAPI validator not run) | `packages/core/src/fhir.ts`, `services/dirgha-crew/dirgha_crew/fhir.py`, `scripts/validate-fhir.mjs` |
| Wispr Flow ASR adapter | **Real adapter code, not exercised live** — tests use a stub transport; the bundled path is the fixture transcriber | `apps/api/src/providers/wisprflow.ts`, `docs/finale-pack.md` |
| LiveKit voice lane | Transport code present but disabled in the shipped server pending clinician review | `apps/api/src/server.ts` (`livekit: null`) |

---

## Run the Docker appliance (zero API keys)

```bash
docker compose up --build
```

Open **http://localhost:4000**. Starts the API and production web PWA (`DEMO_MODE=true`, in-memory synthetic store, zero external keys required):

- **Patient dashboard:** `http://localhost:4000/`
- **Guided intake (Hindi / Hinglish / English):** `http://localhost:4000/intake`
- **Offline emergency check:** `http://localhost:4000/emergency`
- **Clinician evidence workspace:** `http://localhost:4000/clinician`
- **Offline signed receipt verifier:** `http://localhost:4000/receipt`

### Local development (Node 22+ & Python 3.12)

```bash
npm ci
npm run build
npm run dev
```

To verify the server-side signature gate and FHIR export locally:

```bash
node scripts/demo-approval-refusal.mjs
node scripts/validate-fhir.mjs
```

---

## Project structure

| Path | Role |
| :--- | :--- |
| `apps/web` | React 19 offline-first PWA (182.67 KiB initial gzip measured 6 Dec 2026, budget < 185 KiB), live/offline `/receipt` browser verifier, Android Capacitor shell |
| `apps/api` | Hono HTTP service for intake, encrypted sync, clinician queue, approval signatures, Ed25519 receipt issuance, SCIM 2.0, CMEK helpers, and Postgres RLS adapter |
| `services/dirgha-crew` | Google ADK `SequentialAgent` (`root_agent`) chaining `frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief` with Rule 14 gate, deterministic emergency short-circuit runner, and real FHIR R4 builder |
| `packages/core` | Domain schemas, multi-language clinical catalogs, deterministic red-flag rules, FHIR R4 Bundle builder |
| `packages/governance` | Canonical JSON, BLAKE3 + Ed25519 approval receipts, tool-call policy gate, PII redaction |
| `packages/cloud-adapters` | Swappable local / cloud provider interfaces for ASR, voice, OCR, and storage |
| `evals/adk` | Offline parity and safety-refusal evaluation suite |
| `infra/voice` | LiveKit voice-lane integration scaffolding |

---

## Scope & Roadmap

| Phase | Milestone | Capabilities |
| :--- | :--- | :--- |
| **Phase 1 · Complete** | **Offline-Verified Appliance** | Multi-language intake PWA, offline encrypted sync queue, deterministic emergency escalation, evidence-linked clinician review, signed receipts + browser `/receipt` verifier, FHIR R4 export, 4-agent ADK definitions + offline runner, Docker Compose stack. |
| **Phase 2 · Clinical Review** | **Clinician-Signed Voice Pack** | Independent medical sign-off on the spoken red-flag phrase lists (`REVIEWED_PACK`) to enable the live spoken voice lane alongside the deterministic tap path. |
| **Phase 3 · Cloud Scale** | **Gemini Live & Agent Engine** | Live bidirectional Gemini Live voice sessions, GCP Agent Runtime deployment, and live OpenTelemetry traces once cloud billing and keys are provisioned. |

> *Prototype notice: Sancho is an engineering prototype using synthetic demo data. It does not diagnose, prescribe, or replace emergency medical care.*

---

## Verification & changelog

Detailed test matrices, bundle budgets, security audits, and submission status live in [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md), [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md), [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md), and [`CHANGELOG.md`](CHANGELOG.md).

Licensed under **Apache-2.0**. Third-party attributions are tracked in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
