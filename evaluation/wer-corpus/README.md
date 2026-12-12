# WER corpus — synthetic acted-audio scripts (PR1, text only)

**Date:** 2026-12-12 · **Status:** `synthetic_script_bank_pr1_partial_pending_native_review`
**Design:** `/root/E6-wer-eval-design-2026-12-12.md` §1.3–§1.6 (60 scripts/language full Wave 1)

> **Synthetic disclaimer.** These are *synthetic acted-audio scripts* — text
> only. No audio has been recorded for PR1, no provider has been called, and
> no score of any kind can be computed from this directory alone. Every
> entity, dose, and history below is fictional. Nothing here is a real
> prescription, a real patient, or a performance claim. Publishable wording,
> if a future recorded wave ever meets every gate, remains per-cell
> "acted synthetic scripts" wording (design §4.3) — never
> patient/encounter performance, and never pooled across
> language/script, SNR, provider, or device.

## What PR1 delivers — and what it does not

| File | Scripts delivered | Planned (full Wave 1) | Remainder |
|---|---|---|---|
| `scripts-en.json` (`en`) | 20 | 60 | 40 |
| `scripts-hi.json` (`hi`, Devanagari) | 20 | 60 | 40 |
| `scripts-hi-latn.json` (`hi-Latn`, Roman) | 20 | 60 | 40 |

PR1 is the first high-quality third of the designed bank, deliberately
structured so the full-60 quotas (design §1.3: ≥30 negation-bearing,
≥40 entity-bearing, ≥30 number-bearing per language) remain reachable
from the remaining 40/language. PR1 per-language counts (recomputed and
checked by the validator test): **20 scripts, 10 negation-bearing,
19 entity-bearing, 10 number-bearing, 24 entity spans, 15 number
expressions, 6 negation minimal pairs** (12 of the 20 scripts), plus
code-switch spans: `en` 0 (English is the matrix language — the field is
present and empty by design), `hi` 9, `hi-Latn` 15.

The remaining 40/language must still supply, per language, at least
20 more negation-bearing, 21 more entity-bearing, and 20 more
number-bearing scripts to reach the full-60 floors; later additions
should also add the design's not-yet-in-PR1 material (fifteen/fifty and
digit-by-digit number variants, onset/age number sentences beyond the
fever pair, ECG/x-ray/test code-switch items, and `ta` Wave 1b is out
of scope here entirely).

## Schema (`WER-CORPUS-1`)

Top level per file: `schemaVersion`, `status`, `synthetic: true`,
`containsPHI: false`, `languageTag`, `scriptBankVersion`
(`wer-corpus-pr1-v1-2026-12-12`), `plannedScriptsPerLanguage: 60`,
`deliveredScripts: 20`, `remainingScripts: 40`, `counts` (recomputed by
the validator), and `scripts[]`.

Each script:

