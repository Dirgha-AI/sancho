## Known gaps
- Real speech recognition is not tested; Chromium uses fake media and DEMO_MODE fixtures only, and provider adapter tests use mocked HTTP.
- The report requires explicit S<NN> P<N> property IDs; older workspace properties not tagged with those IDs remain not run rather than being inferred.
- Synthetic Chromium E2E covers active-intake reload and exactly-once upload after reconnection; deployed offline reliability, remote voice-note upload and physical process-kill recovery remain unverified.
- Chrome 111, physical Android hardware, Android WebView, OEM background alarm delivery, native-speaker audio and hardware-backed AndroidKeyStore behavior are not tested.
- Exact-alarm permission denial is implemented as a fail-closed result; notification delivery is not inferred from permission or API presence.
- Live Sarvam/Whisper credentials, current Sarvam contract compatibility, accuracy, provider retention terms and clinical/regulatory approval remain pending.
- PostgreSQL has repository DDL but no live PostgreSQL deployment or integration result.
- Arabic metadata is tested after language selection; Arabic clinical copy remains subject to native-speaker review.
- Release keystore signing, store listing, production hosting, backups and enterprise support ownership remain pending.

## Checked by hand
- No provider key is required and the e2e API is started with DEMO_MODE=true and CASE_STORE=memory.
- The emergency anchor is deterministic tel:112 and is rendered without waiting for the network.
- Fixture README and synthetic manifests contain no real patient data.
- E04 `npm run build`, `npm run pwa:audit` and `npm run size` passed after the production build: 4,926 modules, 20 precache entries / 724.39 KiB, three PNG manifest icons (192, 512 and maskable 512), generated `dist/sw.js`, and 168,891 initial-route gzip bytes (164.93 KiB) with 35,909 bytes of headroom. This is not a physical install result.
- E12 `npm run android:build --workspace apps/web` passed with Node 24, Java 21 and the Android SDK: `BUILD SUCCESSFUL` in 36s with 95 actionable tasks (27 executed, 68 up-to-date). `apps/web/android/app/build/outputs/apk/debug/app-debug.apk` is 4,602,245 bytes, SHA-256 `255300d444a79523f642be21820fc9bbe6c7541c589d7806a5671c2fcb6af92e`. This is a local debug-build result only.
