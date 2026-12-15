# Manual verification scope and known prototype limits

## Known prototype limits

- Live ASR adapters use mocked HTTP transport in automated tests; bundled demos execute against deterministic fixtures under `DEMO_MODE=true`.
- Synthetic Chromium end-to-end tests exercise active-intake reload and reconnect upload using fixture inputs; physical clinic connectivity loss, mobile battery optimization, and hardware-backed Android KeyStore execution are outside container CI coverage.
- Hindi, Hinglish and English UI flows are tested end to end; all red-flag phrase packs, including English, Hindi and Hinglish, remain `machine_draft` pending native-speaker clinician sign-off.
- Postgres row-level security (RLS) policies and repository DDL are verified against schema/unit harnesses and standalone fail-closed configuration guards; managed production Postgres provisioning and backup policies belong to deployment configuration.
- Clinical validation, regulatory clearance, and production key custody remain pre-deployment prerequisites before patient use.

## Checked offline build invariants

- Deterministic emergency anchor (`tel:112`) renders without waiting on network state.
- Synthetic fixture manifests contain zero real patient data and zero provider API keys.
- Production Vite PWA build (`npm run build` + `npm run size` + `npm run pwa:audit`) generates precache assets and keeps initial-route gzip size under the 200 KiB budget (`182.67 KiB` observed).

## Research plan and guardrail checks

- `/research` opens with research consent OFF: the research brief guard line reads `refuse` with the plain reason "Research consent is OFF, so a research brief is refused." (raw guard codes stay out of patient copy), and the brief panel shows the blocked message instead of any candidate explanations or citations.
- Step 2 snapshot preview shows the pseudonym-style case reference, the age band or "not recorded", the scrubbed lists and the question in the patient's words, plus the explicit never-leave line (name/phone/email/IDs) with every item marked OFF.
- Turning research sharing ON changes the guard line to `clinician_review` (model draft held for a clinician) and reveals the brief, labelled `REPLAY - recorded synthetic example`, ending with "Research synthesis - non-diagnostic, requires clinician verification" and the safety literals line (`diagnostic: false · prescription: false · clinicalAuthority: false · synthetic: true`).
- "Hear the summary" either speaks the plain-language summary on a device with speech voices, or is disabled with that reason shown; the summary text is visible either way.
- `node scripts/guardrail-explorer.mjs` prints the 3-step counterexample for the unsafe policy (model draft, no consent, `create_reminder`) and a bounded pass (240 states) for the repaired policy, exiting 0.
- Airplane mode: `/research` renders fully offline (toggle, snapshot, guard refusal and replay brief); no network call is needed for any step on this screen.
