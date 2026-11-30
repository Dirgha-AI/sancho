# Reference repositories: what to adopt, what to read, what to avoid

A survey of public repos relevant to the Sancho × Dirgha enterprise build, with a verdict per repo. Star counts, licences, and last-push dates were read from the GitHub API on **2026-11-30**; they will drift, so re-check before acting on a licence claim.

Three verdicts are used:

- **Adopt** — a dependency we install and build on.
- **Read** — no code taken; we learn the pattern or use it as a conformance reference.
- **Avoid** — tempting, but it would violate an invariant, a licence term, or the 200 KiB budget.

---

## 1. Gemini / ADK layer

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`google/adk-js`](https://github.com/google/adk-js) | 1.5k | Apache-2.0 | **Adopt.** The TypeScript ADK, still actively pushed. This is the `services/dirgha-crew` runtime. |
| [`googleapis/js-genai`](https://github.com/googleapis/js-genai) | 1.7k | Apache-2.0 | **Adopt.** The Gemini/Vertex SDK underneath Live and vision calls. Server-side only. |
| [`google-gemini/live-api-web-console`](https://github.com/google-gemini/live-api-web-console) | 2.6k | Apache-2.0 | **Read, then lift patterns.** A React + WebSocket Live API starter. The closest public analogue to our `live-voice.ts` proxy and the `AudioWorklet` capture path. |
| [`google-gemini/gemini-live-api-examples`](https://github.com/google-gemini/gemini-live-api-examples) | 590 | **none** | **Read only.** No licence file means no code we can copy — reading it for API shape is fine, vendoring it is not. |
| [`google/adk-recipes`](https://github.com/google/adk-recipes) | 10.7k | Apache-2.0 | **Read.** Python reference patterns for multi-agent graphs, tool calling, and evals. Useful as a design check on our four-agent graph, useless as code in a TS monorepo. |
| [`google-gemini/cookbook`](https://github.com/google-gemini/cookbook) | 18.1k | Apache-2.0 | **Read.** Current Gemini API behaviour, Live/vision recipes, model names. |
| [`GoogleCloudPlatform/generative-ai`](https://github.com/GoogleCloudPlatform/generative-ai) | 18.0k | Apache-2.0 | **Read.** Cloud-side samples: ADK deployment, Agent Engine, grounding. |

`googleapis/nodejs-speech` is **deprecated** — its content moved into `googleapis/google-cloud-node`. Do not pin it.

## 2. Real-time voice plumbing

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`pipecat-ai/pipecat`](https://github.com/pipecat-ai/pipecat) | 17.5k | BSD-2-Clause | **Read.** The best public reference for turn detection, barge-in, and interruption handling — the parts that make a voice agent feel alive. Python, so no direct integration. |
| [`livekit/agents`](https://github.com/livekit/agents) | 15.4k | Apache-2.0 | **Read.** Same lesson, plus a worked model of agent handoff mid-stream. |

Neither belongs in the hot path: our runtime is ADK for TypeScript, and a second voice framework would create two sources of truth for session state.

## 3. Indic speech, and offline ASR

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx) | 16.3k | Apache-2.0 | **Adopt** for on-prem and Android offline ASR/TTS. C++ with bindings, runs without a GPU, and is the realistic answer to "clinic has no connectivity and no cloud". |
| [`ggml-org/whisper.cpp`](https://github.com/ggml-org/whisper.cpp) | 55.7k | MIT | **Read**, or adopt as the on-prem fallback if sherpa-onnx's Indic coverage disappoints. |
| [`SYSTRAN/faster-whisper`](https://github.com/SYSTRAN/faster-whisper) | 27.1k | MIT | **Read.** Server-side on-prem transcription where a Python container is acceptable. |
| [`AI4Bharat/IndicTrans2`](https://github.com/AI4Bharat/IndicTrans2) | 501 | MIT | **Read.** Hindi/regional translation between the patient's words and the doctor's brief — relevant if the brief must be English while the transcript stays verbatim. |
| [`AI4Bharat/Indic-TTS`](https://github.com/AI4Bharat/Indic-TTS) | 432 | check | **Read.** Spoken dose reminders in the patient's language. |
| [`AI4Bharat/IndicWav2Vec`](https://github.com/AI4Bharat/IndicWav2Vec) | 123 | MIT | **Read.** Indic ASR model family, a candidate for the on-prem adapter. |
| [`AI4Bharat/indicnlp_catalog`](https://github.com/AI4Bharat/indicnlp_catalog) | 642 | check | **Read.** The index of what Indic NLP resources exist and their licences — start here rather than guessing. |
| `AI4Bharat/IndicF5` | 164 | **none** | **Avoid.** No licence means no commercial or redistribution rights. Do not ship it. |

## 4. Privacy, redaction, DPDP

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`data-privacy-stack/presidio`](https://github.com/data-privacy-stack/presidio) | 12.1k | MIT | **Read**, optionally integrate as a sidecar. The reference implementation of PII detection and anonymisation; its analyzer/recognizer registry is a good model for Arniko's rule packs. Python, so it stays out of the request path. |

## 5. Deterministic policy engines

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`cedar-policy/cedar`](https://github.com/cedar-policy/cedar) | 1.9k | Apache-2.0 | **Read.** Rust, compiles to WASM, designed exactly for "authorise this action deterministically". The right *authoring model* if LOKAHI's rule packs ever need an external, auditable format. |
| [`open-policy-agent/opa`](https://github.com/open-policy-agent/opa) | 12.5k | Apache-2.0 | **Read.** Same role, larger ecosystem, WASM target. |
| [`guardrails-ai/guardrails`](https://github.com/guardrails-ai/guardrails) | 7.7k | Apache-2.0 | **Avoid in the safety path.** Validating model output is not the same as gating a clinical action. Rule 14 stays deterministic and ours. |

One policy engine in the hot path. Never two.

## 6. Clinical interop: FHIR, ABDM, OpenMRS

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`medplum/medplum`](https://github.com/medplum/medplum) | 2.8k | Apache-2.0 | **Evaluate for Phase 3.** A TypeScript FHIR R4 server with React components and a client SDK. If a hospital deployment needs a real FHIR store instead of our export-only bundle, this is the shortest path — and it is the only credible TS-native option found. |
| [`hapifhir/org.hl7.fhir.validator-wrapper`](https://github.com/hapifhir/org.hl7.fhir.validator-wrapper) | 54 | Apache-2.0 | **Adopt in CI.** A containerised official FHIR validator. Run our generated R4 bundles through it on every build; it is the only way to know the bundle is valid rather than merely well-shaped. |
| [`Vermonster/fhir-kit-client`](https://github.com/Vermonster/fhir-kit-client) | 189 | MIT | **Read.** A clean Node FHIR client if we ever consume a remote FHIR endpoint. |
| [`smart-on-fhir/client-js`](https://github.com/smart-on-fhir/client-js) | 357 | custom | **Read.** SMART-on-FHIR auth model, relevant once a hospital wants SSO into an EHR. |
| [`openmrs/openmrs-core`](https://github.com/openmrs/openmrs-core) · [`openmrs-esm-core`](https://github.com/openmrs/openmrs-esm-core) | 2.0k · 100 | MPL-ish | **Read.** Our declared import target. Worth an actual import test against a container rather than a claim in the README. |
| ABDM SDKs (`NHA-ABDM/ABDM-ABHA-APP`, `atulai-sg/abdm-sdk`, `BlueBash/abdm-ruby`, `10bedicu/care_abdm`) | 3–41 | mixed | **Read.** Nothing production-grade in TypeScript exists. Use them to understand the consent/ABHA flow; build the client ourselves against the NHA sandbox. |

## 7. Offline-first storage and sync

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`dexie/Dexie.js`](https://github.com/dexie/Dexie.js) | 14.7k | Apache-2.0 | **Already in use.** Keep. |
| [`pubkey/rxdb`](https://github.com/pubkey/rxdb) | 23.4k | Apache-2.0 | **Read.** A reference for conflict resolution in the offline queue, not a replacement — it is far too large for the bundle budget. |
| [`neondatabase/electric`](https://github.com/neondatabase/electric) | 10.4k | Apache-2.0 | **Read.** Server-side sync for the enterprise build where a clinic wants multi-device consistency. Client stays lean. |

## 8. Verification, receipts, audit

| Repo | Stars | Licence | Verdict |
| :--- | ---: | :--- | :--- |
| [`paulmillr/noble-ed25519`](https://github.com/paulmillr/noble-ed25519) | 526 | MIT | **Adopt.** 5 KB of audited JS. Lets the browser verify a receipt signature offline, inside the bundle budget. |
| [`BLAKE3-team/BLAKE3`](https://github.com/BLAKE3-team/BLAKE3) | 6.5k | Apache-2.0 | **Read** (or adopt the WASM build). Canonical hashing for the receipt. |
| [`sigstore/rekor`](https://github.com/sigstore/rekor) | 1.2k | Apache-2.0 | **Read.** A transparency log is the right mental model for the append-only audit store. |
| [`google/trillian`](https://github.com/google/trillian) | 3.8k | Apache-2.0 | **Read.** Merkle-tree-backed verifiable logging, if the audit store ever has to prove non-deletion to a third party. |
| [`in-toto/in-toto`](https://github.com/in-toto/in-toto) | 1.0k | custom | **Read.** Attestation metadata shape for the receipt, if we need to align with supply-chain tooling. |

---

## What to do with this list

1. **Adopt four things now**: `google/adk-js`, `googleapis/js-genai`, `paulmillr/noble-ed25519`, and the HAPI validator container in CI.
2. **Lift patterns, not code**: the Live API console's audio worklet and reconnect handling.
3. **Decide in Phase 2**: sherpa-onnx (offline ASR) and IndicTrans2 (brief translation) — both hinge on measured accuracy on real Hinglish clinic audio, so they need fixtures before adoption.
4. **Decide in Phase 3**: Medplum as a FHIR store versus staying export-only.
5. **Never**: a second policy engine in the safety path, a second voice framework, or any dependency without a licence file. `npm run licences` will catch the last one; the first two need a reviewer who reads this file.

Two cautions that matter more than the list. Star counts say nothing about whether a repo handles Indian clinic audio, and every adoption above except the FHIR validator needs a fixture-based accuracy check before it is trusted with a patient's words. And `npm run gates` enforces licence and notice generation, so a new dependency that fails those gates is a blocked commit, not a follow-up task.
