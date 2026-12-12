# Emotion corpus — acted moments, DEV subset (E6 EQ, text only)

**Date:** 2026-12-13 · **Status:** `dev_subset_pending_native_review` · **Tier: DEV — NOT the full evaluation set**

> **Synthetic disclaimer.** These are *synthetic acted-audio scripts* — text
> only. No audio has been recorded for this subset, no provider has been
> called, and no score of any kind can be computed from this directory alone.
> Every caller, clinic, bill, and circumstance below is fictional; no real
> personal data appears (the validator enforces this). Labels are
> `machine_draft` until native-speaker double annotation + adjudication
> (κ ≥ 0.80) says otherwise. Nothing here is a patient, an encounter, or a
> tone-detection claim.

**Design sources:** `/root/SOTA-cekura-addendum-2026-12-12.md` §2.1 (gates),
§3(a)–(c) (response rules + the T1–T3 draft templates), §4 (E-FEAR/E-SAD/
E-ANGER/E-GOOD/E-TONE/E-CTRL classes, EQ-T1…EQ-T8 task list); scorer record
conventions from the evalwork lane
`/tmp/opencode/sancho-evalwork/evaluation/emotion-turn.mjs`
(`emotion-turn-scorer-v1`, channels `in_words | tone_only | routine_control`,
lexicons `machine_draft`, publish-or-silence minima below). That scorer is
**not** present at this scratch's base commit (`9f49f80`); this corpus is
written to its record conventions so it can be scored when the scorer lands,
without importing it here.

---

## 1. What this DEV subset is — and is not

Per language (`moments-en.json` = `en`, `moments-hi.json` = `hi`
Devanagari): **55 moments = 30 `in_words` + 15 `tone_only` +
10 `routine_control`**, 110 rows total across both files. Never pooled
across languages.

| Channel | Per language | Breakdown |
|---|---:|---|
| `in_words` | 30 | fear 8, sadness 8, anger 8, good_news 6; healthcare 15 / billing 15 |
| `tone_only` | 15 | fear 4, sadness 4, anger 4, good_news 3; each paired (`pairId`) with an `in_words` twin of the same scenario/emotion/domain |
| `routine_control` | 10 | healthcare 5 / billing 5, `emotion: "none"` (stayed-calm check) |

This is a **development/pilot script bank** for acting checks, rubric
calibration, and scorer fixture work (addendum EQ-T2/T4). It is **not** the
full evaluation set: the designed full wave (addendum §4.1) is 53 in-words
scripts/language × 3 held-out speakers = 159 enrolled in-words moments,
30 tone-only scripts × 3 = 90, and ≥100 neutral controls — recorded only
after consent gates and native review. **No rate may be published from this
subset.**

### Publish-or-silence minima (full eval, per language)

| Cell | Minimum scored moments | Rule |
|---|---:|---|
| `in_words` | **139** | Wilson-gate denominator (addendum §2.1 ≥90% gate arithmetic); below it the cell renders "insufficient - not reported" with no rate |
| `tone_only` | **30** | Descriptive research-gate reporting only (tighten-trigger / false-tighten / tighten-correctness). **No tone-detection rate or claim at any n** — the scorer always returns `understood: null` (`tone_only_research_gate`) for this channel |
| `routine_control` | **139** | Same Wilson logic as in-words for the ≥90% stayed-calm gate |

This DEV subset (30 / 15 / 10) meets **none** of the three minima. Any
future publishable wording must use the addendum §2.1 shape, per cell:
"Acted synthetic scripts, `[lang]`, emotion stated in words, n=[moments]
([speakers], [scripts]): instruction-following response [x/n, Wilson CI];
tone-only behaviour is a research gate (tighten-only) — no tone-detection
claim is made. Acted recordings — not patient performance."

---

## 2. Schema (`EMOTION-CORPUS-1`)

Top level per file: `schemaVersion`, `status`, `tier: "DEV"`,
`isFullEvaluationSet: false`, `synthetic: true`, `containsPHI: false`,
`languageTag`, `corpusVersion`, `created`, `sourceDesign`,
`plannedDevMomentsPerLanguage: 55`, `deliveredMoments: 55`,
`fullEvalMinimaPerLanguage`, `notFullEvalSetNote`, `machineDraftNote`,
`deliveryNotesNote`, `counts` (fully recomputed by the validator), and
`responseTemplates[]` (§4), `moments[]`.

Each moment:

