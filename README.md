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

If you want to change a default, copy `.env.example` to `.env`. Every value in it is optional.

### One clinic, one laptop, no internet

For a health centre with no reliable internet, `./scripts/clinic-box.sh install` prepares a self-contained box: a local SQLite store, per-clinician Ed25519 signing keys, signed approval receipts, dated backups and an air-gapped mode that refuses outbound calls. It prints the LAN URL and a QR code for the clinician device. See [docs/clinic-box.md](docs/clinic-box.md) and the one-page [runbook](docs/clinic-runbook.md). The box is a deployment floor, not a new clinical feature.

### What works with zero keys

Everything in the demo path:

- Voice intake in Hindi and English — 3 illness pathways, 7 spoken questions each
- Answer by voice **or** by five large tap buttons (Yes / No / Not sure / Repeat / Stop)
- Deterministic red-flag screening and the emergency call screen
- Offline capture into an encrypted on-device queue, and later sync
- Medicine-strip photo capture with an unconfirmed OCR candidate
- Clinician review queue, approval gate and audit trail
- Medicine reminder calls with taken / snooze / skip
- FHIR R4 document Bundle export

### What needs a key (and what happens without one)

| Optional service | Env var | Behaviour when unset |
| --- | --- | --- |
| OpenRouter chat (free-tier NVIDIA Nemotron) | `OPENROUTER_API_KEY` | Chat falls back to deterministic scripted replies. The UI labels the source. |
| Cloud speech synthesis | `SMALLEST_API_KEY`, `SARVAM_API_KEY` | Pre-recorded prompts, then browser speech synthesis. |
| Cloud transcription | `WHISPER_API_KEY` | Answers are stored as audio and marked "waiting to transcribe". |

A missing key is a degraded feature, never a crash and never a blank screen.

---

## The safety model

This is the part that matters most, so it is explicit:

1. **Emergency routing is deterministic code, not a model call.** Chest pain, breathlessness, fainting and heavy bleeding are matched by rules and route straight to an emergency screen with a `tel:112` action. A model outage, a bad completion or a slow provider cannot disable it.
2. **A human approves before anything becomes an instruction.** The approval gate is enforced on the server, not hidden in the UI, and every decision is written to an audit trail.
3. **The model is never the clinician.** The live chat provider is prompted to reply in the patient's own language and script, to ask at most one clarifying question, and to refuse diagnosis, prescription, medicine names and doses.
4. **Consent is per-permission and recorded.** Microphone, camera and send-to-clinician are separate choices. With cloud sharing off, nothing leaves the phone.
5. **OCR output is a candidate, never a fact.** A tablet name read from a photo stays unconfirmed until a clinician verifies it.

---

## How a visit flows

```
patient speaks
      │
      ▼
deterministic red-flag check ──► emergency screen + call 112
      │
      ▼
7 spoken questions, answered by voice or large buttons
      │
      ▼
encrypted on-device queue (works offline, syncs later)
      │
      ▼
structured brief in the clinician queue
      │
      ▼
clinician reviews, edits, approves  ──► audit trail
      │
      ▼
FHIR R4 document Bundle export + patient reminder schedule
```

---

## Languages

The bundled registry covers **Hindi, English, Tamil and Arabic**. Hindi and English are the fully wired demo path. Language is chosen once and applied to the whole session — questions, buttons, consent, reminders and the clinician-facing summary — so a patient never sees a mixed-language screen.

Clinical strings carry a review status. Text that has not been reviewed in the active language falls back to a reviewed language and says so on screen, rather than silently showing an unreviewed machine translation.

---

## Project layout

```
packages/core     Shared contracts, language registry, safety rules, FHIR export
apps/api          Hono Node API: intake, cases, clinician queue, providers
apps/web          React 19 + Vite PWA, offline store, Capacitor Android shell
scripts/          Dev server, quality gates, bundle/licence/PWA/security audits
tests/            Cross-package boundary and property tests
evaluation/       Synthetic evaluation harness and metrics
fixtures/         Synthetic demo data — no real patient data anywhere
```

Roughly **26,000 lines** of TypeScript, Kotlin and Java across 328 source files.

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