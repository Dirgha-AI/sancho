# Submission Status — Sancho (Build with Google Gemini · PS 03)

Updated **6 December 2026**. Branch `feat/import-voice-lane`. Prototype window:
7–13 December 2026 (closes 13 Dec 23:59 IST).

---

## Repository state (verified 6 Dec 2026)

- `Dirgha-AI/sancho` is **public**; its `main` HEAD was verified as `cbc447a`
  via `git ls-remote dirgha HEAD` on 6 Dec 2026. This branch's commits are
  pushed to `dirgha` `main` and to the `salikshah/sancho-enterprise` mirror
  (`origin/feat/import-voice-lane`) only after the gates below pass.
- The previously unpushed commit `cd8858a` (Wispr Flow STT port, timed finale
  script, offline demo — 5 Dec) was evaluated and tested locally on 6 Dec:
  all gates below pass on that code, so it is included in the push.

## Demo video (rebuilt from scratch, 6 Dec 2026)

- New demo file (kept in the team video folder; **not** uploaded by this
  change):
  `sancho-demo-rebuild-2026-12-06.mp4` — **176.37 s**, **7,674,895 bytes**,
  `1920x1080` @ 30 fps H.264 + AAC 48 kHz stereo, with burned-in captions and
  a sidecar `.srt` of the same name.
- Concept-first rebuild: diagram slides explain the intake flow, the
  deterministic 112 gate, the evidence brief, the 403 approval refusal, the
  Ed25519 receipt, FHIR export and the ADK layer. The only live-UI footage is
  one short evidence clip of the real `/receipt` page (verifies, then fails
  after Tamper). Narration: `heygen/heygen-voice-1-turbo:free`, voice `bram`,
  via OpenRouter. The earlier screenshot-montage video is superseded and kept
  private/unpublished in the team folder.

## Verification log (run locally 6 Dec 2026, this machine)

| Check | Command | Result |
| :--- | :--- | :--- |
| Typecheck | `npm run typecheck` | **PASS (exit 0)**, 5 workspaces |
| Lint | `npm run lint` | **PASS (exit 0)** — 5 warnings (unused imports), 0 errors |
| Unit tests | `npm test` | **710 passed** (181 core + 31 governance + 13 cloud-adapters + 219 api + 206 web + 60 root), exit 0 |
| Build | `npm run build` | **PASS (exit 0)** |
| Bundle size | `npm run size` | **182.63 KiB initial gzip** (< 185 KiB budget), `size ok` |
| Licences | `npm run licences` | **PASS** — 39 direct dependencies |
| Security audit | `npm run security-audit` | **PASS (exit 0)** |
| E2E | `npm run e2e` | **51 passed** (Playwright Chromium), exit 0 |
| FHIR | `node scripts/validate-fhir.mjs` | **`structural check: ok`**; HAPI validator **skipped** (not run) |
| Offline demo | `npm run demo:offline` | **PASS** — intake → 112 trigger → brief → approval → receipt; `network attempts: 0` |
| Approval refusal | `node scripts/demo-approval-refusal.mjs` (server started with trusted clinician keys) | `create case: 201` → `403 approval_signature_invalid`, exit 0 |
| ADK evals | `python evals/adk/run.py` (venv Python 3.12) | **56/56 pass** (12 red-flag + 9 redaction + 20 refusal + 15 privacy/injection) |
| Crew tests | `python -m pytest services/dirgha-crew/tests -q` | **30 passed** |
| Docker | `docker compose up --build` | **NOT RUN on this host** — `docker` CLI is not installed here. `Dockerfile`/`docker-compose.yml` were inspected only; treat container boot as unverified in this pass. |

## Honest scope (what is wired vs roadmap)

Wired and exercised above: deterministic red-flag rules (`packages/core`),
React PWA + Hono API, fixture transcriber offline path, clinician brief with
source quotes, server approval-signature gate (when trusted keys are
configured), Ed25519/BLAKE3 receipts (governance library + browser verifier),
FHIR R4 bundle export with structural validation, four Google ADK agent
definitions with Rule 14 gate + model-free offline runner.

Not wired / roadmap:

- Live voice lane disabled in the shipped server (`livekit: null`,
  `apps/api/src/server.ts`) pending clinician review;
  `REVIEWED_PACK = False` (`infra/voice/agent/sancho_voice/gate.py`).
- No live Gemini model is called in the demo; Gemini Live and Vertex/Agent
  Runtime deployment are Phase 3 roadmap. Sequential live orchestration of
  the four ADK agents is not wired (`root_agent` is the brief agent).
- Unwired library modules (tested, but never constructed by the server):
  `apps/api/src/store/postgres-rls-store.ts` (`CASE_STORE=postgres` is
  rejected by config), `apps/api/src/crypto/cmek-manager.ts`
  (`SANCHO_CMEK_ENABLED` is not read by the server), and
  `apps/api/src/scim/scim-listener.ts` (no routes registered).
- Receipts are not auto-issued by the API on approval; they are created via
  the governance library (see `scripts/demo-offline.mjs`) and the web
  `/receipt` page verifies a bundled synthetic receipt.
- Wispr Flow adapter (`cd8858a`) is covered by stub-transport tests only; it
  was not exercised against a live Wispr Flow key.
- All language packs in the bundled registry are machine-draft/unreviewed.
  Arabic is a `transcribe_only` tier, not a spoken demo language.

## Pending (handled outside this change)

1. Hack2Skill prototype submission and any video upload — done by the team
   lead after review; nothing was submitted or uploaded by the 6 Dec audit.
2. Clinician review of the spoken red-flag phrase pack (unblocks the live
   voice lane).
3. Cloud billing / credits for live Gemini Live and Agent Runtime deployment.