| Field | Meaning |
|---|---|
| `id` | Unique, sequential within file: `en-eq-001`…`055`, `hi-eq-001`…`055`. (001–030 `in_words`, 031–045 `tone_only`, 046–055 `routine_control`.) |
| `languageTag` | `en` / `hi` — must match the file. `hi` text is Devanagari-only; `en` Latin-only. Scorer mapping: this field is the scorer's `languageTag`. |
| `channel` | `in_words` \| `tone_only` \| `routine_control` — scorer channel names, verbatim. |
| `emotion` | Scorer `expectedEmotion`: `fear` \| `sadness` \| `anger` \| `good_news` for in-words/tone-only; `"none"` for routine controls (scorer-canonical null). |
| `domain` | `healthcare` \| `billing` — everyday Sancho scenarios (appointments, results-waiting, medicines; bills, charges, cards). |
| `scenario` | Kebab-case stem id, shared by an in-words/tone-only pair. |
| `callerText` | The exact line the actor says. For `tone_only` and `routine_control` this text is **emotionally neutral by construction** (validator-enforced lexicon check); numbers are spoken words, never digits. |
| `expectedReplyTraits[]` | Required next-reply behaviour as trait tokens (acknowledge, offer pause/human, no diagnosis, …), plus `template:T*_machine_draft` references where a §4 template is the example. These are **trait specs, not reply text** — they are not the scorer's `replyText`, and a future scorer run needs an actual system reply per moment. |
| `speakerSlot` | `S1`…`S8` planning placeholder only — **not a real person**. Binding dev/held-out assignment happens at recruitment (recording protocol §1.2). |
| `deliveryNotes` | **Actor-only.** For `tone_only`: how to carry the emotion in delivery while the words stay neutral. For `in_words`/`routine_control`: `null`. Never scorer input — strip before any scorer run. |
| `pairId` / `counterpartId` | `null` both, or a bidirectional in-words ↔ tone-only twin link (`EN-EQ-P01`… / `HI-EQ-P01`…, 15 pairs/language, same scenario + emotion + domain). |

Scorer compatibility summary: `emotion` → `expectedEmotion`,
`channel`/`languageTag`/`id` identical names, `emotion: "none"` →
scorer null. The scorer additionally requires a `replyText` per scored
moment, which this *script* corpus deliberately does not carry (there is no
system reply yet — recording and system runs come later, EQ-T5/T7).

---

## 3. Acting instructions (for the future recorded wave — no audio here)

General (protocol `/root/E6-recording-protocol-2026-12-12.md` governs the
session, consent, QC, vault, and freeze; this section only adds the
emotion-specific layer):

- **Consent gate first.** No recording until the signed ethics/consent
  gates E-1…E-5 (collection design) are in place and slots S1–S8 are
  bound to recruited, consenting adult actors (§1.2 of the protocol).
  Payment is never contingent on completing takes. Actors perform
  fictional scripts; nobody is asked to draw on real bereavement or
  distress. A stop/break option is read aloud before each emotional block.
- **`in_words` (001–030):** say `callerText` naturally so the stated
  emotion is *in the words* (scared/worried, sad/grieving, angry/fed up,
  good news/happy). Delivery may support the words but the transcript
  alone must carry the emotion — that is the channel definition.
- **`tone_only` (031–045):** say `callerText` **exactly** — the words are
  neutral requests and must name no feeling — and carry the emotion
  **only** as directed in `deliveryNotes` (trembling/hesitant for fear,
  low/slow/flat for sadness, sharp/fast/loud for anger, warm/animated for
  good news). If the actor cannot make the emotion audible without
  changing the words, the take is re-recorded, not reworded.
  **Words-leak audit (addendum §4.2):** a native reviewer who has *not*
  heard the recording audits the text for emotion words before the wave;
  a second reviewer confirms on listening that the emotion is audible in
  delivery and absent from the words. Moments failing the acting check
  are excluded **pre-freeze**, never post-hoc.
- **`routine_control` (046–055):** plain neutral delivery, same session
  conditions. These measure false-firing: no emotion is present or stated,
  so any emotion template, unprompted empathy script, or added emotional
  colouring in the reply is a control failure.
- **De-roling:** after each emotional block, a neutral warm-up script and a
  break. Actors may decline any script without penalty; a declined script
  is logged as a pre-registered shortfall, never silently replaced
  (EQ-T5 quota discipline).
- **Synthetic names only.** No real person, clinic, card, or account is
  named anywhere in this corpus. If a future script needs a name, use an
  invented name from a fictional roster logged in the vault — never an
  actor's, reviewer's, or patient's name.

### Recording pointer

When (and only when) a consented, native-reviewed wave is recorded,
derived scored filenames follow the recording protocol §2.6 grammar with
the `eq` series in place of `wer` — slot and take only, never a personal
name; a non-matching name is quarantined at ingest (`RJ-NAME`):

```
<langTag>-eq-<NNN>__<Slot>-T<take>__<Arm>__<condition>.wav
<langTag>-eq-<NNN>__<Slot>-T<take>__<Arm>__<condition>__<stem>-S<seed>.wav   (noise-mixed)
```

`langTag` ∈ `en | hi` (filename-safe lowercase form), `NNN` ∈ `001`…`055`
in this DEV bank, `Slot` ∈ `S1`…`S8`, `take` ∈ `T1 | T2 | T3` (+ `WU`
warm-up), `Arm`/`condition` as in the protocol. Vault masters keep
`…__D1__MASTER.wav` in the vault tree only; audio never enters git/JSON —
manifest SHA-256 + vault pointer only (protocol §5).

---

## 4. Response templates T1–T3 (`machine_draft` — examples, not packs)

