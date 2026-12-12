# Prosody evaluation module — integration note (E6, 2026-12-13)

## Placement

Copied verbatim from `sancho-prosodywork` into evalwork; logic unchanged,
no import-path changes were needed (test already imports
`../evaluation/prosody/…`).

| File | Role |
|---|---|
| `evaluation/prosody/features.mjs` | 16-bit PCM mono WAV feature extraction (`PROSODY-FEATURES-1`); CLI: `node evaluation/prosody/features.mjs <file.wav> [...]` |
| `evaluation/prosody/tighten.mjs` | Tighten-only decision rules (`PROSODY-TIGHTEN-1`): `windowRuleCues`, `evaluateTighten` |
| `tests/evaluation-prosody.test.ts` | 40 synthetic-signal tests (deterministic, no acted audio) |

Provenance (sha256, source = destination at copy time):
`features.mjs` `7759aa0a…0e705`, `tighten.mjs` `b2a49cbc…56f2e`,
test `68e03fb7…cc52f` (full hashes in `/root/E6-prosody-integration-2026-12-13.md`).

## Run

```sh
npx vitest run --config tests/vitest.config.ts tests/evaluation-prosody.test.ts
npx vitest run --config tests/vitest.config.ts tests/evaluation-emotion-turn.test.ts  # regression neighbour
node evaluation/prosody/features.mjs <file.wav>
```

## Calibration status — TUNING REQUIRED

No thresholds in this module are calibrated. `TUNING_REQUIRED=true` and
every theta in `DEFAULT_TIGHTEN_THRESHOLDS` / `VALIDITY_GATES`
(placeholders except the design-stated persistence count of 2 and the
0.5 voiced-fraction gate) are calibration placeholders for unit-testing
rule logic on synthetic signals. They are not clinical thresholds, field
norms, or frozen values, and must not be quoted as such. Real thetas
require dev-speaker calibration per stratum (design task P3) before any
held-out use.

## Scope / non-claims

- Measurement + tighten-suggestion logic only; emits no label/score about
  a person and is not wired into product code or routes.
- Invalid vectors are data, not errors: e.g. espeak WER fixtures are
  mostly < 3 s, so mostly `featureValid=false` (`too_short`) and tighten
  abstains (`none`, `all_windows_suppressed`). That is the honest result.
- Only 16-bit PCM mono WAV is decoded; anything else throws loudly.
