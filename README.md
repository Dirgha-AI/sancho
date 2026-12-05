# Sancho

**Voice-first clinical intake for patients who cannot read or type — keeping urgent safety in deterministic rules and every doctor approval cryptographically verifiable offline.**

Over 287 million adults in India cannot read a standard clinic intake form, while overcrowded outpatient doctors get under two minutes per patient. Sancho replaces paper triage with a calm spoken conversation in the patient's language — today English and Hindi interfaces with Hinglish voice capture on fixture-measured draft packs; no language is supported for spoken red-flag escalation yet (Hindi/Hinglish packs are `machine_draft`, so the spoken path fail-closes to clinician review), and Tamil and Arabic interfaces exist only as unreviewed drafts (see `docs/LANGUAGE-AUDIT.md`) — hands the clinician a 15-second evidence-linked brief, and never diagnoses, prescribes, or schedules medicine without a human doctor's signed approval.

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

- **Patient intake without literacy or connectivity:** Five large tap choices or voice capture in the patient's language (Hindi/Hinglish/English draft packs; spoken red-flag escalation fail-closes to clinician review until a pack is clinician-reviewed and harness-passing), with separate explicit toggles for microphone, camera, and doctor sharing. Nothing leaves the device unless shared.
- **Urgent safety before any AI model:** Explicit chest pain, breathing trouble, fainting, or heavy bleeding escalates directly to an emergency screen and `tel:112` — even in airplane mode.
- **Evidence-first 15-second clinician workspace:** Every extracted fact links back to the patient's original words, unknown fields stay visible, and medicine-strip photos remain tagged as unconfirmed candidates until a clinician reviews them.
- **Unforgeable approvals & offline verification:** Server authorization requires a trusted clinician signature, and every approved instruction issues a seven-field receipt verifiable offline at `/receipt` — altering a single byte fails verification immediately.
- **Four-agent Google ADK crew + FHIR R4:** Coordinates voice intake, safety supervision, identifier redaction, and structured brief generation while exporting standard HL7 FHIR R4 document bundles.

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
| `apps/web` | React 19 offline-first PWA (< 185 KiB initial gzip), `/receipt` browser verifier, Android Capacitor shell |
| `apps/api` | Hono HTTP service for intake, encrypted sync, clinician queue, audit trail, and signature verification |
| `services/dirgha-crew` | Four-agent Google ADK Python workflow (`frontline_voice` -> `safety_supervisor` -> `privacy_redaction` -> `clinical_brief`) |
| `packages/core` | Domain schemas, multi-language clinical catalogs, deterministic red-flag rules, FHIR R4 Bundle builder |
| `packages/governance` | Canonical JSON, BLAKE3 + Ed25519 approval receipts, tool-call policy gate, PII redaction |
| `packages/cloud-adapters` | Swappable local / cloud provider interfaces for ASR, voice, OCR, and storage |
| `evals/adk` | Offline parity and safety-refusal evaluation suite |
| `infra/voice` | LiveKit voice-lane integration scaffolding |

---

## Scope & Roadmap

| Phase | Milestone | Capabilities |
| :--- | :--- | :--- |
| **Phase 1 · Complete** | **Offline-Verified Appliance** | Multi-language intake PWA, offline encrypted sync queue, deterministic emergency escalation, evidence-linked clinician review, signed receipts + browser `/receipt` verifier, FHIR R4 export, 4-agent ADK offline runner, Docker Compose stack. |
| **Phase 2 · Clinical Review** | **Clinician-Signed Voice Pack** | Independent medical sign-off on Hindi, Hinglish, and English spoken red-flag phrase lists (`REVIEWED_PACK`) to enable live spoken voice escalation alongside the deterministic tap path. Hindi/Hinglish packs are now versioned `machine_draft` packs measured by the fixture recall harness (`sancho-M3-language-packs-v1`, `npm run packs:harness`); the sign-off itself (H2) and Sarvam live verification (H1, Salik key) remain pending, so no language is named supported for spoken intake. |
| **Phase 3 · Cloud Scale** | **Gemini Live & Agent Engine** | Live bidirectional Gemini Live voice sessions, GCP Agent Runtime deployment, and live OpenTelemetry traces once cloud billing and keys are provisioned. |

> *Prototype notice: Sancho is an engineering prototype using synthetic demo data. It does not diagnose, prescribe, or replace emergency medical care.*

---

## Verification & changelog

Detailed test matrices, bundle budgets, security audits, and submission status live in [`SUBMISSION_STATUS.md`](SUBMISSION_STATUS.md) and [`CHANGELOG.md`](CHANGELOG.md).

Licensed under **Apache-2.0**. Third-party attributions are tracked in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
