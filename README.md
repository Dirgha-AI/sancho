<div align="center">

# Sancho

### Personalized medical care, checked by evidence, decided by your doctor.

Open-source medical platform helping doctors, clinics, and hospitals deliver personalized care and verifiable research for their patients — offline-first and doctor-approved.

[Live demo](https://sancho.dirgha.ai) · [Try it](#try-it) · [How it works](#how-it-works) · [Honest scope](#honest-scope)

</div>

---

## The problem

Medicine is still made for an average body that does not exist — not your genes, your organs, your history, or your medicines.

A patient gets ninety seconds to explain what is wrong. The doctor faces a library nobody can read in time. Important things get missed.

Sancho closes that gap. The machine gathers and checks. The clinician decides.

## How Sancho helps

**Patient's words → safety screen → clinician brief → doctor approves → signed record**

1. **Speak or tap.** Your story, in your own words and language — voice, tap, chat, or documents. Offline-first. Exact words kept.
2. **Safety first.** Fixed rules screen for red flags before any AI step. Anything unclear goes to a clinician, never smoothed away.
3. **Doctor decides.** Every line of the brief points back to your exact quote. Only the clinician's approval creates a reminder, prescription, or record.
4. **Provable record.** Each approved case ends with a signed receipt anyone can verify offline, plus a FHIR record hospitals can exchange.

## What you can do today

| | |
|---|---|
| **Patients** | Talk or tap in your language, even offline. Emergency signs route to `tel:112` with no network. |
| **Doctors** | Review exact quotes first, confirm or reject each fact, approve in two steps. |
| **Clinics** | Offline-first capture on shared phones. Multilingual from day one. |
| **Hospitals** | FHIR export, signed audit receipts, and a path from demo to pilot. |

## Try it

```bash
docker compose up --build
```

Open **http://localhost:4000**. Sample data only, no keys needed — restarting the demo clears it.

No Docker? `npm ci && npm run demo:offline` runs the full flow with zero network calls.

Developers: the running app also serves **`/showcase`** — the open developer surface (no login, synthetic data) with the recorded verifier panel and plan tiers.

## How it works

Four stages prepare the brief; the fifth is a human.

`Intake → Safety screen → Privacy scrub → Clinical brief → Clinician`

- **Intake** captures your words. **Safety** is fixed code, no model — a trigger goes straight to emergency.
- **Privacy** removes names and ID numbers before anything leaves the device.
- **Brief** drafts from exact quotes only. Unclear stays unclear.
- **Clinician** confirms, edits, or rejects — then approves.

A deterministic guardrail checks every action before it runs and fails closed on anything unknown. Detail: [Guardrails](docs/GUARDRAILS.md) · [Architecture](docs/ARCHITECTURE.md).

**Research plan** (`/research`): separate consent, default off → preview of exactly what would leave the device → brief. Today that brief is a recorded example with invented papers. Live research behind consent is roadmap — the screen says so.

## Languages

English, Hindi, Hinglish, and Tamil: voice + tap. Arabic: transcribe + tap. French and Spanish: text + tap.

Every spoken pack is a machine draft, not yet native-speaker reviewed — so spoken red-flag phrases fail closed to a clinician. Tap answers work today. [Coverage matrix](docs/i18n-coverage.md).

## Honest scope

- **Not a medical device.** No diagnosis by computer. No clinical validation.
- **Synthetic data only** here and in the live demo. No real patient data.
- **Research brief is a replay**, not live research.
- **Demo deployment only.** Production still needs identity, key custody, backups, and a clinical pilot.

## Roadmap

Live literature research behind consent · clinician login in the app (API-side token verification exists; browser session next) · hospital system connections · native-reviewed phrase packs · first clinic pilot with pre-agreed measures.

## For builders

| Path | What |
|---|---|
| `apps/web/` | Patient + clinician app (React PWA, offline-first) |
| `apps/api/` | Cases, approvals, receipts, FHIR export, tenant auth, provider routes |
| `packages/core/` | Red-flag screen, brief compiler, FHIR builder, languages |
| `packages/governance/` | Policy gate, guardrail, redaction, signed receipts |
| `services/dirgha-crew/` | Four-agent clinical crew (Python sidecar, port 8100) |

Providers (speech, translation, chat) are opt-in and fail closed when unconfigured: [Providers](docs/PROVIDERS.md).

Platform foundations on `main` today: capability ports (identity, FHIR, policy, notify, billing, store, voice) with mock and fail-closed adapters, an append-only case ledger, retention and deletion controls, a crew eval harness with a red-team catalogue, and the full API surface in [docs/api/OPENAPI.md](docs/api/OPENAPI.md). The research substrate — sealed evaluators, sandbox execution, evidence verification — lives in **[Dirgha Science](https://github.com/Dirgha-AI/science)**.

## Documentation

[Architecture](docs/ARCHITECTURE.md) · [Guardrails](docs/GUARDRAILS.md) · [Providers](docs/PROVIDERS.md) · [Testing](docs/TESTING.md) · [Glossary](docs/GLOSSARY.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

**Licence:** Apache-2.0 — [LICENSE](LICENSE) · [NOTICE](NOTICE)

---

*Sancho by Dirgha AI. Research decision support, not medical advice. The clinician decides.*
