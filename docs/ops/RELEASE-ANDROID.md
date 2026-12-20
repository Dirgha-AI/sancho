# Android and PWA release

Status: **repo-side release logic is implemented and tested; the signed
build, Play submission and physical-device passes are blocked on external
assets.** This page records both honestly. Nothing here claims a device
test that did not run.

The Android app is the Capacitor shell in `apps/web/android` around the
PWA in `apps/web`. Both are released from the same web build.

## What runs in this repository

| Check | Command | Evidence |
|---|---|---|
| Release inputs + command plan (dry run, no Gradle) | `npm run release:android` | `scripts/test/android-release.test.mjs` |
| Mobile/web SBOM, deterministic, 0 copyleft runtime | `npm run sbom:mobile` | `scripts/test/mobile-sbom.test.mjs` |
| PWA installability, precache cache-bust, offline shell, update prompt | `npm run pwa:release` (after a web build) | `scripts/test/pwa-release.test.mjs` |
| Manifest/service-worker basic audit | `npm run pwa:audit` | `scripts/test/pwa-audit.test.mjs` |
| Initial-route bundle size (200 KiB gzip) | `npm run size` | `scripts/test/size.test.mjs` |
| Low-end profile, motion preference, startup budget | `npx vitest run src/platform/device-profile.test.ts` in `apps/web` | same file |
| Airplane mode: shell from cache, queued action, reconnect replay | `npx vitest run src/queue/airplane.test.ts` in `apps/web` | same file |
| TalkBack/VoiceOver markup contract | `npx vitest run src/a11y/contract.test.tsx` in `apps/web` | same file |

## Signing the release

The Gradle release config reads `apps/web/android/keystore.properties`
(git-ignored, see `.gitignore`) and nothing else. The file is generated
from the environment for a local signed build; the values never live in
the repository.

```sh
export ANDROID_KEYSTORE_PATH=/secure/outside/the/repo/sancho-release.keystore
export ANDROID_KEYSTORE_PASSWORD=...   # from the owner's secret store
export ANDROID_KEY_ALIAS=sancho-release
export ANDROID_KEY_PASSWORD=...        # from the owner's secret store

npm run release:android               # validate inputs + print the plan
npm run release:android -- --write-keystore-properties
# ... run the signed build, then:
rm apps/web/android/keystore.properties
```

The dry run fails (exit 1) when any signing input is missing, when
`ANDROID_KEYSTORE_PATH` does not point at a file, when
`keystore.properties` is not git-ignored, when the Gradle file lost its
release signing config, when `versionName` drifted from the root
`package.json` version, or when the web build is absent. It prints the
keystore property **names with `<redacted>`/`<missing>`**, never a value;
the tests assert that no secret string reaches the output.

`versionCode`/`versionName` live in `apps/web/android/app/build.gradle`
and must be bumped for every Play upload. The dry run enforces the
`versionName` match; `versionCode` monotonicity is a Play-side rule (see
the checklist).

## Building the signed artifacts

Requires a machine with JDK 21 and Android SDK 36 (`ANDROID_HOME`), which
this 2-core/8 GB workspace does not have:

```sh
npm run android:sync -w @sancho/web     # vite build + cap sync android
cd apps/web/android
./gradlew :app:bundleRelease           # app/build/outputs/bundle/release/app-release.aab
./gradlew :app:assembleRelease         # app/build/outputs/apk/release/app-release.apk
./gradlew :app:lintRelease :app:testReleaseUnitTest
apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
```

`npm run release:android` prints exactly this plan, marking each step as
`local`, `toolchain` or `external`.

## SBOM

```sh
npm run sbom:mobile -- --out dist-release/sbom-mobile.cyclonedx.json
# with a full Gradle graph produced on a toolchain machine:
npm run sbom:mobile -- --gradle-sbom android-gradle-sbom.json --out dist-release/sbom-mobile.cyclonedx.json
```

- CycloneDX 1.5. Components are sorted and deduplicated, the serial
  number is derived from the content, and no timestamp is emitted unless
  `--timestamp` or `SOURCE_DATE_EPOCH` is set, so two runs are
  byte-identical.
- Covers the web runtime npm tree (resolved from the installed tree, with
  `docs/licences.md` as the fallback register), the declared Android
  libraries and Capacitor. The full transitive Gradle graph needs the
  Android toolchain; `--gradle-sbom` merges a CycloneDX file produced
  there instead of guessing versions.
- The runtime policy denies GPL/AGPL/LGPL/SSPL/BUSL/Elastic/non-commercial
  licences and exits 1 before writing. MPL/EPL/Artistic are reported for
  review. The repository's current set is **0 copyleft**.

## PWA release

`npm run build -w @sancho/web && npm run pwa:release` checks:

