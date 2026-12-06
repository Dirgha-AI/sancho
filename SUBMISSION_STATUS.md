# Submission Status — Sancho (Build with Google Gemini · PS 03)

Updated **6 December 2026 (Post-Sprint S1–S4 Integration)**. Branch `sprint/sancho-v2` (from `feat/import-voice-lane`). Prototype window:
7–13 December 2026 (closes 13 Dec 23:59 IST).

---

## Repository state (verified 6 Dec 2026)

- Integrated engineering sprint epics `S1` (auto-issued API/store Ed25519 receipts + live `/receipt` verifier), `S2` (`SequentialAgent` ADK pipeline + Python FHIR R4 + emergency short-circuit + 125 ADK evals), `S3` (SCIM 2.0 `/v1/scim/v2/Users` + CMEK helper + Postgres RLS config/pool guards), and `S4` (deterministic eval harness + reproducible `npm run bench` → [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)), plus coordinator security/readiness doc ([`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md)). Local commits only; awaiting human review before any GitHub push.

## Demo video (rebuilt from scratch, 6 Dec 2026)

- File (kept in the team video folder; **not** uploaded):
  `sancho-demo-rebuild-2026-12-06.mp4` — **176.37 s**, **7,674,895 bytes**,
  `1920x1080` @ 30 fps H.264 + AAC 48 kHz stereo, with burned-in captions and
  a sidecar `.srt` of the same name (`heygen/heygen-voice-1-turbo:free`, voice `bram`).

## Verification log (run locally 6 Dec 2026 after S1–S4 + coordinator edits)

| Check | Command | Result |
| :--- | :--- | :--- |
| Typecheck | `npm run typecheck` | **PASS (exit 0)**, 5 workspaces |
| Lint | `npm run lint` | **PASS (exit 0)** |
| Unit & harness tests | `npm test` | **774 passed** across 105 files (181 core + 31 governance + 13 cloud-adapters + 262 api + 216 web + 71 root), exit 0 |
| Build | `npm run build` | **PASS (exit 0)** |
| Bundle size | `npm run size` | **182.67 KiB initial gzip** (< 185 KiB budget), `size ok` |
| Licences | `npm run licences` | **PASS** — 39 direct dependencies |
| Security audit | `npm run security-audit` | **PASS (exit 0)** — 682 tracked files, 602 text files |
| E2E | `npm run e2e` | **51 passed** (Playwright Chromium, 3.9m), exit 0 |
| Eval metrics | `npm run eval:metrics` | **PASS** — extraction P/R/F1 1.0 (synthetic), DPDP 10/10 redacted (0 leaks, 5/5 controls intact); `machine_draft` vs reviewed harness pack reported separately |
| Benchmarks | `npm run bench` | **PASS** — Ed25519 sign 944.9 ops/s, verify 1167.9 ops/s; red-flag eval 2590.8 ops/s; DPDP 29084 ops/s; in-process `/v1/health` 3690.3 ops/s (`docs/BENCHMARKS.md`) |
| FHIR | `node scripts/validate-fhir.mjs` | **`structural check: ok`**; HAPI validator **skipped** (`FHIR_VALIDATOR_URL` unset) |
| Offline demo | `npm run demo:offline` | **PASS** — intake → 112 trigger → brief → approval → server receipt (`GET /receipt` matches approve, verified offline, 1-byte tamper rejected), `network attempts: 0` |
| Approval refusal & receipt match | `node scripts/demo-approval-refusal.mjs` against API with `CLINICIAN_TRUSTED_KEYS` | **PASS** — unsigned approval returns `403 approval_signature_invalid`; signed approval returns `200` + matching receipt at `GET /v1/cases/:id/receipt` |
| ADK evals | `python evals/adk/run.py` (venv Python 3.12.6) | **125/125 pass** across 9 suites |
| Crew tests | `python -m pytest services/dirgha-crew/tests -q` | **58 passed** |
| Docker | `docker build` + container boot (`/v1/health`, `/receipt`) | **PASS** on Linux `dirgha-server` (`node:24-bookworm-slim` non-root runtime, `/v1/health` 200 `configured:true`, `/receipt` HTTP 200) |

## Honest scope (what is wired vs roadmap)

Wired and verified above: deterministic red-flag rules (`packages/core`), React PWA + Hono API, fixture transcriber offline path, clinician brief with source quotes, server approval-signature gate (`CLINICIAN_TRUSTED_KEYS`), automatic BLAKE3+Ed25519 receipt issuance on `POST /v1/cases/:id/approve` + persistence across all 4 stores + `GET /v1/cases/:id/receipt` + live/offline `/receipt` UI verifier, FHIR R4 bundle export (TypeScript + Python), four-agent Google ADK `SequentialAgent` pipeline behind Rule 14 gate with emergency short-circuit offline runner, SCIM 2.0 `/v1/scim/v2/Users` routes, CMEK envelope helper, and Postgres RLS store/SQL schema with fail-closed CLI guards (`docs/ENTERPRISE_READINESS.md`).

Remaining roadmap / prerequisites:

- Live voice lane remains disabled in the shipped server (`livekit: null`, `apps/api/src/server.ts`) pending clinician review (`REVIEWED_PACK = False`, `infra/voice/agent/sancho_voice/gate.py`).
- No live Gemini model is called in the offline demo; Gemini Live and Vertex/Agent Runtime deployment await hackathon/pilot cloud billing.
- Standalone CLI fails startup closed on `CASE_STORE=postgres` or `SANCHO_CMEK_ENABLED=true`; embedders supply a live `pg` pool (`AppDeps.postgresPool`) and Cloud KMS adapter (`AppDeps.kms`).
- Wispr Flow adapter (`cd8858a`) is covered by stub-transport tests only; it was not exercised against a live Wispr Flow key.
- Bundled language packs remain `machine_draft` / unreviewed (real clinical sensitivity/specificity and ASR WER are `not_collected_in_prototype`). Arabic is a `transcribe_only` tier.

## Pending (handled outside this change)

1. Hack2Skill prototype submission and any video upload — done by the team
   lead after review; nothing was submitted or uploaded by the 6 Dec audit.
2. Clinician review of the spoken red-flag phrase pack (unblocks the live
   voice lane).
3. Cloud billing / credits for live Gemini Live and Agent Runtime deployment.
