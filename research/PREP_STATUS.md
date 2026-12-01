# Prep status — demo scenes and what is left

Updated 2 December 2026. Branch `feat/import-voice-lane`. The honest state of the build
against `demo-storyboard.md`, so the recording plan rests on what exists.

## Scene status

| # | Scene | Status | What exists | What is left |
| :-- | :--- | :--- | :--- | :--- |
| 1 | The room | n/a | — | Filming only |
| 2 | Live Hindi conversation | **Not built** | LiveKit transport imported; consent-gated token route; deterministic gate in-process | A Gemini Live client and barge-in turn loop; needs a key |
| 3 | Evidence brief + her audio | **Built** | `PlaybackPanel` plays the exact seconds of the on-device recording a fact came from; facts, spans, unknown fields | Nothing further offline; needs a recorded case to show |
| 4 | Red flag offline | **Works, with a caveat** | Deterministic gate wired into intake; escalates offline via an explicit answer | Spoken phrases need clinical review of the pack |
| 5 | Refusal on camera | **Built** | API verifies an Ed25519 clinician approval; `scripts/demo-approval-refusal.mjs` shows the stripped approval refused; the UI client surfaces the code | Show it inside the clinician screen |
| 6 | Receipt verify offline | **Built** | `/receipt` verifies the seven fields with WebCrypto + BLAKE3, with a tamper toggle | None |
| 7 | FHIR → OpenMRS import | **Partial** | Export, `validateFhirR4Bundle` (offline structural R4) and `scripts/validate-fhir.mjs`, which also posts to the official validator when `FHIR_VALIDATOR_URL` is set | OpenMRS/Bahmni import; the published validator images refuse anonymous pulls, so the container path is documented but unverified |
| 8 | Trace + `adk eval` | **Partial** | Crew, offline runner, `evals/adk/run.py` prints "N cases, N pass" | OTel export; deploy; a real trace |
| 9 | The ask | n/a | — | Content |
| — | UGC posts | **Drafted** | `research/ugc-posts.md` has both posts | Post them (reach and engagement are scored, not existence) |

## CI

The suite runs on the self-hosted **Gitea + Actions runner** (`docs/ci.md`). The `gates`
job runs typecheck, lint, tests, build, size, licences, notices and security-audit; the
`crew` job runs the Python tests and the eval report. Both green on run 47.

The browser (Playwright) gate runs as its own job. The seed commit had 29 failures:
two shared axe causes (the header language control's accessible name, and a 4.41:1
danger colour) and four stale specs written against a language combobox and
Allow-* consent buttons that the app no longer has. All are fixed. Run 50 on
`feat/import-voice-lane` is green: **gates, e2e (50 passed, 1 skipped) and crew
(30 pytest, 56/56 eval cases)**.

All 51 Playwright tests pass. Run 50 on `feat/import-voice-lane` is green: **gates, e2e
and crew (30 pytest, 56/56 eval cases)**.

`[R2.3]` (offline capture uploads once on reconnect) was a real bug and is fixed: the
queue posted a case that still carried its client-side `intake_started` audit event,
and the API rejects any case-create with audit events, so every offline capture was
answered `400` and marked rejected. The upload now strips audit events (the server owns
the audit trail; the on-device copy keeps them), and `apps/web/src/queue/queue.test.ts`
covers the queue's post, retry, rejection and offline paths.

## Scoring risk that only a person can close

**Scene 4's spoken escalation** depends on a clinician reviewing the red-flag phrase
lists (`FINDINGS.md`). Until then the demo uses the tap-answer path and says so. And
**Scene 2** needs a Gemini API key (free tier is enough for a text lane; verify Live).

## Immediate next actions

1. Add the Playwright job to CI once the specs are re-verified green.
2. Record Scenes 1, 3, 4 (tap path), 5, 6 and 9; write the two UGC posts.
3. OpenMRS import and the HAPI validator (Scene 7) when credits land.
