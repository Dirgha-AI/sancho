<div align="center">
  <img src="assets/banner.png" alt="Dirgha Health clinician-controlled intake, safety screening, and care summaries" width="100%">

# Dirgha Health (sancho)

### The machine gathers and checks. The clinician decides.

</div>

Dirgha Health is a clinical module of Dirgha. Every agent action gets a rule, an owner, and a receipt. Dirgha is security, control and payment infrastructure for enterprise agents and robots.

This repository is the module's source. It ships as `sancho`, and Dirgha calls it the module `health`. It is a prototype on synthetic data.

## What it is

Dirgha Health is an offline-first clinical intake tool. A patient's own words are captured by voice, tap, chat or document, screened against fixed safety rules, and turned into a brief that quotes them exactly. A clinician confirms, edits or rejects each line, and only that approval creates a record.

Medicine is still written for an average body that does not exist: not your genes, your organs, your history or your medicines. A patient gets ninety seconds to explain, and the doctor faces a library nobody can read in time. This module shortens that gap without letting a model decide anything clinical.

## What it does

- **Captures the story in the patient's language.** Voice, tap, chat or document, offline-first, with the exact words kept.
- **Screens for red flags before any model step.** Fixed rules, not a model, and a trigger routes straight to emergency.
- **Removes identifiers before anything leaves the device.** Names and identifier numbers are stripped in the scrub step.
- **Builds a brief from quotes.** Every line points back to an exact quote, and unclear material stays marked unclear.
- **Creates a record only on approval.** The clinician's two-step approval writes a signed receipt and a FHIR record a hospital can exchange.

## How it works

```text
intake → safety screen → privacy scrub → clinical brief → clinician
  │           │ refuse/short-circuit to emergency       │ approve or reject
  │           ▼                                         ▼
  └──── exact quotes kept                    signed record + FHIR export
```

Four stages prepare the brief and the fifth is a person. The safety screen is code, and it runs before the model sees anything. A deterministic guardrail checks each action and fails closed on anything it cannot classify.

Languages today: English, Hindi, Hinglish and Tamil for voice and tap; Arabic for transcription and tap; French and Spanish for text and tap. Native-speaker review of spoken packs is planned; spoken red-flag phrases fail closed to a clinician rather than being guessed. Tap answers work today.

## Try it

```bash
docker compose up --build
# open http://localhost:4000
```

Sample data only, no keys needed, and restarting clears it. Without Docker, `npm ci && npm run demo:offline` runs the same flow with no network calls. The running app also serves `/showcase`, an open developer surface on synthetic data with the recorded verifier panel.

## Clinical scope and roadmap

- **Not a medical device.** No computer diagnosis, no clinical validation, no regulatory clearance.
- **Synthetic data only,** here and in the demo. No real patient data anywhere in this repository.
- **The research brief is a replay** of a recorded example with sample citations. Research behind live consent is on the roadmap, and the screen says so.
- **Demo deployment today.** Production identity, key custody, backups and a clinical pilot are scheduled next.
- **Certification is scheduled.** HIPAA alignment, SOC 2, ISO 27001 and an independent penetration test are scheduled post-pilot milestones.
- **Native-speaker review of pilot language packs is scheduled.** A clinician reads every brief in the pilot languages.

## Links

- **Live demo:** [sancho.dirgha.ai](https://sancho.dirgha.ai)
- **Design:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · **Guardrails:** [`docs/GUARDRAILS.md`](docs/GUARDRAILS.md) · **Language coverage:** [`docs/i18n-coverage.md`](docs/i18n-coverage.md)
- **Record layer:** [Dirgha Science](https://github.com/Dirgha-AI/science) provides the sealed run records behind a case
- **Security:** email [hello@dirgha.ai](mailto:hello@dirgha.ai) with `SECURITY` in the subject
- **Dirgha:** [github.com/Dirgha-AI/dirgha](https://github.com/Dirgha-AI/dirgha)

Apache-2.0.