| Field | Meaning |
|---|---|
| `id` | Unique, sequential: `en-wer-001`…`020`, `hi-wer-001`…`020`, `hi-latn-wer-001`…`020`. |
| `languageTag` | `en` / `hi` / `hi-Latn` — must match the file. `hi` and `hi-Latn` are separate cells, never pooled. |
| `speakerSlot` | `S1`…`S8` planning placeholder only — **not a real person**. Final speaker assignment (2 dev + ≥6 held-out per language, Latin-square rotation, design §1.4) happens at recording time. |
| `contentClass` | Design §1.3 class: `C-AFF`, `C-NEG`, `C-MED`, `C-NUM`, `C-UNC`, `C-ALL`, `C-CS` (via spans), `C-REQ`, `C-CONF`, `C-REP`. |
| `text` | Spoken form the actor will read/say. Numbers are written as spoken words (`five hundred`, `पाँच सौ`, `paanch sau`), not digits, so the reference is unambiguous before recording. |
| `lengthStratum` / `wordCount` | Objective length band derived from whitespace word count: `short_2_6`, `sentence_7_15`, `long_16_25`. |
| `entities[]` | `{type, text, canonical}` with `type ∈ drug|symptom|diagnosis|test`. `text` is an exact substring of `text`; `canonical` is the normalised form for scoring (e.g. `paracetamol 500 mg`). Repaired (self-corrected-away) drug mentions in `C-REP` scripts are deliberately **not** entities — see generation rules. |
| `entityBearing` |)`true` ⇒ `entities` must be non-empty (validator-enforced). Only the generic research-question script per language is `false`. |
| `negationFlag`, `negationCue`, `negationScope` | Boolean flag plus cue and scope annotation. Flagged ⇒ cue and scope non-empty; unflagged ⇒ both `null` (validator-enforced). Scope may be a symptom, an exclusion, an epistemic hedge, or a repaired mention — the scope string says which. |
| `numbers[]`, `numberBearing` | `{spokenForm, value, unit, decimal}`. `spokenForm` is an exact substring of `text`; `unit` is canonical (`mg`, `days`, `months`, `years`, `degrees`, `mmHg`, `times_daily`). `decimal: true` ⇒ non-integer `value` (0.5 mg, 100.4°) — the decimal-shift critical class (design §2.3). |
| `codeSwitchSpans[]` | `{text, language}` — embedded-English spans in `hi`/`hi-Latn` scripts (including English drug names transliterated into Devanagari). Empty array, present on every script. |
| `minimalPair` | `null`, or `{pairId, concept, polarity, counterpartId}`. Six concepts per language (`EN-NP01`…`06` / `HI-NP01`…`06` / `HI-LATN-NP01`…`06`): chest pain, breathing difficulty, fever (3 days, both twins), cough, headache, penicillin allergy. Affirmed twin: `polarity: "affirmed"`, `negationFlag: false`. Negated twin: `polarity: "negated"`, `negationFlag: true`. Counterpart ids are bidirectional. |
| `confusablePairId` | Links the amlodipine 0.5 mg vs 5 mg dose-confusable scripts, and tags the thyroid/tiredness near-miss script, per language. |

## Generation rules

1. **Native-authored per language, not machine-translated then trusted.**
   `en`, `hi` (Devanagari), and `hi-Latn` (Roman Hinglish register) were
   authored separately in each language/script — the three files are
   parallel in *concepts* (same six negation pairs) but are separate
   recordings-in-waiting, never one recording judged against two scripts
   (design §1.2). **PR1 texts still require native-speaker review and
   would-be adjudication before any recording or freeze** (design §4.1
   T0/T5, κ ≥ 0.80 gate). Until that happens the status stays
   `…_pending_native_review` and no script here is a frozen reference.
2. **Minimal pairs differ only by negation.** Affirmed/negated twins share
   the same stem, entities, and (for the fever pair) the same number
   expression; only the negation cue and scope change
   (e.g. `Mujhe seene mein dard hai.` / `… nahi hai.`,
   `मुझे सीने में दर्द है।` / `… नहीं है।`, `I have chest pain.` /
   `I do not have chest pain.`). The penicillin-allergy pair is the one
   acknowledged stem variant (`allergic to` / `no allergy to`) — the
   concept, entity, and polarity are identical.
3. **Fictional entities and doses only.** Drug names are real generic
   names used fictionally with invented regimens — no real prescription
   is reproduced. Confusable doses are deliberate: amlodipine
   `zero point five` (0.5 mg) vs `five` (5 mg) is the predeclared
   decimal-confusable pair (design §1.3 `C-CONF`/`C-MED`).
4. **Numbers are spoken forms.** `text` never contains bare digits for a
   quantity; the numeric value lives only in `numbers[]`. `decimal:
   true` marks the ×10/×0.1 decimal-shift risk class. BP is annotated as
   two numbers (systolic/diastolic) under one spoken form.
