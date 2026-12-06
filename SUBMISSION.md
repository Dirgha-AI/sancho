# Sancho — Build with Google Gemini (PS 03)

**Voice-first clinic intake that runs its urgent safety check in deterministic code — before any AI model — and can seal a doctor's approval in a signature that verifies offline. Built for low-cost Android phones and patchy connectivity.**

**Track:** PS 03 — Customer & Frontline Voice Agents  
**Team:** Dirgha AI  
**Delivery status:** Working Docker appliance, offline-verified PWA, four Google ADK agent definitions with a model-free offline runner, and a signed receipt verifier. Synthetic demo data only; the live voice lane and live Gemini sessions are roadmap items, not wired (see Scope). Reproducibility commands and gate results are in [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md).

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
4. **Signed approvals, refused when unsigned:** When trusted clinician keys are configured, the API refuses unsigned approvals with `403` before storing anything. Approved instructions can be sealed into a seven-field BLAKE3 + Ed25519 receipt (governance library; `npm run demo:offline` creates and verifies one) that checks offline in `/receipt` against the bundled synthetic receipt. Automatic receipt issuance on every API approval is not wired.
5. **Hospital interoperability:** Approved cases export as HL7 FHIR R4 document bundles from the TypeScript builder (`GET /v1/cases/:id/fhir`). The repo's FHIR check is the offline structural validation; the external HAPI validator was not run for this build.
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
| **Phase 1 · Complete** | **Offline-Verified Core & Docker Stack** | Full PWA + API + four Google ADK Python agent definitions with Rule 14 gate and model-free offline runner, deterministic emergency rules, encrypted offline sync, signed clinician receipts, FHIR R4 export, standalone static `apps/web` preview support. Sequential live orchestration of the four agents is not wired (`root_agent` is the brief agent). |
| **Phase 2 · Clinical Sign-Off** | **Reviewed Spoken Red-Flag Pack** | Independent clinician review of Hindi, Hinglish, and English spoken red-flag phrase packs (`REVIEWED_PACK`) to unlock live voice emergency routing alongside tap mode. |
| **Phase 3 · Cloud Deployment** | **Gemini Live & Agent Runtime** | Live bidirectional Gemini Live sessions, Vertex/Agent Runtime deployment, and live OpenTelemetry tracing once hackathon cloud credits/billing are active. |

> *Prototype disclaimer: All records and receipts in the demo are synthetic. Sancho is a software prototype, not a medical device.*

---

## Verification summary

Reproducibility commands and exact CI/local audit logs are maintained in [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md).
