# F-Droid submission — decision draft

Status: **Draft. Not submitted. No-go until every blocker in §5 is closed.**

This document records the intended product shape for an F-Droid submission,
the NonFreeNet reasoning, and what is still missing. It is a draft for a
maintainer/reviewer to check; it is not a claim that F-Droid has accepted, or
will accept, the app.

Sources checked for the wording in this draft (read-only):

- `docs/android-build.md` — Capacitor shell in `apps/web/android`,
  `org.dirgha.sancho`, pinned toolchain, `VITE_API_BASE_URL` behaviour,
  release signing, and verification status.
- `docs/model-provenance.md` — no model weights are bundled or downloaded by
  the registry; the single registered pack is unverified.
- `docs/licences.md` — licence register for shipped dependencies.
- `LICENSE` — Apache License 2.0.
- `apps/web/android/app/build.gradle` — `versionCode 1`, `versionName "1.0"`.
- `apps/web/android/app/src/main/AndroidManifest.xml` — permissions listed
  in §1.3.
- `git remote -v` output in §4.3 (the only repository URLs used in this draft).

## 1. Product shape decision

### 1.1 Intended shape

1. **Offline-first by default.** The packaged app works without a server.
   Intake can be completed with on-screen buttons/taps; deterministic safety
   rules run on the device. With no server configured, calls to server-only
   features fail into the interface's unavailable states (see
   `docs/android-build.md`, "API server reachability").
2. **No baked-in server and no baked-in keys.** The app talks only to the
   operator's own Sancho API. The API origin is set at web-build time with
   `VITE_API_BASE_URL` (an `https://` origin, optionally with a path prefix;
   no credentials, query, or fragment). In the default build it is unset.
   Provider API keys are never baked into the web bundle; they live
   server-side on the operator's server.
3. **Cloud is off unless the operator deploys the Sancho API.** Wispr Flow,
   Gemini, and Sarvam are server-side REST adapters in `apps/api`, configured
   on the operator's own server. The Android app does not call them directly.
   If an operator does not deploy and configure the Sancho API with a
   provider, no cloud provider is used.
4. **No bundled model weights.** No model weights are bundled in the app or
   the repository (`docs/model-provenance.md`). Without a verified local
   pack, the app records audio only where the user chooses recording and
   uses the tap/deterministic pathways; transcription happens only through a
   configured provider. The registered `whisper-webgpu-tiny-guarded` pack is
   metadata only and is marked unverified; it must not be described as a
   bundled or verified on-device ASR model.
5. **No proprietary client SDKs.** The app contains no Firebase, no Google
   Mobile Services, no ML Kit, and no other binary proprietary SDKs. Shipped
   dependencies are as listed in `docs/licences.md` (for example
   `@capacitor/android` 8.6.2, MIT). An F-Droid submission must keep this
   true on the tagged release, not only on a development branch.
