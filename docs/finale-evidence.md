# Sancho × Dirgha — Finale Evidence Leave-Behind

**Voice-first, offline-capable multilingual healthcare intake: the patient speaks, deterministic red-flag triage runs before any AI, and a clinician signs off on a verifiable receipt.**

**What this is:** an intake tool for frontline / outpatient settings — structured capture in the patient's language, quote-anchored briefs, fail-closed safety routing, clinician approval.
**What this is not:** a diagnostic or prescribing device — intake pathways carry “not a diagnosis or prescription” (checked below), and all demo data is synthetic. No clinical accuracy, sensitivity, or ASR error-rate claim is made on this page.

## Evidence — verified this session (2026-12-08)

| Claim | Value | Source (command / run / file) | Scope |
|---|---|---|---|
| Offline demo, zero network, receipt verifies | `[PASS] offline demo (0 network, receipt verifies)`; `[offline] network attempts: 0` | `node scripts/finale-check.mjs` (run this session) | Synthetic demo, local run |
| WisprFlow + config tests | 34 passed (34) | Same run; `vitest run test/wisprflow.test.ts test/config.test.ts` in `apps/api` (`scripts/finale-check.mjs:45`) | Test subset (2 files, stub fetch) |
| Web build | `[PASS] web build` | Same run (`npm run build --workspace apps/web`) | Local build |
| Finale gate total | `7/7 checks passed`; `Finale gate: READY (human items remain - see docs/finale-runbook.md)` | Same run | Local gate; human items explicitly remain |
| Android emulator — success | Run **47906142457**, `success`; job 2026-12-07T19:59:51Z–20:06:09Z (**6m18s**), “emulator API 36 connected tests” | `gh run view 47906142457 --json ...` | CI (GitHub), emulator |
| Android emulator — earlier failures, since fixed | Runs **47904233953** and **47903249847**, conclusion `failure` | `gh run view 47904233953`; `gh run view 47903249847` | CI (GitHub), emulator |
| Emulator boot time (from the failed run's log — not the success run) | `Boot completed in 52804 ms` | `gh run view 47903249847 --log` | CI, failed run 47903249847 |
| Release APK SHA-256 (unsigned build) | `3d949c1f0cd3e891e6d077562028fce29d5127d817913c06287165d88a741850` (`app-release-unsigned.apk`) | `D:\Programs\Cache\temp\opencode\sancho-apks\sha256sums.txt`, re-verified this session with `Get-FileHash` on the local APK — hashes match | CI artifact, unsigned; local copy verified |
| Debug APK SHA-256 | `9a425f0b001cd069652f355543ba4490a3f3772bc764a967efcb9f06a1383c84` (`app-debug.apk`) | Same `sha256sums.txt` + `Get-FileHash` re-run | CI artifact; local copy verified |
| TwinSight MedGemma paired eval (related vision eval, not intake accuracy) | **4/4 exact, n=4** synthetic strips (Paracetamol/Ibuprofen, 500mg vs 850mg twins) | `D:\Programs\Cache\temp\opencode\workers2\medgemma-paired\report.md` (“Exact match: 4 of 4 images sent”; “n=4 synthetic strips from one generator”) | **Synthetic only, n=4** — no accuracy rate claimed beyond these images |
| TwinSight demo gate | `status: pass`, 37 checks, 0 failing; dataset `twinsight-v0.3`, `n_pairs: 240` | `D:\Programs\Capy\workspace\worktrees\twinsight-cloud\repo\reports\demo\gate.json` | Synthetic benchmark gate |
| TwinSight live-benchmark gate | `status: pass`, 28 checks, 0 failing; `n_pairs: 240`, integrity `n: 240` | `...\twinsight-cloud\repo\reports\live-benchmark\gate.json` | Benchmark subset |
| Bundle budget (configured invariant, **not** a measurement taken here) | Initial PWA route gzip **< 200 KiB** via `npm run size` | `AGENTS.md:54` (“Initial PWA route gzip size must stay below `200 KiB` (`npm run size`)”) | Configured budget / gate |

## Human context

- **842M Indic-language internet users; 140M voice-command users** in India — IAMAI–Kantar ICUBE / “Internet in India 2024”. URL: https://www.iamai.in/sites/default/files/research/Kantar_%20IAMAI%20report_2024_.pdf
- **Frontline workers adopt tools that are intuitive, in local languages, and offline-capable** — Antara Foundation CHW study: “CHWs are more likely to adopt technology when tools are intuitive, available in local languages and capable of functioning offline.” URL: https://antarafoundation.org/wp-content/uploads/2025/10/Digital-Tools-and-Human-Touch-Ecosystem-Insights-on-Community-Health-Worker-Enablement-in-India.pdf
- **The track's case:** an elderly woman describing symptoms at a rural health centre — on paper, intake is written field by field; here, she speaks. Framing as storyboarded in `docs/finale-storyboard.md:33`.

## Try it / follow up

- Public repo mirror: https://github.com/Dirgha-AI/sancho (working `origin` is private; sync the verified feature commit before sharing)
- QR code: `[TODO-qr-code]`
- Demo video: `[TODO-demo-video-url]`

## Honest limits

> - **`machine_draft` phrase packs fail closed** — unconfirmed packs return `unclear`, never `safe` (`README.md:29`; `docs/finale-runbook.md:27`).
> - **No bundled model weights.** Live provider calls need an operator-supplied key (e.g. WisprFlow production / Gemini credentials); the finale gate tests the voice adapter against a stub fetch (`scripts/finale-check.mjs:12-14`).
> - **Unsigned CI builds** — the release APK above is `app-release-unsigned.apk`.
> - **Physical-device matrix pending final verification** — emulator CI is verified above; a live microphone, venue network, production voice key, and backup video are explicitly *not* covered by `finale-check.mjs` (`docs/finale-runbook.md`).
> - **Synthetic demo data only** — no real patient data; no diagnostic claim.

## TODO-verify (not claimed above)

| Candidate | Status |
|---|---|
| Gitea run record behind the APK artifacts (local hashes verified; the Gitea run itself was not queried this session) | TODO-verify |
| Measured initial-route gzip size (`npm run size` not run this session — budget row above is configured-only) | TODO-verify |
| Physical-device (real handset) test results | TODO-verify — pending final verification |
| Live-provider end-to-end result (production voice/LLM key) | TODO-verify |
| QR code and demo-video URL | TODO-qr-code / TODO-demo-video-url |
