# Manual verification scope and known prototype limits

## Known prototype limits

- Live ASR adapters use mocked HTTP transport in automated tests; bundled demos execute against deterministic fixtures under `DEMO_MODE=true`.
- Synthetic Chromium end-to-end tests exercise active-intake reload and reconnect upload using fixture inputs; physical clinic connectivity loss, mobile battery optimization, and hardware-backed Android KeyStore execution are outside container CI coverage.
- Hindi, Hinglish, and English clinic flows are tested end to end; Tamil and Arabic entries remain unreviewed draft language packs pending native-speaker clinician sign-off.
- Postgres row-level security (RLS) policies and repository DDL are verified against schema/unit harnesses and standalone fail-closed configuration guards; managed production Postgres provisioning and backup policies belong to deployment configuration.
- Clinical validation, regulatory clearance, and production key custody remain pre-deployment prerequisites before patient use.

## Checked offline build invariants

- Deterministic emergency anchor (`tel:112`) renders without waiting on network state.
- Synthetic fixture manifests contain zero real patient data and zero provider API keys.
- Production Vite PWA build (`npm run build` + `npm run size` + `npm run pwa:audit`) generates precache assets and keeps initial-route gzip size under the 200 KiB budget (`182.67 KiB` observed).