6. **Demo data is synthetic and labelled.** Fixture/demo data is synthetic
   (`synthetic: true` in the repository's honest-scope statement) and is not
   real patient data. Store copy must keep saying so.
7. **Licence.** Apache-2.0 (`LICENSE`). The licence register in
   `docs/licences.md` states that no GPL, AGPL, SSPL, or non-commercial
   licence is accepted in shipped code, and `npm run licences` checks direct
   dependencies against that register.

### 1.2 What this shape deliberately avoids

- No default endpoint pointing at a hosted proprietary service.
- No analytics, advertising, or tracking SDK in the app.
- No provider credentials in the app or in the web bundle.
- No claim of diagnosis or treatment. The app is an intake/record tool, not
  a diagnostic or medical device; fastlane copy says this explicitly.

### 1.3 Permissions and their stated rationale

From `AndroidManifest.xml` (checked read-only for this draft):

| Permission | Rationale to state in the listing |
|---|---|
| `RECORD_AUDIO` | Only when the user chooses voice recording, after consent. The tap/button pathway does not need it. |
| `CAMERA` | Only when the user chooses an optional photo of a medicine strip or slip, after consent. Text read from a photo is shown as an unconfirmed candidate. |
| `INTERNET` | Only to reach the operator's Sancho API when `VITE_API_BASE_URL` was set at build time. The default build has no server configured. |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE` | Keep a user-started recording session running as an explicit foreground service. |
| `SCHEDULE_EXACT_ALARM`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED` | Fire reminders the user created, at the set time, and restore them after reboot. |
| `WAKE_LOCK` | Keep the device awake only as needed for the above user-started work. |

If any permission is removed or added before release, this table and the
fastlane full description must be updated in the same change.

## 2. NonFreeNet analysis

This section is an argument to put to F-Droid reviewers, not a guarantee of
their decision. F-Droid's `NonFreeNet` anti-feature concerns apps that depend
on a non-free network service.

### 2.1 Argument for main-repository inclusion

- By default the app calls **no** proprietary network service. With
  `VITE_API_BASE_URL` unset there is no configured server, and the core
  intake and on-device deterministic safety rules still run offline.
- When a server is configured, the app calls only the operator's own Sancho
  API (`apps/api`, Apache-2.0 in this repository) at an `https://` origin the
  operator chose at build time. That server is free software operated by the
  deployer, not a proprietary service operated by a third party for the app.
- Wispr Flow, Gemini, and Sarvam sit **behind** that server as optional,
  server-side REST adapters. The Android app contains no client code, SDK,
  endpoint, or credential for them; an operator who never configures them
  never uses them, and the app's offline function does not depend on them.
- No Firebase/GMS/ML Kit or other binary proprietary SDK is in the app, so
  there is no proprietary network dependency through a bundled SDK either.

On that basis, the intended submission position is: the app as built from
the tagged source, with no `VITE_API_BASE_URL` baked in, does not require a
non-free network service, and is a candidate for the main repository rather
than a repository restricted to apps that depend on non-free network
services. Reviewers may still ask questions; answers should point to §1 and
to the tagged release's build configuration, not to intentions.

### 2.2 What would change this conclusion

Any of the following would invalidate, or seriously weaken, the argument in
§2.1 and must be treated as a release blocker until re-assessed:

1. Baking a default `VITE_API_BASE_URL` that points at a hosted service
   operated by a third party rather than at the user's/operator's own
   deployment.
2. Adding direct app-side calls (code, SDK, or endpoint) to Wispr Flow,
   Gemini, Sarvam, or any other proprietary hosted service, instead of
   calling only the operator's Sancho API.
3. Bundling provider API keys, client secrets, or service account
   credentials in the app or web bundle.
4. Making a proprietary cloud service required for core function (for
   example, intake that cannot be completed offline without it).
5. Adding Firebase, GMS, ML Kit, analytics, or other binary proprietary
   SDKs to the app.
6. Shipping a pre-built APK that was not built from the tagged source
   under the configuration described here (for example, a local build with
   a server URL or keys set). F-Droid builds from source; the recipe in
   §4.3 must not set `VITE_API_BASE_URL` or any provider key.

If a future product decision makes any item above true, the submission
position must be rewritten and, where relevant, the corresponding F-Droid
anti-feature declared instead of arguing against it.

## 3. Remaining submission steps

### 3.1 Privacy policy hosting URL — needed before submission

- `PLACEHOLDER_PRIVACY_POLICY_URL` — a hosted, publicly reachable privacy
  policy URL is required for the submission/listing. No URL is invented in
  this draft because none was verified while writing it.
- The policy text must match §1: offline default, optional operator server,
  optional server-side providers configured by the operator, synthetic demo
  data, and the permissions in §1.3. If a hosted server is used in a
  particular deployment, that deployment's operator is responsible for its
  own policy; the listing must not imply otherwise.

### 3.2 Screenshots — pending, none exist yet

- **No screenshots exist yet.** Do not fabricate, render mock screenshots, or
  describe un-taken screenshots as available.
- Pending: capture real phone screenshots from a physical device or an
  emulator running the tagged build, showing the actual offline intake
  screens, and place them under
  `fastlane/metadata/android/en-US/images/phoneScreenshots/` (and any other
  image slots the submission form requires), with file names that match the
  listing at submission time.
- Screenshots must show the synthetic-data labelling where the app shows it;
  do not crop it out. Confirm the app icon asset to be submitted from the
  repository at tagging time rather than assuming a file here.

### 3.3 Reproducible-build verification — still pending

- Current evidence (from `docs/android-build.md`): CI builds the workspace
  packages, runs `cap sync`, runs Gradle unit tests, lint, and
  `assembleDebug`/`assembleRelease` unsigned; it then hashes the release
  APK, cleans `app/build`, rebuilds, and fails if the hash changes.
- That in-job rebuild is a necessary check, **not** F-Droid-grade proof.
  F-Droid-grade verification still needs two independent clean checkouts
  producing identical APKs.
- Pending: run that two-clean-checkout comparison on the exact release tag
  intended for submission and record the commands and hashes where the
  reviewer can see them. Until then, do not claim the build is
  reproducibly verified for F-Droid.
- Related unverified item from `docs/android-build.md`: physical-device
  behaviour (mic-permission denial, exact-alarm denial, offline queue,
  vault wipe, boot re-schedule) and any signed release build are not yet
  verified. For F-Droid, F-Droid is the signer of record and no
  `key.properties` is present in its build.

### 3.4 Other steps before submitting

1. Choose the canonical public source repository from the remotes in §4.3
   and confirm the intended release tag/commit is publicly reachable there.
2. Confirm the tagged tree has `versionCode 1` / `versionName "1.0"` in
   `apps/web/android/app/build.gradle`, or update both the tag and the
   fastlane changelog file name (`changelogs/1.txt` is for versionCode 1).
3. Confirm the release build sets no `VITE_API_BASE_URL` and contains no
   provider keys (build by the §4.3 recipe, not by a local configured build).
4. Re-check `docs/licences.md` / `npm run licences` on the tagged tree.
5. Run the recipe in §4.3 through F-Droid's own lint/build tooling (or an
   equivalent test build) and fix failures; this draft recipe is untested.
