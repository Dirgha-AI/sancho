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

1. **GitHub Private Push (`Dirgha-AI/sancho` & `salikshah/sancho-enterprise`):**
   - Created `https://github.com/Dirgha-AI/sancho` (`PRIVATE`, `main`) and pushed `f4a594f` (`feat/import-voice-lane`), plus updated `salikshah/sancho-enterprise` (`PRIVATE`). Ready to flip `PUBLIC` on submission day (`7–13 Dec`) or import `apps/web` into Google AI Studio (`dirgha-ai-v1` Free tier).
2. **Final Demo Videos Rendered (`Sancho_Voice_Clinic_Demo_EN.mp4` + Google ADK / Receipt Extension via `heygen/heygen-voice-1-turbo:free` `bram`):**
   - `D:\Programs\Capy\workspace\video\sancho\sancho-demo-final.mp4` — **181.27 s (`3:01`)**, **9,372,498 bytes**, `1920x1080` @ 30 fps H.264 + AAC `48 kHz` stereo (`sancho-demo-final.srt` alongside). Combines the updated `Dirgha-AI/sancho` title card (`0–3.5s`), all 9 live interactive Playwright walkthrough scenes (`3.5–148.9s`), and new animated scenes for the Ed25519 Offline Receipt / HTTP 403 Refusal (`14.32s`) + 4-Agent Google ADK Pipeline & Gemini Roadmap (`18.02s`).
   - `D:\Programs\Capy\workspace\video\sancho\sancho-tamper-clip.mp4` — **20.00 s**, **286,671 bytes**, `1920x1080` @ 30 fps.
   - Captured refreshed white-background screenshots (`shot-01-home.png` .. `shot-06-receipt-tampered.png`) from the live built server (`http://127.0.0.1:8799`).
3. **Crisp White Dirgha.ai UI/UX Redesign (`apps/web`):**
   - Added self-hosted `Literata` variable display font alongside `Instrument Sans` and `IBM Plex Mono` (`apps/web/src/ui/fonts/fonts.css`, `theme.css`).
   - Redesigned `/` (`PatientDashboard.tsx`), `/receipt` (`ReceiptVerifier.tsx`), `/clinician` & `/clinician/cases/:id` (`ClinicianQueue.tsx`, `ClinicianScreens.tsx`), and `/emergency` (`EmergencyScreen.tsx`) onto pure-white editorial cards with plain-English safety pillars, unclipped full-width prescription `Instructions`, and a single-screen 4-step offline receipt verifier.
4. **Docker Build Fix (`Dockerfile`):**
   - Added missing `@sancho/governance` and `@sancho/cloud-adapters` workspace manifests, sources, build steps, and runtime artifacts so `docker compose up --build` compiles cleanly.
5. **Documentation & Storyboard Alignment:**
   - Simplified `README.md`, `SUBMISSION.md`, `research/ugc-posts.md`, and `D:\Programs\Capy\workspace\video\sancho\SCRIPT.md` to plain-English product value, Mermaid workflow diagrams, and **Scope & Roadmap** framing.

---

## Pending & blocked

1. **Google AI Studio `apps/web` Import (`$0` Free Tier):** In `aistudio.google.com/app/apps`, import **`Dirgha-AI/sancho`** with root directory **`apps/web`** on Free-tier project **`dirgha-ai-v1`** (`gen-lang-client-0983913855`) if live static preview URL is desired.
2. **Prototype upload & LinkedIn UGC (`7–13 Dec`):** Opens after tonight's shortlist evaluation; flip `Dirgha-AI/sancho` to `PUBLIC` on submission day (`12–13 Dec`), upload `sancho-demo-final.mp4`, and publish LinkedIn posts (`research/ugc-posts.md`).
3. **Email confirmed:** `salik.shah@gmail.com` confirmed for Hack2Skill and AI Studio.
4. **Roadmap gates (unchanged):**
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
