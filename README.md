<div align="center">

# Sancho | Voice Clinic

**A clinic front desk for people who cannot read or type.**

[Live Demo](https://sancho.dirgha.ai) · [Demo Video (YouTube)](https://www.youtube.com/watch?v=A2-RI2_6NE8)

<br />

<img src="assets/sancho-homepage.png" alt="Sancho — Voice Clinic homepage" width="900" />

</div>

Sancho lets a patient tap one button and speak their symptoms in their own language. It asks a short, spoken set of questions, works with no network, and turns the conversation into a structured brief that a **human clinician** reviews and approves. It does not diagnose. It does not prescribe. It never names a medicine or a dose to a patient.

---

## Run it in one command

```bash
docker compose up --build
```

Then open **http://localhost:4000**. That is the real app, not a server landing page.

**No `.env` file. No API keys. No accounts. No network services.** The container defaults to `DEMO_MODE=true` and an in-memory case store, so it starts clean, writes nothing to disk, and uses synthetic data only.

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

### Local development

```bash
npm ci
npm run dev        # API + web with hot reload
npm run typecheck
npm test           # 610 tests across the monorepo
npm run gates      # full verification gate suite
```

Node 22 or newer. `npm test` builds `packages/core` first, so run it before the app tests if you are running a workspace on its own.

---

## What is built, and what is not

**Built and verified:** the full intake-to-approval-to-export loop above, offline persistence, deterministic safety routing, the clinician gate, reminders, four-language string catalogs, and a single-container deployment that boots with no secrets.

**Not built:** real ASR in the browser (audio is captured and queued; cloud transcription is optional), a production identity provider, clinical validation against real patients, and any regulatory clearance. All patient data in this repository and in the live demo is **synthetic**. Sancho is a prototype, not a medical device, and it is not a substitute for emergency care.

---

## Contact

Questions, pilot inquiries, or feedback — reach out on X:

[![X @salik](https://img.shields.io/badge/X-@salik-111C16?style=for-the-badge&logo=x&logoColor=white)](https://x.com/salik)

---

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).