5. **Repair is verbatim.** `C-REP` scripts keep the self-correction in
   `text` with em-dash pause notation (`metformin — no, not metformin,
   amlodipine — …`). The corrected-away mention is deliberately **not**
   annotated as an entity — only the final, corrected drug
   (`amlodipine`) appears in `entities[]` (see Schema) — and the repair is
   carried by the negation cue/scope (`not metformin` /
   `(repaired mention)` in `en-wer-015`, and the parallel `hi` /
   `hi-Latn` `*-wer-015` scripts), not by deleting the repaired words
   from `text`.

## Validation

From the scratch repo root, the validator test checks the three JSON
banks (schema, quotas, minimal pairs, span/substring integrity,
language/script consistency):

```
npx vitest run --config tests/vitest.config.ts tests/evaluation-wer-corpus.test.ts
```

It reads only `scripts-{en,hi,hi-latn}.json`; it does not hash or
proofread this README, and a green run is not a native-review sign-off.

## Recording files (pointer + filename grammar)

Recording is governed by `/root/E6-recording-protocol-2026-12-12.md`
(session, consent, QC, vault, and freeze procedure; design §1.4–§1.6).
No audio exists in PR1. When a consented, native-reviewed wave is
recorded, derived scored filenames follow the protocol §2.6 grammar
(the same shape as the protocol §5.2 manifest example) — slot and take
only, never a personal name:

```
<langTag>-wer-<NNN>__<Slot>-T<take>__<Arm>__<condition>.wav
<langTag>-wer-<NNN>__<Slot>-T<take>__<Arm>__<condition>__<stem>-S<seed>.wav   (noise-mixed)
```

- `langTag` ∈ `en | hi | hi-latn` — the lowercase, filename-safe form
  (`hi-Latn` → `hi-latn`); the JSON `languageTag` stays `hi-Latn`.
  `<NNN>` is the script number (`001`…`020` in PR1, `001`…`060` in the
  full wave).
- `Slot` ∈ `S1`…`S8` (final recording-time assignment, §Schema);
  `take` ∈ `T1 | T2 | T3`, plus `WU` for warm-up.
- `Arm` ∈ `D1 | D2 | D3 | TEL8`; `condition` ∈
  `clean | snr20 | snr10 | snr0` (`clean` = no added noise, never
  presented as infinite SNR). The trailing `__<stem>-S<seed>` segment
  appears only on noise-mixed files.
- Examples: `en-wer-014__S5-T2__D1__clean.wav`,
  `hi-latn-wer-002__S7-T1__D1__snr10__clinic-chat-A-S4417.wav`,
  `hi-wer-016__S3-T1__D2__clean.wav`.
- Vault masters use `…__D1__MASTER.wav` in the vault tree only; the
  scored corpus ships derived utterances. A filename that does not
  match this grammar is quarantined at ingest (`RJ-NAME`).

## Freeze (not executed in PR1 — by design)

No freeze directory exists for PR1 and none is created by this README
repair. A freeze may run only after native double annotation +
adjudication (κ ≥ 0.80, design §4.1 T0/T5); until then PR1 records
informational SHA-256 hashes only. The tool is
`evaluation/freeze.mjs` (`E11-FREEZE-1`): `freezeCaseSet(...)` copies
the listed files into a fresh output directory and writes
`freeze-manifest.json` there; `verifyFreeze(outputDir)` re-checks it.

```
# from the scratch repo root, only after native review:
node evaluation/freeze.mjs --input-dir evaluation/wer-corpus \
  --files scripts-en.json,scripts-hi.json,scripts-hi-latn.json,README.md \
  --out <new-empty-freeze-dir> --case-set-version <version-label> \
  --pack-version null --commit-sha <real-commit-sha>
  [--timestamp <ISO>] [--exclusions <ledger.json>]

node evaluation/freeze.mjs --verify <freeze-dir>
```

- **Inputs:** `--files` is a comma-separated list of relative paths
  resolved under `--input-dir` (`--out` also accepts `--output-dir`).
  Programmatically each file may instead be `{path, content}` or
  `{path, sourcePath}`. Paths must be relative, must not escape the
  freeze dir, must not repeat, and must not be `freeze-manifest.json`
  itself (the freezer writes that file).
