# Finale pack — Sancho

> Context: this pack and the timed finale script were written for the WisprFlow
> stage finale demo. For the Build with Google Gemini (PS 03) prototype
> submission, start with `README.md` and `SUBMISSION.md`; the architecture and
> safety claims below are shared, but the event framing differs.

Scaler × WisprFlow · 13 December · team Dirgha AI

---

## The problem

A patient who cannot read still has to get through a clinic intake. The form assumes literacy, the
portal assumes a smartphone data plan, and the triage step assumes someone is free to ask the
dangerous questions. In a busy OPD the patient waits, the history arrives incomplete, and the one
detail that changes the next ten minutes — chest pain, breathlessness — is the detail most easily
lost. Building a prettier form does not fix that. The intake has to be spoken, must work when the
network does not, and must never let a language model decide whether someone is in danger.

## What we built

A voice-first clinic intake with four hard boundaries:

1. **Speech enters through one gateway port.** `AsrProvider` is the only gateway speech-to-text interface. The
   Wispr Flow REST adapter and the bundled fixture transcriber are two implementations of it. No
   route, screen or middleware calls a vendor directly.
2. **Red flags are plain rules, before any model.** The chest-pain and breathing questions are
   evaluated by a synchronous function in `packages/core`. It performs no I/O, needs no key, and
   routes a positive answer straight to 112. An unreviewed phrase pack returns *unclear*, never
   *safe*.
3. **The brief keeps the patient's words.** `compileBrief` labels every model output
   *AI-drafted*, keeps each fact's original-language quote beside any translation, and rejects
   diagnosis, assessment, plan, triage and urgency as fact keys.
4. **A human signs, and the receipt verifies offline.** The approval gate is server-side. The
   seven-field Ed25519 receipt is checked in the browser with WebCrypto and no server.

The finale runs this whole path on recorded fixtures with outbound network calls refused:
`npm run demo:offline`. The same command prints the speech-to-text result, the red-flag decision,
the brief with source quotes, the signed approval and a tamper check.

---

## Architecture

```mermaid
flowchart LR
  P["Patient speaks<br/>Hindi · Hinglish · Tamil"] --> UI["React PWA<br/>on-device queue"]
  UI --> RF["Deterministic red-flag rules<br/>packages/core · no I/O"]
  RF -->|"triggered"| E["Emergency screen<br/>tel:112"]
  RF -->|"unclear / continue"| GW["Hono gateway"]
  GW --> PORT{"AsrProvider port"}
  PORT --> WF["Wispr Flow REST adapter<br/>live, key required"]
  PORT --> FX["Bundled fixture adapter<br/>offline, no key"]
  GW --> EX["Extraction + schema gate<br/>quotes must match the transcript"]
  EX --> BR["Brief compiler<br/>AI-drafted facts + unknowns"]
  BR --> CL["Clinician screen<br/>human review"]
  CL -->|"signed approval"| GW
  GW --> RC["Seven-field receipt<br/>Ed25519"]
  RC --> VF["Offline verifier<br/>browser WebCrypto"]
```

The dependency direction is `web → core ← api`. `core` has no I/O and no framework imports, so the
red-flag rule and the brief compiler can run before a provider exists.

---

## The safety argument

### Deterministic before model

Emergency routing is a fixed rule table over explicit answers and reviewed phrase lists. It is
synchronous, offline and free of provider code. If it triggers, the flow stops: no extraction, no
chat, no model call for that patient. This is the one part of the product that must not depend on a
model being available, correct or funded.

The shipped phrase pack is machine-drafted, so a transcript with no explicit danger answer returns
*unclear* and goes to a clinician for review. That is deliberate: the product never converts an
unreviewed phrase list into reassurance.

### Human signature before action

A model may draft a fact. Only a clinician can approve an instruction. The approval route validates
the prescription with `createApprovedInstruction` and, when trusted keys are configured, rejects a
missing or invalid signature with `403 approval_signature_invalid` before anything is stored.
Patient-facing instruction text is not produced from an unapproved record.

### Evidence, not assertion

- Every model-produced fact carries `draftLabel: "AI-drafted"` and a verbatim `originalText`.
- A patient-sourced fact requires an `evidenceRef` whose span must match the stored transcript.
- A translation is shown only beside its original.
- The receipt signs seven fields; changing one byte fails verification.

---

## What is real and what is mocked

