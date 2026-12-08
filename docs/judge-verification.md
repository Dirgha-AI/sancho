# Judge verification guide

Sancho finale — 13 December 2026. Prepared 2026-12-08.

This guide records what a judge can inspect and reproduce. It does not define the official judging criteria. The hackathon page does not publish those criteria; it says they are shared in the round details. The commands below are optional verification paths, not a claim that judges are required to audit code.

> **Repository access check:** the working remote `origin` (`salikshah/sancho-enterprise`) is private. The public mirror is `Dirgha-AI/sancho`; it was behind the feature branch at the time of this check. Judge-facing clone commands and CI must use the public mirror after the verified feature commit is synced there (`TODO-public-repository-access`).

## What judges can verify in 60 seconds

| Check | What to do | What it proves | What it does not prove |
|---|---|---|---|
| Live app flow | On the demo machine, open the running Sancho app. The Docker configuration serves it at `http://localhost:4000`. Tap **Start health intake**, use the synthetic tap/button pathway, and open the intake summary and saved case view. | The intake UI and its synthetic end-to-end workflow can be exercised. | Live-provider accuracy, real-patient safety, production deployment, or clinical efficacy. If voice is shown, state whether it is live or a fixture. |
| Offline receipt verify and tamper fail | Disconnect the network. Open the receipt verifier at `/receipt`, verify the bundled demo receipt, use the tamper control, and confirm verification fails; restore the receipt afterward. | Receipt verification runs locally and a changed field is rejected. | That a real clinician approved a real case, that the embedded key belongs to a particular real-world identity, or that the server issued the receipt correctly. |
| Installable APK or QR | Scan `TODO-qr-code` after it is published, or install the local `app-debug.apk` using the steps below. | The debug APK builds and can be installed on an Android device. | App-store approval, a signed production release, production readiness, or a physical-device matrix. |
| GitHub commit | Open the public mirror branch: <https://github.com/Dirgha-AI/sancho/tree/feat/import-voice-lane>. | A specific source revision is publicly inspectable after the mirror sync. | That the demo machine is running that exact revision or that every later commit passed CI. |
| Evidence sheet | Open `docs/finale-evidence.md` in the repository, or `TODO-evidence-sheet-url` once hosted. | Claims have source pointers that can be checked. | The result by itself. The commands, CI runs, reports, and hashes behind each row still need to be inspected. |

## Three trust layers

### 1. See it live (UI)

Use the app on the demo machine, or start the single-container demo:

```bash
docker compose up --build
```

Open <http://localhost:4000>. The compose configuration uses synthetic demo data, an in-memory case store, and no required API keys. Use the tap/button pathway when demonstrating the offline path. If live voice is demonstrated, name the provider mode and do not infer accuracy from a successful request.

This layer proves that the workflow is demonstrable. It does not prove model quality, clinical safety, or production operation.

### 2. Reproduce it (public code + commands/CI — access pending)

Prerequisites: Git, Node.js 22 or newer, npm 10 or newer, and Docker for the container check. `npm ci` needs network access; the offline demo itself refuses network calls.

The default `main` branch did not contain the finale scripts at verification time. Check out the verified feature-branch commit that contains them:

```bash
git clone https://github.com/Dirgha-AI/sancho.git
cd sancho
git checkout feat/import-voice-lane
npm ci
npm run demo:offline
node scripts/finale-check.mjs
node scripts/verify-certificate.mjs --self-test
```

Expected evidence:

- `npm run demo:offline`: the flow completes, the receipt verifies, the tampered receipt fails, and the run reports `network attempts: 0`.
- `node scripts/finale-check.mjs`: the recorded result is `7/7 checks passed` and `Finale gate: READY (human items remain - see docs/finale-runbook.md)`.
- `node scripts/verify-certificate.mjs --self-test`: six `PASS` lines followed by `SELF-TEST PASS`.

The finale gate covers the offline fixture demo, WisprFlow/config tests with a stub fetch, the web build, notice strings, and asset presence. It does not cover a live microphone, venue networking, a production WisprFlow key, the Android device matrix, or the backup video.

Docker smoke commands, matching the CI workflow:

```bash
docker compose build
docker compose up -d
curl -fsS http://localhost:4000/v1/health
curl -fsS http://localhost:4000/v1/openapi.json
curl -fsS http://localhost:4000/
docker compose down -v
```

On Windows PowerShell, use `curl.exe` for the three HTTP checks.