- **Refuse-overwrite:** freezing into an existing **non-empty**
  output directory throws and writes nothing — a new case-set version
  means a new directory. Inputs are read and hashed before the output
  directory is touched, and files are written `wx`, so a bad input
  cannot leave a half-written freeze.
- **Manifest fields** (`freeze-manifest.json`, `schemaVersion:
  E11-FREEZE-1`): `caseSetVersion`, `packVersion`,
  `packVersionStatus`, `commitSha`, `timestamp`, `frozenAt` (same
  value as `timestamp`), `exclusions`, `exclusionsCount`, `files[]`
  (each `{path, bytes, sha256}` over the exact file bytes),
  `totalFiles`, `totalBytes`, and `manifestDigest` / `caseSetSha256`
  (the same SHA-256, over the stable sorted-key stringify of
  `{caseSetVersion, packVersion, commitSha, timestamp, exclusions,
  files}`).
- **`packVersion`:** the property is required and must be passed
  explicitly — `null` when the pack carries no version, never an
  invented label (the CLI spelling is `--pack-version null`; omitting
  it is an error). This bank carries no pack version, so it is `null`
  and the manifest records `packVersionStatus: "not_present_in_pack"`.
  Do not confuse it with the JSON `scriptBankVersion`
  (`wer-corpus-pr1-v1-2026-12-12`), which is a separate field. A
  non-null `packVersion`, if ever used, must be a non-empty string
  (`packVersionStatus: "present"`).
- **`commitSha`:** required, caller-supplied, and never invented —
  after trimming it must be 7–64 hex characters
  (`/^[0-9a-f]{7,64}$/i`); a missing or malformed value throws.
- **`caseSetVersion` / `timestamp`:** the version is a required
  non-empty label without path separators; `timestamp` is optional
  ISO (defaults to now) and is committed to the digest, so editing
  metadata after freezing breaks verification.
- **`exclusions`:** optional; normalised to `{caseId, reasonCode}`
  entries (a bare string becomes `reasonCode: "unspecified"`;
  `id`/`code`/`reason` aliases are accepted, and `languageTag`,
  `stratum`, `outcomeClass`, `detail` are carried through when
  strings). On the CLI, `--exclusions <ledger.json>` accepts a bare
  array or an object with an `exclusions` array.
- **`verifyFreeze`:** recomputes the manifest digest and every
  per-file SHA-256, and flags missing, changed (byte length or hash),
  and **added** files not listed in the manifest; a missing or
  unparseable `freeze-manifest.json` is invalid. It returns
  `{valid, errors, manifest, files}`; the CLI `--verify` prints that
  JSON and exits `1` when `valid` is false. Archive a clean verify
  before any provider run, and never re-point a run at a mutated
  freeze — any post-freeze change is a new `caseSetVersion` in a new
  directory.

## PR2 remainder (2026-12-12) — ids 021–060 appended

PR2 appended 40 scripts/language (ids `-021`…`-060`, same `WER-CORPUS-1`
schema, speaker slots `S1`–`S8` cycling on from PR1), completing the
designed 60/language bank. The PR1 tables above are the historical PR1
partial counts; full-bank counts are now **60 scripts/language,
180 total** (per language: 31 negation-bearing, 57 entity-bearing,
34 number-bearing, 12 minimal pairs, 75 entity spans, 47 number
expressions; code-switch spans: `en` 0, `hi` 32, `hi-Latn` 50).
Remainder-only (021–060, per language): 21 negation-bearing,
38 entity-bearing, 24 number-bearing, 6 new minimal pairs.
New pairs `NP07`–`NP12` per language add dizziness, swelling,
vomiting, blood_pressure, sugar, and insulin_dose to the six PR1
concepts (each pair complete, affirmed + negated). Remainder also
adds fifteen/fifty and digit-by-digit number variants, ECG/x-ray
code-switch items, and new canonical units `units`, `weeks`,
`per_minute`, `mg_dl`. Status remains
`synthetic_script_bank_full60_pending_native_review` — still text
only, no audio, no freeze, native review still required.
