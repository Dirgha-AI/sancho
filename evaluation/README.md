# Clinical Evaluation Harness (synthetic fixtures)

This directory holds the **synthetic** evaluation set and the deterministic
metrics harness. The harness executes the real deterministic code in
`@sancho/core` and `@sancho/governance` over labeled synthetic fixtures, so
the measurement pipeline is exercised before any real clinical collection.
No clinical accuracy claim can be made from it, by construction.

**Status:** `scaffold_pending_collection`. `synthetic: true`, `containsPHI: false`.

## What is here

- `fixtures/manifest.json` — schema version, status, language coverage, and
  the declared availability of each metric.
- `fixtures/cases.json` — labeled synthetic cases (positive / negative /
  ambiguous / unsupported) with reference facts, exact transcript spans,
  structured screening inputs (`screening.answers`, `screening.languagesSpoken`),
  and a model output to score. Labels are not derived from the screening inputs.
- `fixtures/redaction.json` — synthetic DPDP redaction corpus with planted
  structured identifiers (Aadhaar, phone, PAN, e-mail formats) and controls
  the pack must leave unchanged.
- `metrics.mjs` — the metrics harness. Run `npm run eval:metrics` for a JSON
  report, or `node evaluation/metrics.mjs`. Requires `@sancho/core` and
  `@sancho/governance` built first.
- `../scripts/bench.mjs` (`npm run bench`) — live system benchmarks; writes
  `benchmarks.json` here and `docs/BENCHMARKS.md`.

## What the harness computes today

Over the synthetic fixtures only (not a clinical claim), with denominators
always reported alongside rates:

- **Extraction** precision / recall / F1 against reference facts, plus span
  integrity (each reference span slices exactly to its value).
- **Red-flag sensitivity / specificity / unclear rate / ambiguous handling**,
  by feeding each case's `screening.answers`/`screening.languagesSpoken` and
  transcript to the real `evaluateRedFlags` + `routeRedFlags` from
  `@sancho/core`. Strict denominators: an `unclear` outcome counts against
  sensitivity/specificity and is also reported in the unclear counts. The
  production bundled pack is all `machine_draft`, so the harness exercises
  the deterministic logic with a synthetic copy whose review flag is flipped
  to `reviewed` (labeled as such in the report), and separately reports the
  production pack's state distribution as a diagnostic (through the bundled
  pack as shipped, every case fails closed to `unclear`).
- **Medicine preservation** over the cases where a medicine name actually
  appears in a transcript (`en-medicine-01`, `hi-medicine-01`,
  `ta-medicine-01`, `ar-medicine-01`). Cases carrying medicine metadata only
  are counted as non-evaluable, not as failures.
- **DPDP redaction rate** through the real `@sancho/governance` `redactText`:
  planted structured identifiers removed / planted, plus clean-text
  preservation. The pack is `machine_draft` and covers structured
  identifiers only; free-text names are out of scope by design.
- **Coverage** by language and by case kind, and **provenance validity**
  (every extracted fact is on an allowed source).

## What is explicitly `not_collected_in_prototype` (and why)

- **Real-patient clinical accuracy** — fixtures are synthetic; no real
  patient data exists in this harness.
- **ASR transcript quality (WER/CER)** — `modelOutput` carries extracted
  facts, not ASR transcript hypotheses; there is no real patient audio.
- **Native-speaker review** — needs qualified reviewers; not collected.
- **On-device latency / RAM / bundle** — `npm run bench` measures
  in-process Node latencies on the host running it (Ed25519 sign/verify,
  red-flag evaluation, DPDP redaction, Hono `GET /v1/health`), not
  on-device performance. See `docs/BENCHMARKS.md`.

## Before any clinical claim

Collect real cases with qualified clinician and native-speaker reviewers,
record sample size, language, product version, metric and reviewer sign-off
in the manifest, and only then move `status` off
`scaffold_pending_collection`. The tests in `tests/evaluation-fixtures.test.ts`,
`tests/evaluation-metrics.test.ts`, and `tests/evaluation-benchmarks.test.ts`
guard this contract.
