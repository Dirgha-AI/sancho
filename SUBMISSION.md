# Sancho — Build with Google Gemini (PS 03)

**Voice-first clinic intake that runs its urgent safety check in deterministic code — before any AI model — and can seal a doctor's approval in a signature that verifies offline. Built for low-cost Android phones and patchy connectivity.**

**Track:** PS 03 — Customer & Frontline Voice Agents  
**Team:** Dirgha AI  
**Delivery status:** Working Docker appliance, offline-verified PWA, Google ADK `SequentialAgent` four-agent pipeline with deterministic emergency short-circuiting and a model-free offline runner, automatic API Ed25519 receipt issuance + browser `/receipt` verifier, SCIM 2.0 / CMEK / Postgres RLS wiring with fail-closed CLI guards, and reproducible `npm run bench` telemetry. Synthetic demo data only; the live voice lane and live Gemini sessions are roadmap items, not wired (see Scope). Reproducibility commands, benchmarks, and enterprise controls are in [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md), [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md), and [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md).

**The concept in 30 seconds:** for patients who cannot read or type and the clinicians who receive them — (1) the patient speaks or taps in their language, with separate consent switches; (2) deterministic rules screen for chest pain and breathing trouble first, routing to `tel:112` or to a clinician as *unclear*, before any model runs; (3) the clinician reviews a brief that keeps the patient's own words beside every drafted fact, and only a clinician approval can issue an instruction. What is novel is the gate before the model, the fail-closed *unclear*, and receipts that verify with no server. Technology actually used: TypeScript deterministic core + React PWA/Hono API for the shipped path, Google ADK (Python) agent definitions and Rule 14 gate for the crew layer, Ed25519/BLAKE3 governance receipts, and an HL7 FHIR R4 bundle builder. No live Gemini model is called in the demo (details in the README technology table).

---

## The problem we solve

Clinic intake assumes every patient can read a form, type in the clinic's language, and maintain a reliable data connection. Many patients in Indian primary care cannot read a written intake form, and outpatient doctors have very little time per patient.

Sancho turns intake into a structured spoken conversation in the patient's language and hands the clinician a 15-second evidence-linked brief. It is intentionally narrow:

- It never diagnoses or recommends treatment.
- It never names a medicine or dose on its own.
- Every medicine reminder requires an explicit, cryptographically signed human doctor approval.

---

## End-to-end architecture

```mermaid
flowchart LR
  U["Patient (Hindi / Hinglish / EN)"] --> W["Offline PWA<br/>(IndexedDB Queue)"]
  W --> G1["1. Voice Agent<br/>(Google ADK)"]
  G1 --> G2["2. Safety Supervisor<br/>(Deterministic 112 Rules)"]
  G2 --> G3["3. Privacy Redaction<br/>(DPDP Identifier Masking)"]
  G3 --> G4["4. Clinical Brief<br/>(Source Spans + FHIR R4)"]
  G4 --> C["Clinician Workspace<br/>(Ed25519 Signed Sign-Off)"]
  C --> R["/receipt Browser Verifier<br/>(Works with Zero Network)"]
```

### Key product guarantees

1. **Per-permission consent:** Microphone, camera, and doctor sharing are separate switches; private on-device storage is the default.
2. **Offline emergency escalation:** Chest pain or breathing difficulty routes straight to Emergency and a one-tap `tel:112` dialer in airplane mode, before any model call.
3. **15-second source-linked brief:** Clinicians see the patient's exact quote beside the English summary, visible unknown fields, and unconfirmed strip-OCR candidates.
4. **Signed approvals & auto-issued receipts:** When trusted clinician keys are configured (`CLINICIAN_TRUSTED_KEYS`), the API refuses unsigned approvals with `403 approval_signature_invalid` before storing anything. Every `POST /v1/cases/:id/approve` automatically signs a seven-field BLAKE3 + Ed25519 receipt, stores it atomically alongside the approval, and exposes `GET /v1/cases/:id/receipt`, which `/receipt` loads and checks offline with zero network calls (`npm run demo:offline` proves the full server-issued flow).
5. **Hospital interoperability & enterprise tenancy:** Approved cases export as HL7 FHIR R4 document bundles from both the TypeScript builder (`GET /v1/cases/:id/fhir`) and the ADK crew (`_fhir_export`). SCIM 2.0 `/v1/scim/v2/Users` routes, CMEK envelope encryption, and PostgreSQL RLS storage/DDL are wired for embedders via `AppDeps` (`docs/ENTERPRISE_READINESS.md`), failing closed on CLI startup if enabled without a backing pool or KMS provider.
6. **Honest limits:** The live voice lane is disabled pending clinician review of the spoken red-flag pack, all language packs in the bundled registry are machine-draft/unreviewed, and no live Gemini model is called in the demo. Arabic is a `transcribe_only` registry tier — not a spoken demo language.

---

## One-command Docker demo (zero keys required)

```bash
docker compose up --build
```

Open **http://localhost:4000** (`DEMO_MODE=true`, synthetic records only):

1. **Home (`/`):** Tap **Consult Sancho** or inspect the plain-English safety pillars.
2. **Consent & Intake (`/intake`):** Switch to Hindi/Hinglish and test explicit per-permission toggles.
3. **Offline Emergency (`/emergency`):** Toggle browser offline mode and confirm immediate `tel:112` escalation.
4. **Clinician Workspace (`/clinician`):** Open the synthetic case, expand **Show source evidence**, inspect the unconfirmed OCR candidate, and review the prescription gate.
5. **Offline Receipt Verifier (`/receipt`):** Verify the bundled synthetic seven-field receipt offline, then click **Tamper with a field** to watch verification fail closed immediately.

---

## Scope & Roadmap

| Phase | Scope | What it delivers |
| :--- | :--- | :--- |
| **Phase 1 · Complete** | **Offline-Verified Core & Enterprise Governance** | Full PWA + API + Google ADK `SequentialAgent` chaining all 4 agents with Rule 14 gate & offline emergency short-circuit runner, auto-issued Ed25519 receipts + `/receipt` live/offline verifier, FHIR R4 export in TS + Python, SCIM 2.0 / CMEK / Postgres RLS wiring, reproducible `npm run bench` & deterministic red-flag/DPDP harness (`774` JS/TS tests, `51` E2E, `58` ADK tests, `125/125` ADK evals). |
| **Phase 2 · Clinical Sign-Off** | **Reviewed Spoken Red-Flag Pack** | Independent clinician review of Hindi, Hinglish, and English spoken red-flag phrase packs (`REVIEWED_PACK`) to unlock live voice emergency routing alongside tap mode. |
| **Phase 3 · Cloud Deployment** | **Gemini Live & Agent Runtime** | Live bidirectional Gemini Live sessions, Vertex/Agent Runtime deployment, and live OpenTelemetry tracing once hackathon cloud credits/billing are active. |

> *Prototype disclaimer: All records and receipts in the demo are synthetic. Sancho is a software prototype, not a medical device.*

---

## Verification summary

Reproducibility commands, benchmarks, and exact CI/local audit logs are maintained in [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md), [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md), and [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md).
