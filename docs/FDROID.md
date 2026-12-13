# Publishing Sancho on Android app stores (F-Droid / IzzyOnDroid)

Package id: `org.dirgha.sancho` · versionName `0.1.0` · versionCode `1` ·
targetSdk 36 · Apache-2.0 · no Firebase/Google-services SDKs in the app
(Firebase is used only as external test infrastructure, never linked).

## Build from source

Requirements: Node 22+, JDK 21, Android SDK 36 (`platforms;android-36`,
`build-tools;36.0.0`).

```bash
npm ci
npm run build -w packages/core
npm run android:sync -w apps/web
cd apps/web/android
./gradlew :app:assembleRelease
```

Release signing is opt-in via `apps/web/android/keystore.properties`
(gitignored, never commit it):

```
storeFile=/absolute/path/to/sancho-upload.jks
storePassword=...
keyAlias=sancho
keyPassword=...
```

Without that file, `assembleRelease` produces an unsigned APK (the
signingConfig is applied only when the properties file exists), which is
the shape F-Droid's main repository builds itself.

## Distribution paths

1. **GitHub Releases (available now):** signed APK on the `v0.1.0` release
   of Dirgha-AI/sancho and salikshah/sancho-voice-clinic, with
   `SHA256SUMS`. Signer: `CN=Dirgha Sancho, O=Dirgha, C=IN` (V2 signing).
2. **IzzyOnDroid (fastest store path):** accepts developer-signed APKs.
   Submission = PR to `IzzyOnDroid/fdroiddata` adding
   `metadata/org.dirgha.sancho.yml` modelled on the fastlane metadata in
   this repo (`fastlane/metadata/android/en-US/`), pointing at the GitHub
   release asset URL pattern.
3. **F-Droid main repo (strictest):** builds from source on F-Droid's
   builders and signs with F-Droid keys; requires a `metadata/org.dirgha.sancho.yml`
   recipe in `f-droid/fdroiddata`. Open questions to resolve at submission:
   Node availability in the build image for the `npm ci` + Capacitor sync
   steps, and reproducible-build verification (timestamps in the web
   bundle). Expect a review cycle measured in weeks, not days.

Suggested fdroiddata recipe sketch (for the submission PR):

```yaml
Categories:
  - Medical
License: Apache-2.0
AuthorName: Dirgha
SourceCode: https://github.com/Dirgha-AI/sancho
Builds:
  - versionName: 0.1.0
    versionCode: 1
    commit: 0d69867
    subdir: apps/web/android
    gradle:
      - yes
    prebuild:
      - cd ../../..
      - npm ci
      - npm run build -w packages/core
      - npm run android:sync -w apps/web
AutoUpdateMode: Version v%v
UpdateCheckMode: Tags
CurrentVersion: 0.1.0
CurrentVersionCode: 1
```

## Notes

- The app works fully offline (local PWA/WebView shell); network use is
  limited to the user's own Sancho API when they explicitly enable cloud
  features. Demo builds use synthetic data only.
- Screenshots: fastlane `phoneScreenshots/` pending device captures from
  Firebase Test Lab runs (Robo/instrumentation) — add before submission.
