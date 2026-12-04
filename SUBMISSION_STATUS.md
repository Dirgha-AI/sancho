# Submission Status — Sancho (Build with Google Gemini · PS 03)

Updated **4 December 2026**. Branch `feat/import-voice-lane` (base `1f37e77` + UI/Docker/doc updates).

---

## Live platform state (verified 4 Dec 2026 via Chrome)

- **Hack2Skill (`buildwithgemini`):** Team **Dirgha AI** (`salik.shah@gmail.com`).
  - **Idea Submission Phase (`6 Nov – 3 Dec`):** **`Submitted`**.
  - **Idea Submission Evaluations (`10 Nov – 4 Dec 23:59 IST`):** Ongoing (closes tonight; shortlisted teams receive **$100 in Google Cloud credits**).
  - **Prototype Submission Evaluations:** Opens **7 Dec 10:00 AM – 13 Dec 11:59 PM IST**.
- **Google Cloud Billing (`console.cloud.google.com/billing`, `salik.shah@gmail.com`):** **0 active billing accounts** (`My Billing Account` and `My Billing Account 1` are inactive/closed; zero spend incurred).

---

## Completed work

1. **Crisp White Dirgha.ai UI/UX Redesign (`apps/web`):**
   - Added self-hosted `Literata` variable display font alongside `Instrument Sans` and `IBM Plex Mono` (`apps/web/src/ui/fonts/fonts.css`, `theme.css`).
   - Redesigned `/` (`PatientDashboard.tsx`), `/receipt` (`ReceiptVerifier.tsx`), `/clinician` & `/clinician/cases/:id` (`ClinicianQueue.tsx`, `ClinicianScreens.tsx`), and `/emergency` (`EmergencyScreen.tsx`) onto pure-white editorial cards with plain-English safety pillars, unclipped full-width prescription `Instructions`, and a single-screen 4-step offline receipt verifier.
2. **Docker Build Fix (`Dockerfile`):**
   - Added missing `@sancho/governance` and `@sancho/cloud-adapters` workspace manifests, sources, build steps, and runtime artifacts so `docker compose up --build` compiles cleanly.
3. **Documentation & Storyboard Alignment:**
   - Simplified `README.md`, `SUBMISSION.md`, and `D:\Programs\Capy\workspace\video\sancho\SCRIPT.md` to plain-English product value, Mermaid workflow diagrams, and **Scope & Roadmap** framing (moving internal test counts here instead of hero marketing copy).
4. **Demo Media Captures (`D:\Programs\Capy\workspace\video\sancho\`):**
   - Captured refreshed white-background screenshots (`shot-01-home.png` .. `shot-06-receipt-tampered.png`) from the live built server (`http://127.0.0.1:8799`).
   - Rendered `sancho-tamper-clip.mp4` (`20.0s`, `1920x1080` @ 30fps, `286,671` bytes).
   - Updated `synth.mjs` and `synth_and_render.py` strictly for `heygen/heygen-voice-1-turbo` (`bram`) PCM narration + white editorial frames.

---

## Pending & blocked

1. **HeyGen `bram` VO rendering (`D:\Programs\Capy\workspace\video\sancho\synth.mjs`):** Blocked on missing `OPENROUTER_API_KEY` (previous key removed in `B7` rotation; keyless `POST /api/v1/audio/speech` returns HTTP `401`). Once a key is supplied, `node synth.mjs && py -3 synth_and_render.py` produces `sancho-demo-final.mp4`.
2. **Prototype upload & LinkedIn UGC (`7–13 Dec`):** Opens after tonight's shortlist evaluation; requires final `sancho-demo-final.mp4`, public GitHub repo approval (`salikshah/sancho-enterprise`), and LinkedIn posts (`research/ugc-posts.md`).
3. **Email confirmed:** Using `salik.shah@gmail.com` on Hack2Skill and Google AI Studio (`dirgha-ai-v1` Free tier verified available with $0 spend).
4. **AI Studio Import (`apps/web`):** AI Studio (`aistudio.google.com/app/apps`) can import **`apps/web` only** from `salikshah/sancho-enterprise` on the Free tier (`dirgha-ai-v1`) once the local changes in `sancho-enterprise-voice` are committed and pushed to GitHub.
5. **Roadmap gates (unchanged):**
   - Clinician sign-off on spoken red-flag phrases (`REVIEWED_PACK = False` in `infra/voice/agent/sancho_voice/gate.py`).
   - Live Gemini Live / Vertex Agent Engine deploy awaits `$100` hackathon credits or active billing + `GOOGLE_API_KEY`.

---

## Verification log (4 Dec 2026)

| Check | Scope | Result |
| :--- | :--- | :--- |
| `npm run typecheck` | 5 workspaces (`core`, `governance`, `cloud-adapters`, `api`, `web`) | **PASS (exit 0)** |
| `npm run lint` | `oxlint .` | **PASS (0 errors)** |
| `npm run test` | `181` core + `31` governance + `13` cloud-adapters + `202` api + `206` web + `60` root | **693 passed across 100 files (exit 0)** |
| `npm run build && npm run size` | Production Vite PWA + API build | **182.58 KiB initial gzip (< 200 KiB, `size ok`)** |
| `npm run licences && npm run security-audit` | 39 direct licences; 655 tracked files | **PASS (exit 0)** |
| `npm run e2e` | Playwright Chromium (`axe`, 360x640 stretched EN/HI/TA/AR, 56px targets, focus, motion, offline `[R2.3]`) | **51 passed (exit 0)** |
| `node scripts/validate-fhir.mjs` | FHIR R4 structural Bundle check | **`structural check: ok` (exit 0)** |
| `node scripts/demo-approval-refusal.mjs` | Server unsigned approval refusal (`CLINICIAN_TRUSTED_KEYS` active) | **`201` case -> `403 approval_signature_invalid` (exit 0)** |
| `python evals/adk/run.py` | 12 red-flag parity + 9 redaction parity + 20 refusal + 15 privacy/injection | **56/56 pass (exit 0)** |
| `pytest services/dirgha-crew/tests -q` | Python ADK crew parity (Gitea Run 68) | **30 passed** |
