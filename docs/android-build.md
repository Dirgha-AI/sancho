# Android build

How to build the Sancho Android app (Capacitor shell in `apps/web/android`,
`org.dirgha.sancho`) from a clean checkout. The same sequence runs in CI
(`.gitea/workflows/ci.yml`, `android` job).

## Toolchain (pinned)

- Node 24 (CI) — repo engines require Node >= 22, npm >= 10.
- JDK 21 (Gradle compile options target Java 21).
- Android SDK platform 36 (`compileSdk`/`targetSdk` 36 in
  `apps/web/android/variables.gradle`).

## Build from a clean clone

```bash
npm ci
npm run build -w packages/core -w packages/governance -w packages/cloud-adapters
npm --prefix apps/web run android:sync   # vite build + cap sync android
cd apps/web/android
./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease --no-daemon
```

Convenience scripts in `apps/web/package.json`: `android:build` (debug),
`android:release` (release APK), `android:bundle` (release AAB) — each syncs
the web build first. (`./gradlew` is the Unix wrapper; on Windows use
`gradlew.bat`.)

Generated directories (`capacitor-cordova-android-plugins/`,
`app/src/main/assets/public/`) are produced by `cap sync` and are
git-ignored; a clean checkout will not build Android until sync has run.

## API server reachability

The web app builds request paths origin-free via core `apiPath`, then
`apps/web/src/net/api-url.ts` prepends an explicit base URL when one is
configured. **Unset means relative paths**: correct for the hosted PWA (its
own origin/proxy) and honest offline behaviour for a packaged app with no
server, where calls fail into the UI's unavailable states.

For a packaged build against a self-hosted server, set the base URL at
web-build time (an `https://` origin, optionally with a path prefix; no
credentials, query, or fragment — invalid values fail the build's runtime
check with `invalid_api_base_url`):

```bash
VITE_API_BASE_URL=https://your-server.example npm --prefix apps/web run android:sync
```

Never bake provider API keys into the web bundle. Cloud provider keys live
server-side; the app talks only to the Sancho API.

## Release signing

Unsigned by default. To sign release builds, create `android/key.properties`
(git-ignored, as are `*.jks`/`*.keystore`) pointing at a keystore stored
**outside** the repository:

```properties
storeFile=/path/outside/repo/sancho-release.jks
storePassword=<redacted>
keyAlias=<your-alias>
keyPassword=<redacted>
```

`apps/web/android/app/build.gradle` wires `signingConfigs.release` from that
file only when it exists. Losing the keystore loses the update identity for
every install made with it — keep two offline custodian copies. For
F-Droid, F-Droid is the signer of record; no `key.properties` is present in
its build.

## Simulation testing (no device)

Two tiers run without a physical phone:

1. **Robolectric (per-push gate):** `ReminderAlarmsRobolectricTest` runs
   under `testDebugUnitTest` in the `android` CI job, shadowing
   SharedPreferences/AlarmManager/PendingIntent on the JVM (SDK 35, plus an
   SDK 28 case for pre-S exact-alarm behaviour). Covers reminder
   save/load/remove, schedule-vs-permission agreement, boot-receiver
   filtering/rescheduling, reminder-receiver entry removal, and recording
   session-id validation.
2. **Emulator (manual):** `.gitea/workflows/android-emulator.yml`
   (`workflow_dispatch` only) boots an API 36 emulator and runs
   `connectedDebugAndroidTest`. It needs KVM on the runner for speed — the
   local act runner has none today, so treat the manual run as best-effort
   until a KVM host is available. Empirically (Dec 7 attempts): run 167 ran
   out of host disk installing the google_apis image (runner at 93%);
   run 171/173 installed the smaller `default` image but software-rendered
   boot never completed within 600s/1200s on the 2-core runner. Do not
   re-attempt on this host without first adding KVM and disk headroom;
   Robolectric above is the working per-push simulation gate meanwhile.
   The same job exists as `.github/workflows/android-emulator.yml` for
   GitHub Actions: this repository is public, so standard runners are
   free/unlimited, and GitHub's Ubuntu runners expose KVM (after the udev
   step in that workflow) — the preferred emulator host (boots in ~53s,
   verified Dec 7). An mlai VM attempt also failed: TCG software boot needs
   `ANDROID_I_WANT_MY_TCG=yes` and the sandbox lacks `libX11-xcb`.

Not covered by simulation: the AndroidKeyStore-backed vault
(`SanchoVaultPlugin`) has no faithful Robolectric shadow, and OEM-specific
exact-alarm/mic behaviour still needs a physical device.

## Verification status

Verified in CI (Gitea run 156, then continuing): the `android` job installs
dependencies, builds the workspace packages, runs `cap sync`, then Gradle
unit tests, abort-on-error lint, and `assembleDebug` + `assembleRelease`
(release unsigned — no `key.properties` in CI). The job then hashes the
release APK, cleans `app/build`, rebuilds, and fails if the hash changes;
the debug/release APKs and `sha256sums.txt` are uploaded as the
`android-apks` artifact. An in-job rebuild is a necessary reproducibility
check, not F-Droid-grade proof (that needs two independent clean
checkouts producing identical APKs).

The GitHub emulator workflow also installs a fresh debug APK, enables
airplane mode, verifies `airplane_mode_on=1`, runs
`OfflineWebViewSmokeTest` against the packaged WebView, captures a
screenshot, and uploads the APKs with SHA-256 sums. This is emulator proof,
not a physical-device matrix.

The separate `visual-audit` workflow renders the real product routes at
mobile and desktop sizes in both themes, runs axe plus horizontal-overflow
and 56px touch-target checks, and uploads screenshots/JSON for visual
review.

Not yet verified: physical-device behaviour (mic-permission denial,
exact-alarm denial, offline queue, vault wipe, boot re-schedule) and any
signed release build (needs the release keystore, held outside the repo).
See `docs/model-provenance.md` for model-pack status — no weights are
bundled.