| Piece | Finale status | Notes |
| :--- | :--- | :--- |
| Red-flag rule table + routing | **Real** | `packages/core`, synchronous, no I/O. |
| Brief compiler and schema rejections | **Real** | `packages/core`, property-tested. |
| Server approval gate and audit event | **Real** | Hono route; signature check when keys are configured. |
| Ed25519 receipt create/verify | **Real** | `packages/governance`; browser verifier uses WebCrypto. |
| `AsrProvider` port | **Real** | One interface, two implementations. |
| Wispr Flow REST adapter | **Real code, not exercised live** | No exclusive-access key in the repo. Tests use a stub transport and assert the request shape. |
| Bundled fixture transcriber | **Real code, fixture data** | The offline path. Audio and transcripts are synthetic. |
| Patient, audio, transcripts, medicine names | **Mocked** | `fixtures/`, synthetic only. No real patient data. |
| Demo signing key | **Mocked** | Derived from a documented seed at build time; no private key is committed. A deployment pins a real clinician key. |
| Live Tamil ASR | **Not claimed** | Tamil is covered by the fixture path and the brief test. Live Tamil depends on the provider and the venue model; it is not a finale claim. |
| Arabic | **Not claimed as a spoken demo** | Registry tier is `transcribe_only`; it is not one of the three spoken languages. |

### Indic language proof

| Language | Spoken in the finale | Brief keeps a source quote | How it is proved |
| :--- | :--- | :--- | :--- |
| Hindi (`hi`) | Yes | Yes | `indic-brief.test.ts`, fixture `asr-hi-01` |
| Hinglish (`hi-Latn`) | Yes | Yes | `indic-brief.test.ts`, fixture `asr-hi-latn-01` |
| Tamil (`ta`) | Fixture path only | Yes | `indic-brief.test.ts`, fixture `asr-ta-01` |
| English (`en`) | Clinician language | Yes | `indic-brief.test.ts`, fixture `asr-en-01` |
| Arabic (`ar`) | No | Yes | Transcription-only fixture; not a spoken claim |

---

## Privacy position: DPDP-aware, not HIPAA

We do **not** claim HIPAA. HIPAA needs a US covered entity, a business associate agreement and a
compliance programme we do not have. We are **DPDP-aware**, which for this build means:

- **Consent is per permission.** Microphone, camera and cloud processing are separate, recorded
  choices. With cloud sharing off, nothing leaves the device.
- **Purpose limitation.** Audio is used to produce the intake record, not to train a model or build
  a profile.
- **Data minimisation.** The demo keeps synthetic data; the brief carries facts and source quotes,
  not a full recording, and the receipt carries digests rather than clinical text.
- **Local-first.** The offline path runs with the network off. The on-device queue is encrypted.
- **Retention is stated at the call site.** Demo provenance says nothing left the machine; live
  provenance says the provider handled that call and keeps no copy.
- **A human decides.** No automated denial of care. A red flag routes to emergency; an unclear
  screen routes to a clinician.

This is a design position, not a legal certification. A pilot would add a DPIA, a retention
schedule and a named grievance contact before real patient data.

---

## Build vs integrate

The brief's commodity is speech-to-text transport, not the safety logic.

- **Wispr Flow** is a hosted API with no SDK. The maintained surface is its documented REST
  endpoint, so we wrote a small adapter and pinned the request/response shape with `zod`. No new
  package.
- **The offline fallback is recorded fixtures**, as the brief specifies. `whisper.cpp` (MIT) was
  evaluated as an on-device engine but not bundled: shipping weights and a native binary is a
  larger supply-chain and demo-laptop risk than the fixture path needs.
- **Audio recording** is the browser's own `MediaRecorder`; no wrapper package was added.
- **The red-flag rule table, the brief compiler, the approval gate and the receipt are ours** —
  they are the differentiator and the reason the product can refuse.

No dependency was added for this milestone, so the lockfile and NOTICE are unchanged.

---

## Run it

```bash
npm ci --ignore-scripts
npm run demo:offline              # proof transcript, exits 0, zero network calls
npm run demo:offline -- --serve   # same proof, then serve http://127.0.0.1:8787/?offline=1
```

The `?offline=1` URL forces the reviewed offline banner on screen, so a judge can see which path is
running. `/receipt` verifies the signed record and its **Tamper** button flips one field to show the
failure.

---

## The ask

**Give us one clinic and two weeks.** We will run the offline intake on synthetic data, measure how
often the brief reaches a clinician with a usable source quote, and bring back the red-flag review
pack signed by your clinicians.