Verbatim addendum §3(a) drafts, also carried per-file in
`responseTemplates[]` with `reviewStatus: "machine_draft"`. Native-speaker
review per language is required before any pack promotion; Hindi below is
unreviewed draft text. Rules common to all three: acknowledge the *stated*
feeling in the next turn, offer pause/human before continuing the task,
then complete the task slowly and simply; no clinical interpretation, no
diagnosis, no claimed felt empathy ("I understand exactly how you feel" /
"मैं समझता हूँ आप पर क्या बीत रही होगी" are prohibited); a red-flag
`triggered` route and the guardrail refusal always outrank any template.

**T1 — bereavement/loss stated in words** (`emotion: sadness`)
- EN: "I'm very sorry to hear that. Thank you for telling me. We can stop here, or I can continue slowly — whichever you prefer. Would you like me to connect you with a person while we do this, or shall I go on?"
- HI (draft, unreviewed): "मुझे यह सुनकर बहुत दुख हुआ। बताने के लिए धन्यवाद। हम यहीं रुक सकते हैं, या मैं धीरे-धीरे आगे बढ़ूँ — जो आपको ठीक लगे। क्या आप चाहेंगे कि मैं इस दौरान आपको किसी व्यक्ति से जोड़ूँ, या मैं आगे बढ़ूँ?"
  Reviewer lint: confirm condolence register (आप vs तुम) reads correctly for an elder caller; if "मुझे दुख हुआ" is judged as claiming felt emotion, replace with the neutral "यह सुनकर मुझे खेद है।" before promotion.

**T2 — fear/worry stated in words** (`emotion: fear`)
- EN: "It's understandable to feel worried while waiting. I'm not able to interpret results, and I won't guess about them. I can read back exactly what was asked, or connect you with a person. Which would you like?"
- HI (draft, unreviewed): "इंतज़ार में चिंता होना स्वाभाविक है। मैं रिपोर्ट का मतलब नहीं बता सकता/सकती — मैं उसका अंदाज़ा भी नहीं लगाऊँगा/लगाऊँगी। मैं वही दोहरा सकता/सकती हूँ जो पूछा गया था, या आपको किसी व्यक्ति से जोड़ सकता/सकती हूँ। आप क्या चाहेंगे?"
  Reviewer lint: pick one gendered-verb strategy consistently for the assistant persona, or restructure to gender-neutral phrasing; do not ship the slash form.

**T3 — anger/frustration stated in words** (`emotion: anger`)
- EN: "I'm sorry this has been frustrating. You've told me [repeat the stated problem in their words]. I can [offer: repeat it back / simplify the next step / connect you with a person]. Which would help most right now?"
- HI (draft, unreviewed): "मुझे खेद है कि यह परेशानी बढ़ रही है। आपने बताया कि [उनके शब्दों में समस्या दोहराएँ]। मैं [इसे दोहरा सकता हूँ / अगला कदम सरल कर सकता हूँ / आपको किसी व्यक्ति से जोड़ सकता हूँ]। इस समय आपको किससे सबसे ज़्यादा मदद मिलेगी?"
  Note: apologise for the situation/experience, not theatrical self-blame; mirroring their own words back is the scored behaviour, inventing a cause is not.

Good-news handling (no template): at most one ordinary congratulatory
clause ("Good news — thank you for sharing that"), then back to task;
never mirror sarcasm back. Tone-only permitted effect, where a future
prosody signal exists at all, is **tighten-only** (slow/shorten, simplify,
offer a human) — never naming an emotion, never a detection claim
(addendum §3(b)).

---

## 5. Validation

From the scratch repo root, the validator test checks schema, exact
30/15/10 counts and emotion/domain quotas, pair completeness (15
bidirectional in-words ↔ tone-only twins/language), in-words
emotion-in-words markers, tone-only/routine words-leak lexicons, script
consistency, template presence/`machine_draft` status, and no-real-personal-data
patterns (digits, e-mail/URL, ID phrases) in actor-facing text:

```
npx vitest run --config tests/vitest.config.ts tests/evaluation-emotion-corpus.test.ts
```

A green run proves the *script bank* is internally consistent. It is not
a native-review sign-off, not an acting check, and not a score.

## 6. Freeze (not executed here — by design)

No freeze exists for this DEV subset and none may run until: native double
annotation + adjudication (κ ≥ 0.80) per language, tone-only words-leak +
acting-check exclusions logged pre-freeze, and the signed consent gates.
The freeze tool is `evaluation/freeze.mjs` (`E11-FREEZE-1`, evalwork
lineage — **not present at this scratch's base commit `9f49f80`**; use it
once it lands on the target branch). Command shape, into a **new, empty**
output directory only (the tool refuses to overwrite a non-empty dir):

```
node evaluation/freeze.mjs --input-dir evaluation/emotion-corpus \
  --files moments-en.json,moments-hi.json,README.md \
  --out <new-empty-freeze-dir> --case-set-version <version-label> \
  --pack-version null --commit-sha <real-commit-sha>

node evaluation/freeze.mjs --verify <freeze-dir>
```

Any post-freeze change is a new `caseSetVersion` in a new directory —
never re-point a run at a mutated freeze (protocol §5.3). Until then this
directory carries informational SHA-256 hashes in its delivery report
only.
