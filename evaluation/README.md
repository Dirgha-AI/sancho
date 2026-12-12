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
- `ci.mjs` — Wilson score confidence intervals (`wilsonInterval(k, n)`),
  re-exported from `metrics.mjs`. A zero denominator yields null bounds with
  `status: "not_available"` and `reason: "zero_denominator"`, never 1.0.
- `stratify.mjs` — case-set stratification + adjudication data model (T4):
  partitions cases into languageTag x stratum x outcome-class cells with
  counts and a deterministic speaker-split held-out assignment.
- `freeze.mjs` — immutable case-set freeze (T5): copies a case set and
  writes `freeze-manifest.json` (SHA-256 per file, pack version, commit SHA,
  timestamp, exclusions); refuses to overwrite an existing freeze.
- `report.mjs` — publish-or-silence report emitter (T5): per-stratum Wilson
  metrics + provenance as markdown and JSON; cells below the minimum
  denominator render as "insufficient - not reported", never as numbers.
- `wer/report.mjs` + `wer/run.mjs` — WER/CER pipeline over a frozen corpus
  (E6 integration): freeze manifest + per-language hypothesis JSONL ->
  per-languageTag x SNR cells via `wer/score.mjs`, publish-or-silence at
  the design powered-cell minima. CLI: `node evaluation/wer/run.mjs
  --freeze-dir <dir> --hyp-en <transcripts.jsonl> [--out report.json]
  [--markdown report.md]`; rows are `{id, languageTag, snrDb, hypothesis,
  speakerId}` JSONL. A corpus hash mismatch against the freeze throws and
  writes nothing.
- `emotion-turn.mjs` — deterministic emotion-turn scorer (EQ-T1, Cekura
  addendum §4.3 layer 1): scores the agent's next reply text on acted moments
  (`in_words` instruction-following, `routine_control` stayed-calm;
  `tone_only` is a research gate and always returns `understood: null` — no
  tone-detection claim). Lexicons are EN+HI `machine_draft`; the
  expressiveness field is a labelled text PROXY, not a human judgement.
  Per-languageTag x channel Wilson cells, publish-or-silence at n>=139
  (`in_words`/`routine_control`) / n>=30 (`tone_only`). CLI:
  `node evaluation/emotion-turn.mjs --in moments.jsonl --out report.json`
  (exit 1 loud on malformed/duplicate input).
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
- **Stratified red-flag estimates**: `redFlags.*Pack.strata[]` reports
  sensitivity / specificity / ambiguous / unsupported handling per
  languageTag x stratum cell (explicit vs spoken vs ambiguous; `hi` and
  `hi-Latn` are never merged), each as numerator/denominator with a Wilson
  95% interval. Zero-denominator cells are null with a reason, never 1.0 —
  this also applies to extraction precision/recall, which previously scored
  1.0 with no facts. The pooled top-level scalars are kept for backwards
  compatibility only; specificity is protocol-eligible only in the explicit
  stratum. Legacy cases without a `stratum` field are derived as documented
  on `stratumOf` in `metrics.mjs`.
- **Run provenance**: `runProvenance` carries the harness version, the
  caller-supplied commit SHA (`computeMetrics(dir, { commitSha })` or
  `--commit-sha <sha>` on the CLI; null/`not_supplied` when none is passed —
  never invented), per-pack version/review-status summaries and pack
  SHA-256, and the fixture manifest + case/redaction file SHA-256 hashes.

## Case-set stratification, adjudication fields, freeze, and gated reporting (T4–T5)

**Stratification (`stratify.mjs`).** `stratifyCases(cases, { seed,
heldoutFraction })` partitions a case array (or `{cases:[...]}` file) into
primary cells keyed `languageTag|stratum|outcomeClass` (stratum from
`stratumOf`; outcome class `positive`/`negative`/`ambiguous`/`unsupported`
from the reference label), with per-cell counts, case ids, speaker counts,
and development/held-out counts. Cells are **never pooled**: asking to pool
(`{poolLanguages:true}`, `--pool-languages`, or a pooled tag such as
`hi/hi-Latn`/`pooled`) is refused with an error — `hi` and `hi-Latn` stay
distinct language/script cells. The held-out assignment is by **speaker**
(`speakerHash`), deterministic in `(seed, speakerKey)`
(`assignSpeakerSplit`/`assignSpeakers`, default seed `e11-speaker-split-v1`,
held-out fraction 0.25): input order cannot change it, and one speaker can
never land on both sides (`assertNoSpeakerLeakage` / `speakerLeakage` in the
output). Cases without a `speakerHash` fall back to their own case id as
their speaker key. CLI: `node evaluation/stratify.mjs --cases <path>
[--seed s] [--heldout-fraction 0.25] [--out path]`.

**Case JSON schema extension (additive, backward compatible).** Legacy cases
with none of these fields stratify and score exactly as before. Optional
fields (`schemaVersion: "E11-COLL-EXT-1"` in stratify output):

