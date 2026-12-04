# Sancho — Build with Google Gemini (PS 03)

**Voice-first clinic intake that keeps urgent safety in deterministic code and every doctor's approval in a signature that verifies offline — built for low-cost Android phones and patchy connectivity.**

**Track:** PS 03 — Customer & Frontline Voice Agents  
**Team:** Dirgha AI  
**Delivery status:** Working Docker appliance, offline-verified PWA, 4-agent Google ADK crew, and signed receipt verifier ready; see [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md) for live portal and voiceover status.

---

## The problem we solve

Clinic intake assumes every patient can read a form, type in the clinic's language, and maintain a reliable data connection. In Indian primary care, over 287 million adults cannot read written forms, and outpatient doctors have under two minutes per patient.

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
4. **Unforgeable approvals:** Unsigned approval requests are refused by the API (`403`). Approved instructions carry a seven-field BLAKE3 + Ed25519 receipt verifiable offline in `/receipt`.
5. **Hospital interoperability:** Approved cases export directly as HL7 FHIR R4 document bundles.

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
5. **Offline Receipt Verifier (`/receipt`):** Verify the seven-field approval offline, then click **Tamper with a field** to watch verification fail closed immediately.

---

## Scope & Roadmap

| Phase | Scope | What it delivers |
| :--- | :--- | :--- |
| **Phase 1 · Complete** | **Offline-Verified Core & Docker Stack** | Full PWA + API + 4-agent Google ADK Python workflow, deterministic emergency rules, encrypted offline sync, signed clinician receipts, FHIR R4 export, standalone static `apps/web` preview support. |
| **Phase 2 · Clinical Sign-Off** | **Reviewed Spoken Red-Flag Pack** | Independent clinician review of Hindi, Hinglish, and English spoken red-flag phrase packs (`REVIEWED_PACK`) to unlock live voice emergency routing alongside tap mode. |
| **Phase 3 · Cloud Deployment** | **Gemini Live & Agent Runtime** | Live bidirectional Gemini Live sessions, Vertex/Agent Runtime deployment, and live OpenTelemetry tracing once hackathon cloud credits/billing are active. |

> *Prototype disclaimer: All records and receipts in the demo are synthetic. Sancho is a software prototype, not a medical device.*

---

## Verification summary

Reproducibility commands and exact CI/local audit logs are maintained in [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md).