6. Fill every `PLACEHOLDER_*` marker listed in §4.4. Do not submit with
   placeholders remaining.

## 4. fdroiddata recipe draft (untested)

### 4.1 Notes

- This is a **draft** for the `fdroiddata` submission. It has not been run
  through F-Droid's build server or lint tooling.
- Build sequence taken from `docs/android-build.md`: at the repository root,
  `npm ci`, build the workspace packages, then sync the web build into the
  Capacitor Android project, then run Gradle in `apps/web/android`.
  Generated directories (`capacitor-cordova-android-plugins/`,
  `app/src/main/assets/public/`) are git-ignored and produced by `cap sync`,
  so the sync step must run before Gradle in the F-Droid build.
- Toolchain pinned in `docs/android-build.md`: Node 24 in CI (repo engines
  require Node >= 22, npm >= 10), JDK 21, Android SDK platform 36. Confirm
  what the F-Droid build environment provides and pin accordingly; do not
  assume it matches CI.
- No `key.properties` is present for the F-Droid build; F-Droid signs.

### 4.2 Draft YAML fields

```yaml
# DRAFT — untested. Replace every PLACEHOLDER before submission.
Categories:
  - PLACEHOLDER_CATEGORY
License: Apache-2.0
AuthorName: PLACEHOLDER_MAINTAINER_NAME
AuthorEmail: PLACEHOLDER_MAINTAINER_EMAIL
SourceCode: PLACEHOLDER_SOURCE_CODE_URL_FROM_GIT_REMOTES
RepoType: git
Repo: PLACEHOLDER_REPO_URL_CHOSEN_FROM_GIT_REMOTES_IN_SECTION_4_3

Builds:
  - versionName: PLACEHOLDER_VERSION_NAME
    versionCode: 1
    commit: PLACEHOLDER_RELEASE_TAG_OR_COMMIT
    subdir: apps/web/android
    prepare:
      - npm ci
      - npm run build -w packages/core -w packages/governance -w packages/cloud-adapters
      - npm --prefix apps/web run android:sync
    gradle:
      - yes
    build:
      - ./gradlew assembleRelease --no-daemon
    scandelete:
      - PLACEHOLDER_SCANDELETE_PATHS_IF_REQUIRED

AutoUpdateMode: PLACEHOLDER_AUTO_UPDATE_MODE
UpdateCheckMode: PLACEHOLDER_UPDATE_CHECK_MODE
CurrentVersion: PLACEHOLDER_VERSION_NAME
CurrentVersionCode: 1
```

Sequencing note for the reviewer: verify whether `prepare` runs from the
repository root or from `subdir` in current fdroiddata, and move the
`npm ci` / workspace build / `android:sync` steps accordingly so that the
web build and `cap sync` outputs exist before Gradle runs in
`apps/web/android`. Do not set `VITE_API_BASE_URL` anywhere in this recipe.

### 4.3 Repository URLs actually present (`git remote -v`)

These are the only repository URLs this draft is allowed to use. The
canonical submission URL must be chosen from this list (a publicly
reachable one) at submission time; no other URL is asserted here.

```text
backup  http://127.0.0.1:3030/salik/sancho-backup.git (fetch)
backup  http://127.0.0.1:3030/salik/sancho-backup.git (push)
dirgha  git@github.com:Dirgha-AI/sancho.git (fetch)
dirgha  git@github.com:Dirgha-AI/sancho.git (push)
gitea   http://127.0.0.1:3030/salik/sancho-enterprise.git (fetch)
gitea   http://127.0.0.1:3030/salik/sancho-enterprise.git (push)
origin  git@github.com:salikshah/sancho-enterprise.git (fetch)
origin  git@github.com:salikshah/sancho-enterprise.git (push)
```

