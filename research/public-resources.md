# Public resources, repos and datasets

What we can pull in to close the remaining prep, by need. Licences are taken from
`reference-repos.md` (read from the GitHub API on 2026-11-30) unless marked
**verify**, which means confirm the licence before shipping. This repo rejects GPL,
AGPL, SSPL and non-commercial licences in shipped code (`npm run licences`).

## 1. Gemini Enterprise / Agent Platform — the 25% criterion

| Resource | Licence | Closes | Cost |
| :--- | :--- | :--- | :--- |
| [`google/adk-python`](https://github.com/google/adk-python) (ADK) | Apache-2.0 | The crew runtime and `adk eval` | Free |
| `adk eval` / `adk web` (built into the package) | — | The "68 cases" screen (Scene 8) | Free |
| [Google AI Studio](https://aistudio.google.com/) API keys | Free tier | A live model lane without billing | Free tier |
| [Google Colab](https://colab.research.google.com/) free runtime | — | Running the crew, evals and a temporary `uvicorn` demo when no billing exists | Free |
| [Gemini Live API](https://ai.google.dev/gemini-api/docs/live-api) | — | Scene 2 conversation | Free tier limited; **verify** Live quota |
| Cloud Run / Agent Runtime | — | The deployed trace (Scene 8) | **Needs open billing** |
| [google/adk-recipes](https://github.com/google/adk-recipes) | Apache-2.0 | Reference multi-agent graphs and eval patterns | Read-only |

Colab is a run environment, not a host: Sessions are ephemeral and the terms bar
turning it into a service. Use it to produce the `adk eval` output and a recorded
trace, not to serve the demo.

## 2. Indic speech (Scene 2) and ASR accuracy

| Resource | Licence | Closes |
| :--- | :--- | :--- |
| [AI4Bharat IndicSUPERB / Kathbath / Shrutilipi](https://github.com/AI4Bharat/IndicSUPERB) | **verify** (mostly CC-BY-4.0) | Hindi/Hinglish clips and a WER measurement |
| [Mozilla Common Voice](https://commonvoice.mozilla.org/) (Hindi) | CC0-1.0 | Free, licence-clean speech fixtures |
| [OpenSLR](https://www.openslr.org/) Indic corpora | **verify per corpus** | More Hindi speech |
| [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Apache-2.0 | Offline ASR/TTS for the no-connectivity path |
| [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) | MIT | Offline ASR fallback |
| [SYSTRAN/faster-whisper](https://github.com/SYSTRAN/faster-whisper) | MIT | Server-side ASR |
| [AI4Bharat/IndicTrans2](https://github.com/AI4Bharat/IndicTrans2) | MIT | Hindi transcript → English brief |
| [AI4Bharat/Indic-TTS](https://github.com/AI4Bharat/Indic-TTS) | **verify** | Spoken reminders |
| `AI4Bharat/IndicF5` | none | **Avoid** — no licence |

## 3. Real-time voice and telephony (Scenes 2, and the phone innovation beat)

| Resource | Licence | Closes |
| :--- | :--- | :--- |
| [livekit/agents](https://github.com/livekit/agents) + LiveKit server | Apache-2.0 | The voice transport (already imported) |
| LiveKit SIP + a trunk (Plivo / Exotel / Twilio) | commercial | The feature-phone demo beat |
| [pipecat-ai/pipecat](https://github.com/pipecat-ai/pipecat) | BSD-2-Clause | Turn detection / barge-in reference |

## 4. PII, redaction, DPDP (Scene 5)

| Resource | Licence | Closes |
| :--- | :--- | :--- |
| [data-privacy-stack/presidio](https://github.com/data-privacy-stack/presidio) | MIT | A recognizer registry to extend Arniko past structured IDs |
| DPDP Act 2023 text ([meity.gov.in](https://www.meity.gov.in/data-protection-framework)) | — | The residency/consent language in the deck |
| Aadhaar format + Verhoeff references | — | Tightening the Aadhaar rule |
| [deepset/prompt-injections](https://huggingface.co/datasets/deepset/prompt-injections) | Apache-2.0 (**verify**) | More injection probes for `evals/adk` |

## 5. Clinical interop (Scene 7)

| Resource | Licence | Closes |
| :--- | :--- | :--- |
| [HL7 FHIR R4](https://hl7.org/fhir/R4/) + the JSON Schemas on hl7.org | — | Offline structural validation of our bundles |
| [hapifhir validator-wrapper](https://github.com/hapifhir/org.hl7.fhir.validator-wrapper) | Apache-2.0 | Real validation in CI (container) |
| [openmrs/openmrs-core](https://github.com/openmrs/openmrs-core) + FHIR module | MPL-ish (**verify**) | The import target for the demo |
| [openmrs-esm-core](https://github.com/openmrs/openmrs-esm-core) | MPL-2.0 (**verify**) | Bahmni/OpenMRS UI reference |
| [Bahmni](https://github.com/Bahmni/bahmni-core) | **verify** | District-hospital deployment target |
| [medplum/medplum](https://github.com/medplum/medplum) | Apache-2.0 | A TS-native FHIR store, if a pilot needs one |
| [ABDM sandbox](https://sandbox.abdm.gov.in/) | — | Consent/ABHA flow (deck only) |

## 6. Receipts and audit (Scene 6) — already in the repo

| Resource | Licence | Status |
| :--- | :--- | :--- |
| [`@noble/hashes`](https://github.com/paulmillr/noble-hashes) (BLAKE3) | MIT | Installed, browser + server |
| [BLAKE3 reference](https://github.com/BLAKE3-team/BLAKE3) | Apache-2.0 / CC0 | Hash design reference |
| [sigstore/rekor](https://github.com/sigstore/rekor), [google/trillian](https://github.com/google/trillian) | Apache-2.0 | Transparency-log model for a Phase-2 audit store |
| [in-toto](https://github.com/in-toto/in-toto) | custom | Attestation shape reference |

## 7. Demo assets

| Resource | Licence | Use |
| :--- | :--- | :--- |
| [Google Noto fonts](https://fonts.google.com/noto) | OFL-1.1 | Already vendored for Deva/Arabic/Tamil |
| Synthetic case fixtures in `fixtures/` and `apps/api/fixtures/` | ours | Demo data; never real patient data |

## What to adopt next, by value

1. **ADK + Colab** — already installed locally; use Colab to produce the `adk eval`
   output and a trace when a key exists.
2. **Common Voice Hindi (CC0)** — licence-clean audio to measure ASR honestly.
3. **HL7 FHIR R4 JSON Schemas** — offline bundle validation without Docker.
4. **HAPI validator** — keep for CI once Docker is available.
5. **OpenMRS/Bahmni** — the Scene 7 import target.
6. **LiveKit SIP + trunk** — the phone beat, only after a provider account exists.
