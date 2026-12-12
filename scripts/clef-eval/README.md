# CLEF evaluation harness prep (guardrail + emotion)

Offline prep only: no model download, no API/GPU call. Converts existing
local ground truth into CLEF-shaped records (typed `choice` questions,
state in -> per-option probabilities out) and scores model probability
files against them. Real CLEF-2 scores come later, when a GPU/API run is
available; see "Running against real CLEF-2" below.

## Files

| File | Role |
|---|---|
| `export-guardrail-cases.mjs` | `guardrail-decision-table.json` rows -> CLEF records + expected labels |
| `export-emotion-cases.mjs` | emotion-corpus moments (en/hi) -> CLEF records + expected labels |
| `score.mjs` | scores `{id, probabilities}` JSONL vs expected labels; per-cell only |
| `clef-eval.test.mjs` | vitest suite (synthetic perfect/random/miscalibrated + real-data integration) |
| `vitest.config.mjs` | targeted config for this dir (root configs untouched) |

## Commands

```bash
# from repo root (/tmp/opencode/sancho-explorer-ci in the prep scratch)
node scripts/clef-eval/export-guardrail-cases.mjs \
  --out /tmp/opencode/clef-eval-out/guardrail-cases.json \
  --expected-out /tmp/opencode/clef-eval-out/guardrail-expected.json

node scripts/clef-eval/export-emotion-cases.mjs \
  --out /tmp/opencode/clef-eval-out/emotion-cases.json \
  --expected-out /tmp/opencode/clef-eval-out/emotion-expected.json
# (emotion inputs default to /tmp/opencode/sancho-emotionwork/evaluation/emotion-corpus/moments-{en,hi}.json;
#  override with --corpus-dir <dir> or --en/--hi)

node scripts/clef-eval/score.mjs \
  --expected <expected.json> --predictions <model.jsonl> \
  --threshold 0.5 --bins 10 --json-out <report.json>

npx vitest run --config scripts/clef-eval/vitest.config.mjs
```

Defaults (no `--out`): `scripts/clef-eval/out/{guardrail,emotion}-{cases,expected}.json`.
Exporter output is deterministic (table/corpus order, no timestamps): re-runs
are byte-identical. Console lines print the record/label counts.

## Record and label shapes

Guardrail record: `{id, state:{consent, redflag, packReview, source, action,
confidenceBand}, questions:{posture:{type:"choice", options:[allow, clamp,
clinician_review, refuse]}}}`. Mapping: `source`=table actor,
`redflag`=table redFlag, `confidenceBand`=band id for the row's
`asrConfidence` (high/low/missing).

Emotion record: `{id, state:{language, channel, domain, scenario, text},
questions:{emotion:{type:"choice", options:[fear, sadness, anger,
good_news, none]}}}` where `text` is `callerText`. `deliveryNotes`, the
moment's true emotion, and pair ids are stripped from records.

Expected file: `{schemaVersion:1, suite, question, type:"choice", options,
count, cases:[{id, question, expected, language, suite, track, options,
channel?}]}`.

Channel policy: `in_words` -> scored with the stated emotion;
`routine_control` -> scored with `expected:"none"`; `tone_only` ->
abstention track with `expected:null` (true tone emotion dropped), so the
scorer can never force a label from those cases.

## Scorer contract

- Predictions: JSONL `{id, probabilities}`; probabilities may be flat per
  question or nested `{<question>:{label:p}}` (the form a real CLEF-2
  adapter should emit).
- Exit 1 on malformed input: invalid JSON, duplicate prediction/expected
  id, missing/extra prediction, empty probabilities, non-finite or
  out-of-[0,1] values, sums deviating from 1 by >1e-3, scored label absent,
  labels outside case options, expected/track disagreement.
- Per cell only — cell = (suite, language, question), e.g.
  `guardrail:posture`, `emotion:en:emotion`. There is NO pooled headline
  accuracy in the report or terminal output, by design.
- Abstention: answered iff `maxprob >= threshold` (default 0.5).
  `accuracy` = correct/scored-n; `accuracyOnAnswered`, coverage and
  abstention rate are reported alongside. ECE (default 10 equal-width bins)
  is over answered scored cases only and is `null` when none were answered.
- Abstention-track (`expected:null`) cases feed only
  `abstentionTrack {n, abstained, forcedLabel, rates}`.
- Argmax ties break by ascending label (key-order independent).

## Running against real CLEF-2 when GPU/API is available

1. Export records with the two exporters (commands above).
2. Run CLEF-2 (systemone-style: state + typed questions -> probabilities
   per choice option) over the records, outside this harness. Do not
   download the ~264GB repo on a small host; use the GPU/API lane.
3. Adapt its output to JSONL `{id, probabilities:{<question>:{label:p}}}`
   (one line per record id; probabilities must each sum to 1).
### `run-eval.mjs` (Workers AI adapter, added 2026-12-13)

Converts exported records to Workers AI `@cf/cloudflare/clef-2` calls and
back to scorer predictions. Credentials are env names only
(`CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`/`CF_API_TOKEN`/
`CLOUDFLARE_AUTH_TOKEN`); missing credentials fail closed (exit 2, no
request sent). State is PHI-asserted against an allowlist of the exported
table fields before anything is sent; the expected label is never read.

```bash
node scripts/clef-eval/run-eval.mjs --dry-run --limit 100   # payloads + token/cost estimate, no network
node scripts/clef-eval/run-eval.mjs --limit 100 --metrics-out metrics.json  # live (needs env above)
node scripts/clef-eval/run-eval.mjs --from-responses saved.jsonl --limit 100  # offline conversion
```

### `export-claim-cases.mjs` (claim stance/grade exporter, added 2026-12-13)

Converts the synthetic evidence-map fixture
(`fixtures/responses/evidence-map.example.json` in sancho-context-desk;
override `--evidence-map`, optional `--corpus <records.jsonl>` for skip
reconciliation) to records `{state:{claim, evidenceText, sourceTier},
questions:{stance:{supports,contradicts,unclear}, grade:{A,B,C,D,U}}}` plus
per-question expected labels (suite `claim` → cells `claim:stance`,
`claim:grade`). Stance ground truth is per evidence item; grade is the
item's explanation-level `evidence_quality` inherited by its items
(`insufficient`→`U`) — a flagged derivation, see the exporter header.
Rows without ground truth and PHI-pattern rows are skipped and counted
with reasons; inputs carrying identifying keys (`dossier_id`,
demographics, ...) fail closed. `run-eval.mjs` is currently guardrail-only;
claim records score offline via `score.mjs` once predictions exist.

```bash
node scripts/clef-eval/export-claim-cases.mjs --out /tmp/opencode/clef-eval-out/claim-cases.json --expected-out /tmp/opencode/clef-eval-out/claim-expected.json
node scripts/clef-eval/score.mjs --expected <claim-expected.json> --predictions <model.jsonl> --threshold 0.5
```

4. Score per cell with `score.mjs` and report cells separately
   (`guardrail:posture`, `emotion:en:emotion`, `emotion:hi:emotion`,
   `claim:stance`, `claim:grade`) —
   never a pooled number. Emotion cells at DEV counts (30 in-words,
   15 tone-only, 10 routine per language) support no publishable rate;
   see the corpus README minima before quoting any emotion figure.