Note: the `backup` and `gitea` remotes are `127.0.0.1` URLs and cannot be
the public submission source. Choosing between the two `github.com` remotes
is a maintainer decision (`PLACEHOLDER_REPO_URL_CHOSEN_FROM_GIT_REMOTES`).

### 4.4 Open placeholders

| Marker | Meaning | Still needed |
|---|---|---|
| `PLACEHOLDER_PRIVACY_POLICY_URL` | Hosted privacy policy URL (§3.1) | Yes — blocker |
| `PLACEHOLDER_CATEGORY` | F-Droid category for the listing | Yes |
| `PLACEHOLDER_MAINTAINER_NAME` | Maintainer/author name | Yes |
| `PLACEHOLDER_MAINTAINER_EMAIL` | Maintainer/author email | Yes |
| `PLACEHOLDER_SOURCE_CODE_URL_FROM_GIT_REMOTES` | Public source URL (§4.3) | Yes |
| `PLACEHOLDER_REPO_URL_CHOSEN_FROM_GIT_REMOTES_IN_SECTION_4_3` | Clone URL for the recipe (§4.3) | Yes |
| `PLACEHOLDER_REPO_URL_CHOSEN_FROM_GIT_REMOTES` | Canonical public remote chosen from §4.3 | Yes |
| `PLACEHOLDER_VERSION_NAME` | Version name on the submitted tag (expected `1.0` for versionCode 1, to confirm on tag) | Yes |
| `PLACEHOLDER_RELEASE_TAG_OR_COMMIT` | Release tag or commit to build | Yes — blocker |
| `PLACEHOLDER_SCANDELETE_PATHS_IF_REQUIRED` | Any `scandelete` paths the recipe needs, if any | Confirm |
| `PLACEHOLDER_AUTO_UPDATE_MODE` | Auto-update setting for fdroiddata | Yes |
| `PLACEHOLDER_UPDATE_CHECK_MODE` | Update-check setting for fdroiddata | Yes |
| Screenshots (no marker) | Real device/emulator screenshots (§3.2) | Yes — blocker; none exist yet |

## 5. Go / no-go checklist

Go requires every **blocker** row to be closed with evidence (a command and
its output, a URL, or a file in the tagged tree), not with an assertion.

| # | Item | Blocker? | Current status in this draft |
|---|---|---|---|
| 1 | Product shape in §1 holds on the tagged tree (offline default, no baked `VITE_API_BASE_URL`, no keys, no proprietary SDKs, no bundled weights) | Yes | Described from checked docs; must be re-verified on the tag |
| 2 | NonFreeNet conclusion in §2 reviewed against the tagged build configuration; none of the §2.2 changes present | Yes | Argument drafted; reviewer decision still to come |
| 3 | Hosted privacy policy URL exists and matches §1/§1.3 | Yes | **Open** — `PLACEHOLDER_PRIVACY_POLICY_URL` |
| 4 | Real screenshots captured from the tagged build on a device/emulator and placed under `fastlane/metadata/android/en-US/images/` | Yes | **Open** — no screenshots exist yet (§3.2) |
| 5 | fdroiddata recipe (§4.2) passes F-Droid lint/test build with all placeholders filled | Yes | **Open** — draft is untested, placeholders remain (§4.4) |
| 6 | Reproducible build: two independent clean checkouts of the tag produce identical APKs; hashes recorded | Yes | **Open** — only the CI in-job rebuild is evidenced (§3.3) |
| 7 | Release tag/commit determined, publicly reachable from the chosen remote in §4.3, with matching `versionCode`/`versionName` and `changelogs/<versionCode>.txt` | Yes | **Open** — `PLACEHOLDER_RELEASE_TAG_OR_COMMIT` |
| 8 | Licence register (`docs/licences.md`, `npm run licences`) passes on the tagged tree; Apache-2.0 confirmed | Yes | Register read; check must be re-run on the tag |
| 9 | Physical-device smoke checks recorded (mic denial, camera decline, offline queue, reminder after reboot) or explicitly waived by the submitter with the gap stated | No — state it | Not yet verified per `docs/android-build.md` |
| 10 | Fastlane texts match the tagged app's actual behaviour and permissions (§1.3); title/short limits respected | Yes | Drafted alongside this file; re-check on tag |

**No-go** if any blocker row is open, if any `PLACEHOLDER_*` marker remains,
if screenshots are simulated instead of captured, or if the build submitted
sets `VITE_API_BASE_URL` or bundles provider keys. When in doubt, record the
gap in the submission rather than claiming the check passed.
