# Changelog

All notable changes to Sancho are recorded here. Dates are commit dates.

## [Unreleased]

### Added

- Wispr Flow REST speech-to-text adapter behind the `AsrProvider` port, a timed
  finale script/pack, and `npm run demo:offline` — the intake → red-flag → brief →
  approval → Ed25519 receipt path on bundled fixtures with global fetch refusing
  every call (`cd8858a`, 2026-12-05). The adapter is covered by stub-transport
  tests; it was not exercised against a live Wispr Flow key.
- FHIR R4 bundle validation script (`scripts/validate-fhir.mjs`, `07d1216`).

### Changed

- Documentation hygiene pass (2026-12-06): README/SUBMISSION claims downgraded to
  match the wired build (live voice lane disabled pending clinician review;
  no live Gemini model called in the demo; four ADK agent definitions + offline
  runner instead of a wired live crew; receipts created via the governance
  library/demo script rather than auto-issued by the API), absolute local paths
  and personal identifiers removed from public status docs, and unwired
  postgres/CMEK env names annotated in `.env.example`.

## Earlier

- White UI polish, Docker workspace build fix, and roadmap docs (`f4a594f`,
  2026-12-04).
- Offline receipt verifier, server-enforced clinician approval signature,
  governed four-agent ADK crew with offline evals, and FHIR R4 export in the
  TypeScript core (late November – December 2026 commits).