| Field | Shape | Meaning |
|---|---|---|
| `speakerHash` | string | Split key only (a hash, never a participant identifier). |
| `stratum` | string | `S1_explicit`/`S2_spoken`/`S3_ambiguous:<subtype>`/`S4_codeswitch` (or the short aliases `explicit`/`spoken`/`ambiguous`/`codeswitch`); wins over derivation in `stratumOf`. |
| `stratumTags` | string[] | Extra free tags; carried, not interpreted. |
| `tier` | `synthetic` \| `acted_consented` \| `encounter_deidentified` | Collection tier; synthetic and human tiers are never pooled (collection design §2.2). |
| `annotation.annotators[]` | `{annotatorId?, role?, label, confidence?, blindAttestation?, rubricVersion?}` | One blinded annotator pass. `label` ∈ `positive, negative, ambiguous, unsupported, emergency, negative_by_explicit_answer, unclear, clinician_review`; `confidence` ∈ [0,1]. Top-level `annotators` is an alias; `annotation.A`/`B` shorthand is accepted. |
| `annotation.adjudicator` | `{adjudicatorId?, verdict, confidence?, rationaleCode?}` or a verdict string | Third-pass adjudication verdict (same label vocabulary). Top-level `adjudicator` is an alias. |
| `annotation.disagreement` | boolean | Must agree with the annotator labels when ≥2 annotators are present (contradictions are rejected). Derived automatically for ≥2 annotators. |

`normalizeAnnotation`/`validateCaseExtension` enforce this shape; stratify
output carries per-cell and overall `annotationCoverage` (annotated /
adjudicated / disagreement counts). This is the data model only — blinded
A/B collection and κ reporting remain the collection protocol's job.

**Freeze (`freeze.mjs`).** `freezeCaseSet({ inputDir, files, outputDir,
caseSetVersion, packVersion, commitSha, timestamp?, exclusions? })` copies
the listed files into `outputDir` and writes `freeze-manifest.json`:
`schemaVersion "E11-FREEZE-1"`, `caseSetVersion`, `packVersion` (string, or
`null` → `packVersionStatus: "not_present_in_pack"` — never invented),
`commitSha` (caller-supplied, required), `timestamp`/`frozenAt`,
reason-coded `exclusions` (`{caseId, reasonCode, languageTag?, stratum?, …}`
or bare case-id strings), per-file `{path, bytes, sha256}`, and a
`manifestDigest`/`caseSetSha256` over the canonical manifest payload. An
existing non-empty output directory is **refused** — a freeze is never
overwritten. `verifyFreeze(dir)` recomputes the digest and every file hash
and reports missing/changed/added files. CLI:
`node evaluation/freeze.mjs --input-dir <dir> --files a.json,b.json --out
<dir> --case-set-version v1 --pack-version <v|null> --commit-sha <sha>
[--timestamp ISO] [--exclusions ledger.json]`, and `--verify <freeze-dir>`
(exit 1 when invalid).

**Gated report (`report.mjs`).** `buildReport(computeMetrics(...),
{ minimumN = 30, freezeManifest? })` emits the publish-or-silence report:
per-stratum Wilson estimates per pack and per-language extraction, each
through `gateEstimate`. Any estimate with denominator below `minimumN` —
including every zero denominator, at any threshold — becomes
`{status:"insufficient", reason:"insufficient - not reported",
denominator, minimumN, cause}` with **no** value, bounds, or numerator;
only the denominator is retained so the silence is auditable. Cells with a
gated estimate also omit their confusion counts (they would leak the
suppressed numerator), and `perCase` rows are never copied. The object
carries the `runProvenance` block from T1–T3 (plus an optional freeze
manifest under `freeze`) and is rendered by `renderMarkdownReport` /
`renderJsonReport`. CLI: `node evaluation/report.mjs [--commit-sha <sha>]
[--minimum-n 30] [--json report.json] [--markdown report.md] [--out-dir d]
[--freeze-manifest freeze-manifest.json]` (markdown to stdout when no
output is named). On the current synthetic fixtures every cell is below the
default gate, so the honest report is silence — status stays
`scaffold_pending_collection`.

**WER report pipeline (`wer/report.mjs`, `wer/run.mjs`).**
`buildWerReport({ corpora, hypotheses, freezeManifest|freezeDir,
corpusHashes, minimums?, bootstrapResamples?, seed? })` scores each
languageTag x SNR cell through `wer/score.mjs` (`scoreCorpus`, split into
occurrence passes so the paired multi-speaker design — same script id at
several SNRs/speakers — keeps the scorer's integrity gates) and gates
publish-or-silence per cell at the WER design section 4.3 minima by
default (>=150 utterances, >=40 base scripts, >=6 speakers, >=1500 ref
words, <=20% abstention, verified freeze; token rates additionally need
>=100 opportunities per estimate). WER/CER carry the scorer's
speaker-cluster bootstrap (WER is not a binomial proportion); entity /
number / negation / code-switch / abstention rates carry T1 Wilson
intervals through the T5-shaped gate. Silenced cells keep only
denominators and gate reasons — no rate, interval, S/D/I, or numerator.
The provenance block carries the freeze `caseSetSha256`, scorer/norm
versions, and per-corpus + per-hypothesis-file SHA-256; a corpus whose
bytes disagree with the freeze manifest throws before anything is
written. Status stays `scaffold_pending_collection` (corpus pending
native review).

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
