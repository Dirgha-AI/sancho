# E11 Clinical Evaluation (scaffold)

This directory holds the **synthetic** evaluation set and the deterministic
metrics harness. It exists so the measurement pipeline is ready before any real
clinical collection, and so no clinical accuracy claim can be made by accident.

**Status:** `scaffold_pending_collection`. `synthetic: true`, `containsPHI: false`.

## What is here

- `fixtures/manifest.json` — schema version, status, language coverage, and the
  declared availability of each metric.
- `fixtures/cases.json` — labeled synthetic cases (positive / negative /
  ambiguous / unsupported) with reference facts, exact transcript spans, and a
  model output to score.
- `metrics.mjs` — the metrics harness. Run `npm run eval:metrics` for a JSON
  report, or `node evaluation/metrics.mjs`.

## What the harness computes today

Over the synthetic fixtures only (not a clinical claim):

- **Extraction** precision / recall / F1 against reference facts, plus span
  integrity (each reference span slices exactly to its value).
- **Coverage** by language and by case kind.
- **Provenance validity** — every extracted fact is on an allowed source.

## What is explicitly `not_available` (and why)

The harness reports these as `not_available` with a reason rather than a
fabricated number:

- **Red-flag sensitivity / specificity / ambiguous handling** — need the
  deterministic red-flag layer fed with structured question answers; fixtures
  carry transcripts, not answers.
- **Transcript quality** — `modelOutput` carries facts, not an ASR transcript
  hypothesis; needs transcript output to compute WER/CER.
- **Medicine preservation** — no medicine name appears in any transcript or
  reference fact yet.
- **Latency / RAM / bundle** — needs on-device measurement.
- **Native-speaker review** — needs qualified reviewers; not collected.

## Before any clinical claim

Collect real cases with qualified clinician and native-speaker reviewers, record
sample size, language, product version, metric and reviewer sign-off in the
manifest, and only then move `status` off `scaffold_pending_collection`. The
tests in `tests/evaluation-fixtures.test.ts` and
`tests/evaluation-metrics.test.ts` guard this contract.