- installability: name/short_name, `start_url` inside scope, standalone
  display, theme/background colours, 192 + 512 + maskable-512 icons that
  exist on disk, no related-native-app preference, manifest link,
  viewport and theme-color meta;
- version: `index.html` carries a stamped `meta[name=build]` (the Vite
  build id, root package version plus optional `SANCHO_BUILD_ID`) and the
  diagnostics screen reads that same meta;
- cache-busting: every service-worker precache entry exists in `dist`,
  revisioned entries match the md5 of their file, unrevisioned entries have
  a content hash in their name, and the worker never precaches itself;
- offline shell: `index.html` is precached, navigations fall back to it,
  and `/v1/` is denied the HTML shell;
- update prompt: `registerSW` + `onNeedRefresh`, the
  `pwa-update-available` event, the prompt rendered in `App`, and the gate
  that defers the update while a recording is active.

## Low-end hardening

`apps/web/src/platform/device-profile.ts` classifies the device from
`navigator.deviceMemory`, `hardwareConcurrency`, `saveData`,
`effectiveType` and `prefers-reduced-motion`. Unknown signals are
**balanced**, never high. The plan is published on `<html>` as
`data-device-profile` and `data-reduced-motion`; CSS drops decorative
animation/transition for low-end or reduced-motion users. Nothing in the
plan disables the red-flag engine, offline queue, consent, encryption or
an accessibility feature.

Startup budgets are evaluated from injected metrics (load, LCP, JS heap,
gzip transfer) with `evaluateStartupBudget`, so a Playwright/CDP run, a
WebView timing or a fixture can feed it. The transfer budget matches the
200 KiB initial-route gate.

## Airplane mode

The simulated end-to-end test (`apps/web/src/queue/airplane.test.ts`)
drives the real durable upload queue with a fake fetch and storage:
the app shell resolves from the precache while offline, an action is
queued without a request, reconnect replays each action exactly once
(idempotency key = case id), a dropped connection backs off, a reload
replays from the same storage, and a 5xx keeps the action.

The instrumented WebView smoke test (`OfflineWebViewSmokeTest`) and the
manual emulator workflow (`.github/workflows/android-emulator.yml`) cover
the real service worker and WebView; running them needs the Android
toolchain. A physical-phone airplane-mode pass is still open.

## TalkBack / VoiceOver

The markup contract tests assert accessible names on controls, alt text,
named inline SVGs, live-region roles and text, dialog names, heading
order, no positive `tabindex`, no focusable content inside `aria-hidden`,
and no duplicate ids or dangling `aria-labelledby` on the home dashboard,
mobile navigation, status banners, intake choices and page headers.

A real screen-reader pass (announcement order, verbosity, gestures,
focus restoration after navigation) needs a device and is **not done**.
Suggested script: home → intake → emergency banner → saved cases →
settings, with TalkBack on Android and VoiceOver on iOS Safari.

## Play checklist

Closed in the repository:

- [x] Gradle release signing config reads a git-ignored
      `keystore.properties`; secrets come from the environment.
- [x] Release dry run validates signing inputs, Gradle config, version
      match, web build presence, and never logs a secret.
- [x] AAB/APK build command plan is generated and marked toolchain-only.
- [x] CycloneDX SBOM generation with a 0-copyleft runtime gate.
- [x] PWA installability, precache/cache-bust, offline shell and update
      prompt checks.
- [x] Low-end device profile, reduced-motion handling and startup budget
      evaluator.
- [x] Simulated airplane-mode queue/replay e2e and a11y markup contracts.
- [x] `targetSdkVersion`/`compileSdkVersion` are 36 and `minSdkVersion` 24.

Blocked (needs an external asset, account or device):

- [!] Release keystore created and backed up by the owner (and Play App
      Signing enrolment decided).
- [!] Signed AAB/APK actually built (`./gradlew bundleRelease`) and
      `apksigner`-verified; no Android SDK/JDK in this workspace.
- [!] Upload to a Play track (closed testing first), with a fresh
      `versionCode`.
- [!] Play Console listing: title, short/full description, screenshots,
      feature graphic, content rating, data safety form, privacy policy
      URL, target audience, and the health-apps declaration.
- [!] Play policy review for a medical app (health content, permissions
      declaration for microphone/notifications).
- [!] Full transitive Gradle SBOM (`--gradle-sbom`) from a toolchain
      machine.
- [!] Physical-device smoke: install from the AAB/APK, airplane mode,
      TalkBack/VoiceOver, low-end phone performance baseline.
- [!] Instrumented `OfflineWebViewSmokeTest` on an emulator or device.
- [!] Cosign signing of release artifacts (owner-gated, see
      `docs/ops/release-signing.md`).

## Rollback

Play keeps the previous release available for staged rollback; the PWA
serves the previous precache until the new service worker activates, and
`cleanupOutdatedCaches` removes old caches after activation. Keep the
previous AAB and its `versionCode` map with the release record.