Verified CI pointers:

- Android emulator run [47918556512](https://github.com/salikshah/sancho-enterprise/actions/runs/47918556512): `success`; commit `2160fc641eeeaeae1ced02f1edf1fc3d8a4cde63`.
- Docker smoke run [47930579095](https://github.com/salikshah/sancho-enterprise/actions/runs/47930579095): `success`; commit `3a54cbe584cb89825d953b6ed122082c6fcf13cc`.

These runs prove the named jobs passed on those commits. They do not prove that every later commit or every physical device passed.

### 3. Install it (APK SHA-256 + airplane-mode smoke)

Use the debug APK for evaluation. Verify its hash, install it, and run the offline procedure below. Until that procedure is run on a physical device, the result is `TODO-physical-device-airplane-mode`, not a pass.

## Android install and offline smoke

### Obtain the APK

- Local evaluation copy: `D:\Programs\Cache\temp\opencode\sancho-apks\app-debug.apk`.
- Public download: `TODO-public-apk-url`.
- QR code: `TODO-qr-code`. Generate it only after the public APK URL is final, and encode that URL rather than a local file path.

The debug APK is debug-signed and is for evaluation, not production. `app-release-unsigned.apk` is unsigned and is not the install artifact. A signed release requires a release keystore held outside the repository.

### Verify SHA-256

Expected debug APK hash:

```text
9a425f0b001cd069652f355543ba4490a3f3772bc764a967efcb9f06a1383c84
```

Windows PowerShell:

```powershell
Get-FileHash -Algorithm SHA256 .\app-debug.apk
```

Compare the `Hash` value with the expected hash above.

Linux/macOS, from the CI artifact root where the paths in `sha256sums.txt` exist:

```bash
sha256sum -c sha256sums.txt
```

The local evaluation folder is flat, while its `sha256sums.txt` records the original `app/build/outputs/...` paths. In a flat folder, run `sha256sum app-debug.apk` and compare the hash directly, or preserve the directory structure from the artifact before using `sha256sum -c`.

### Install on Android

1. Transfer `app-debug.apk` to the device, or download it from `TODO-public-apk-url`.
2. When prompted, enable **Install unknown apps** for the browser or file manager used to open the APK.
3. Tap the APK and follow the Android install prompts.
4. Alternatively, with USB debugging enabled:

```bash
adb devices
adb install -r app-debug.apk
```

### Airplane-mode smoke procedure

1. Enable airplane mode. If Wi-Fi remains on, turn it off so the device has no network path.
2. Launch Sancho.
3. Tap intake and use the tap/button pathway with synthetic data.
4. Complete the intake and open its summary.
5. Open the receipt verifier (`/receipt` in the web build), verify the bundled demo receipt, use the tamper control, and confirm verification fails. Restore the receipt afterward.
6. Record the device, Android version, APK hash, and result. Do not mark this check passed until it has been run.

This procedure checks the packaged offline intake and receipt-verification path. It does not test offline speech-to-text; no on-device ASR weights are bundled.

## Evidence table

| Evidence | Result | Source pointer | Scope and limit |
|---|---|---|---|
| Offline demo | PASS; receipt verifies; tampered receipt fails; `network attempts: 0` | `node scripts/demo-offline.mjs`, rerun 2026-12-08; `scripts/demo-offline.mjs` | Synthetic fixtures, in-process server, no provider key. |
| Finale gate | Recorded `7/7 checks passed`; `Finale gate: READY (human items remain - see docs/finale-runbook.md)` | `node scripts/finale-check.mjs`; `docs/finale-evidence.md` | Local readiness gate. Not rerun in this documentation-only pass. Human items remain. |
| Certificate verifier self-test | 6/6 PASS; `SELF-TEST PASS` | `node scripts/verify-certificate.mjs --self-test`, rerun 2026-12-08 | Synthetic certificate cases: valid, tampered counts, config mismatch, expiry, unsigned default, unsigned allowance. |
| Android emulator | Run `47918556512`, `success` | <https://github.com/salikshah/sancho-enterprise/actions/runs/47918556512> | API 36 emulator connected tests on commit `2160fc641eeeaeae1ced02f1edf1fc3d8a4cde63`; not a physical-device matrix. |
| Docker smoke | Run `47930579095`, `success` | <https://github.com/salikshah/sancho-enterprise/actions/runs/47930579095> | Build, boot, health, OpenAPI, and web-shell checks on commit `3a54cbe584cb89825d953b6ed122082c6fcf13cc`. |
| Debug APK | 6,009,884 bytes; SHA-256 `9a425f0b001cd069652f355543ba4490a3f3772bc764a967efcb9f06a1383c84` | `D:\Programs\Cache\temp\opencode\sancho-apks\app-debug.apk`; `sha256sums.txt`; `Get-FileHash` rerun 2026-12-08 | Debug-signed evaluation artifact. Local hash matches the checksum file. |
| Unsigned release APK | 4,945,259 bytes; SHA-256 `3d949c1f0cd3e891e6d077562028fce29d5127d817913c06287165d88a741850` | `D:\Programs\Cache\temp\opencode\sancho-apks\app-release-unsigned.apk`; `sha256sums.txt`; `Get-FileHash` rerun 2026-12-08 | Unsigned; not an installable signed release. Local hash matches the checksum file. |
| MedGemma paired evaluation | Exact match on 4 of 4 synthetic images sent | `D:\Programs\Cache\temp\opencode\workers2\medgemma-paired\report.md` | n=4 synthetic strips from one generator; 500 mg/850 mg Paracetamol and Ibuprofen pairs. No accuracy rate beyond these images and no clinical claim. |
| TwinSight demo gate | `status: pass`; 37 checks; 0 failing; dataset `twinsight-v0.3`, `n_pairs: 240` | `D:\Programs\Capy\workspace\worktrees\twinsight-cloud\repo\reports\demo\gate.json` | Synthetic benchmark gate; not clinical validation. |
| TwinSight live-benchmark gate | `status: pass`; 28 checks; 0 failing; dataset `twinsight-v0.3`, `n_pairs: 240` | `D:\Programs\Capy\workspace\worktrees\twinsight-cloud\repo\reports\live-benchmark\gate.json` | Benchmark subset; not clinical validation. |
| Source revision | Public mirror branch `feat/import-voice-lane` | <https://github.com/Dirgha-AI/sancho/tree/feat/import-voice-lane> | Contains the finale and certificate-verifier scripts after mirror sync. Verify the exact commit hash shown by GitHub before the demo. |
| Physical-device airplane-mode smoke | `TODO-physical-device-airplane-mode` | Procedure above | Not yet verified on a physical handset. |

## What we will never claim

- Google Play approval, F-Droid acceptance, app-store listing, or a signed production release.
- Real-patient accuracy, clinical efficacy, diagnostic performance, clinical sensitivity/specificity, regulatory clearance, or medical-device certification.
- That the official judges must audit code, or that this guide describes an official scoring process.
- Production WisprFlow operation until a live test with the production key and intended network is recorded. Stub-fetch tests prove request shape, not live-provider behavior.
- Offline speech-to-text or bundled on-device ASR. The offline demo uses fixtures; no model weights are bundled.
- A passed physical-device or airplane-mode test until the procedure above is run and recorded.
- A live hospital deployment, customer, pilot outcome, or production-ready enterprise deployment.
- That MedGemma's 4/4 synthetic result is a general OCR accuracy rate.
- That TwinSight's 37-check or 28-check gates establish clinical validity.
- That the repository is public while anonymous access still fails.
- That a TODO QR code, video URL, APK URL, or hosted evidence-sheet URL exists before it is populated and checked.

## TODO placeholders

| Placeholder | Meaning | Required action |
|---|---|---|
| `TODO-public-apk-url` | Public download URL for `app-debug.apk` | Upload the APK, download it anonymously, verify the SHA-256 above, then insert the URL. |
| `TODO-qr-code` | QR code for the APK download | Generate only after `TODO-public-apk-url` is final; encode that URL and test the scan. |
| `TODO-demo-video-url` | Public demo video URL | Upload the video, check anonymous playback, then insert the URL. |
| `TODO-evidence-sheet-url` | Hosted evidence-sheet URL | Host `docs/finale-evidence.md` or a checked export, then insert the URL. |
| `TODO-public-repository-access` | Anonymous access to the source repository | Sync the verified feature commit to the public `Dirgha-AI/sancho` mirror, then verify an anonymous clone. |
| `TODO-physical-device-airplane-mode` | Physical-device offline smoke result | Run the procedure above and record the device, Android version, hash, and result. |
| `TODO-live-wisprflow-test` | Production WisprFlow verification | Run a live test with the production key and intended network before making a production-provider claim. |
