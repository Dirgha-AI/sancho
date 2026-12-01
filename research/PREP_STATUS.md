# Prep status — demo scenes and what is left

Updated 1 December 2026. Branch `feat/import-voice-lane`. This is the honest state of
the build against `demo-storyboard.md`, so the recording plan rests on what exists
rather than on intent.

## Scene status

| # | Scene | Status | What exists | What is left |
| :-- | :--- | :--- | :--- | :--- |
| 1 | The room | n/a | — | Filming only |
| 2 | Live Hindi conversation | **Not built** | LiveKit transport imported; consent-gated token route; deterministic gate in-process | A Gemini Live client and barge-in turn loop; **needs a key** |
| 3 | Evidence brief + her audio | **Partial** | Source-linked facts, transcript evidence, unknown fields, `AudioEvidence` panel, span offsets on facts | Play the exact audio span on click; the conflict card |
| 4 | Red flag offline | **Works, with a caveat** | Deterministic gate wired in the intake machine; escalates offline | Spoken phrases need a **clinician review** of the pack; the tap-answer path escalates today |
| 5 | Refusal on camera | **Done (API)** | `POST /v1/cases/:id/approve` verifies an Ed25519 clinician approval; stripped/replayed signatures are refused (`approval_signature_invalid`) | Show the refusal inside the clinician screen |
| 6 | Receipt verify offline | **Done** | `/receipt` page verifies the seven fields with WebCrypto + BLAKE3 in the browser, with a tamper toggle | None |
| 7 | FHIR → OpenMRS import | **Partial** | FHIR R4 document Bundle export from the case | OpenMRS/Bahmni import; HAPI validator in CI |
| 8 | Trace + `adk eval` | **Partial** | Four-agent ADK crew, offline runner, 30 Python tests, eval datasets | OTel export; deploy; a real trace; run `adk eval` |
| 9 | The ask | n/a | — | Content |
| — | UGC posts | **Not started** | — | Two LinkedIn posts |

## Committed and pushed

`packages/governance` (receipts, Rule 14, Arniko), `packages/cloud-adapters`,
`services/dirgha-crew` (ADK crew + evals), the browser receipt verifier, the
server-enforced approval, and the cross-language parity corpora. 654 TypeScript tests
and 30 Python tests green; typecheck, build, size, licences, notices and security all
pass.

## How each remaining scene gets done, given no billing

- **Offline (no cost, no key):** Scenes 3, 4 (tap path), 5, 6, 7 (export half), 8
  (offline runner + evals). Everything here is already or nearly built.
- **Free tier / Colab:** Scene 2 and the live half of Scene 8. Colab can run the ADK
  crew and `adk eval` and produce a trace with an AI Studio free-tier key.
- **Needs the $100 credits (or open billing):** the deployed half of Scene 8 and
  Scene 7's OpenMRS import in a container.

## Decisions only a person can make

1. **Red-flag clinical review.** Scenes 4's spoken escalation depends on it. Until
   then the demo uses the tap-answer path and says so. See `FINDINGS.md`.
2. **A Gemini API key** (free tier) for Scene 2 and the live eval.
3. **Telephony** (SIP trunk) for the phone beat — decide by 4 Dec; otherwise the demo
   uses the browser microphone with a phone-shaped UI.
4. **Repo visibility at submission** — still unresolved (`submission-mechanics.md`).

## Immediate next actions, by value

1. Wire the covered refusal into the clinician UI (Scene 5 visual).
2. Add audio-span playback (Scene 3).
3. Get a free-tier Gemini key and build the Gemini Live lane (Scene 2).
4. Offline FHIR validation against the R4 JSON Schemas (Scene 7 prep).
5. OpenMRS import + HAPI validator (Scene 7) when credits land.
6. Record Scenes 1–6 and 9; write the two UGC posts.
