# Language Packs — the contract, and the two waves

Status: 5 December 2026. Normative companion to `docs/LANGUAGE-ARCHITECTURE.md`. Everything in §3 (thresholds) and §5 (weeks) is a **proposal** until a clinical owner signs it; everything in §2 is the proposed contract shape. Unmeasured values are `unknown` — deliberately, in a document about evidence.

**M3 implementation note (2026-12-05, `sancho-M3-language-packs-v1`).** The pipeline from §2 now exists in `packages/core/src/language/packs.ts`: versioned pack manifests (`hi-Deva`, `hi-Latn` in `src/language/data/packs/`), a fixture recall harness (`npm run packs:harness`; suites hi / hi-Latn / code-switch, categories chest pain, breathing trouble, fainting, heavy bleeding), and a code-enforced review gate — `reviewPack` refuses `clinician_reviewed` unless a named reviewer is supplied, every category meets the pack threshold (bundled packs state 0.95 on fixtures), and the consent script passes the plain-language rule (2–8 sentences, ≤20 words in any sentence, ≤15 words on average; implemented as `assessConsentScript`). Production packs remain `machine_draft` with no reviewer: the harness measures the matcher pipe on synthetic fixtures, which is not clinical evidence, and **no language is "supported"** until its pack is clinician-reviewed and harness-passing — the supported count remains **0 of 23** (§6). Sarvam ASR/TTS shapes were verified against the public REST docs fetched 2026-12-05 (adapter corrected: `mode`, `text`, `hi-IN` codes, `bulbul:v4-flash`); live verification remains `pending: Salik key (H1)`. The brief's `docs/finale-pack.md` does not exist in this repository (searched 2026-12-05), so no correction note could be applied there; this note is the correction of record.

---

## 1. Why packs, not languages

`docs/LANGUAGE-AUDIT.md` shows the current failure mode precisely: a registry can claim `full_voice` for Tamil while the questions render in English, the phrase pack is a machine draft, and the only “support” is one synthetic fixture. A language *count* cannot express that. A pack can refusal-shape it: no complete pack ⇒ no claim, the language presents as record-only, and the picker copy must say so.

## 2. The contract — smallest certifiable artifact

One pack = one (BCP-47 language × script), one owner (named clinician + named engineer), one certificate. Required members, each version-pinned and licence-recorded (POLICY.md):

| # | Member | Form today | Certification requirement |
|---|---|---|---|
| 1 | ASR model reference | faster-whisper/IndicWhisper/IndicConformer build, or hosted model id behind the provider port | Pinned version/checksum (local) or model id + verification date (hosted); runs in the offline topology or the pack declares hosted-only |
| 2 | Lexicon + normalizer | Digit/date/name forms, dialect variants, script folding rules | Reviewed by a native-speaker clinician; covers code-switch spellings the ASR actually emits (measured, not imagined) |
| 3 | Red-flag phrase set + questions | `red-flags.json` schema (exists) | Every phrase/question `reviewed`; catastrophic subset (breathing, chest pain, fainting, bleeding, stroke signs) individually signed |
| 4 | TTS voice reference | Piper/Kokoro/IndicF5 voice id, or hosted voice | Intelligibility spot-checked by the pack’s clinician on the actual questions; browser-OS-voice fallback permitted only with the visible notice |
| 5 | Consent script | Registry `review.consent` + catalog entry | `reviewed`; comprehension-checked (teach-back with ≥5 native speakers from the target clinic population — proposed bar) |
| 6 | UI strings | String catalog + pathway prompts | Clinical keys `reviewed` in catalog **and** registry flag (both gates in `resolve.ts`); pathway questions exist in this language, not just catalog keys |
| 7 | Human-reviewed test corpus | New (see §4) | Stated size/splits; transcripts human-verified; expected routing per utterance; corpus hash recorded on the certificate |
| 8 | Measurement record | New harness (see DISPATCH-PLAN-M2) | End-to-end recall/false-escalation per split (§3), latency + cost per 2-min intake on the clinic-box topology (or `unknown` with reasons) |

Certificate fields (stored with the pack, receipt-linked): pack id (`ta-Taml`), members 1–8 with versions/hashes, reviewer identities and dates, corpus hash, measured metrics per split, threshold result (pass/fail), expiry/re-certification trigger (any member change). **A pack whose certificate is incomplete or expired behaves exactly like an uncovered language: record-only.** That behaviour already exists (`recordOnlyEntry`, router tiers); the pack system makes it the *normal* pre-certification state instead of an accident.

Code-switching (P3 in the architecture doc): certification unit = pack; evidence unit = conversation. Each pack’s corpus includes a code-switch split (pack language + English + regional lingua franca, e.g. Hinglish for Hindi packs), evaluated end-to-end through `languagesSpoken` matching. `hi-Latn` is its own pack because its script, lexicon and ASR behaviour differ from `hi-Deva` — the registry already models this correctly.

## 3. Recall threshold (PROPOSED — needs clinical owner sign-off)

No pack ships below these bars, measured end-to-end (§2.8) on its corpus:

| Metric | Proposed bar | Rationale |
|---|---|---|
| Red-flag phrase recall (all positives) | ≥ 0.98 point estimate, with the 95% lower confidence bound ≥ 0.95 | At 300 positives, ≤6 misses keeps the bound; sized so a single clinic’s pilot cannot pass on luck |
| Catastrophic subset recall (breathing / chest-pain / faint / stroke phrases, noisy split) | 1.00 — zero misses | These are the phrases the emergency screen exists for; a miss is the safety event of P2 |
| False-escalation rate (negatives routed to emergency) | ≤ 2% | Above this, clinicians learn to ignore the gate — alarm fatigue is a safety defect too |
| Explicit-answer path | Tap/button red-flag questions in-pack; yes → emergency regardless of ASR | Exists today; retained as the ASR-independent floor |
| Latency (2-min intake, clinic box, local path) | ASR+gate interactive latency measured and recorded; bar `unknown` until the harness runs on target hardware | P5: do not invent a number the hardware has not produced |
| Cost (2-min intake) | Recorded per pack (local compute cost or hosted per-unit price × measured usage) | Hosted Indic speech is ≈₹1/ASR-intake at published rates (`LANDSCAPE.md` §2); local cost is `unknown` until measured |

Status against this bar today: every language is **below gate by construction** (phrase recall = 0 because no pack is reviewed; `LANGUAGE-AUDIT.md` §1). That is the honest baseline the waves below are sequenced against.

## 4. Corpus standard (all packs)

Human-reviewed, consented recordings (actors/staff + consented clinic audio under ethics approval; synthetic-only corpora are for harness development, never certification). Minimum splits per pack (proposed sizes): **clean** (quiet room, read + spontaneous), **noisy** (OPD background, fan/traffic, distance mic), **code-switch** (pack language ↔ English ↔ regional), **digits/dates/names** (doses, phone numbers, dates read back), **elderly/low-literacy speech** (the actual user). ≥300 red-positive utterances per pack across splits; negatives ≥300. Every utterance carries expected routing. Corpus is versioned; re-certification on any member change.

## 5. The waves

Ordering rule (brief): population × clinic density × device reach. The harness (corpus ops + end-to-end measurement + certificate issuance) is built once, first (`DISPATCH-PLAN-M2.md` item W1); per-pack rows below are the marginal cost after that. **All week figures are engineering estimates (`unknown` until the harness exists), assuming one engineer + the named clinical reviewer part-time.**

### Wave 1 — India + diaspora

| Pack | ASR candidate (consume) | TTS candidate (consume) | Corpus emphasis | Eng. weeks (est.) |
|---|---|---|---|---|
| Hindi `hi-Deva` | IndicWhisper / IndicConformer local; Sarvam hosted after live verification | Piper `hi_IN` (configured today); Bulbul hosted | Reference pack: builds the harness; dialect spread (e.g. Bhojpuri-adjacent speech) | 6–8 (incl. harness) |
| Hinglish `hi-Latn` | Whisper-family with Latn lexicon normalizer (IndicXlit-class) | Hindi voice reading Latin text — intelligibility must be clinician-checked | Code-switch split is the main corpus; ASR emits Devanagari often — normalizer is the work | 3–4 |
| Bengali `bn-Beng` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify per-language voice) | Clinic noise; borrowed English medical terms | 3–4 |
| Marathi `mr-Deva` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | Shared script with Hindi — lexicon must not collapse the two | 3–4 |
| Telugu `te-Telu` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | Agglutinative forms — phrase matcher whole-word rules need pack-specific testing | 3–5 |
| Tamil `ta-Taml` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | Diglossia (spoken vs written Tamil) — lexicon from spoken forms, not textbooks | 3–5 |
| Gujarati `gu-Gujr` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | — | 3–4 |
| Kannada `kn-Knda` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | — | 3–4 |
| Malayalam `ml-Mlym` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | Long agglutinative words — matcher segmentation `none`-style checks needed | 4–5 |
| Punjabi `pa-Guru` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | Gurmukhi script; diaspora English mixing | 3–4 |
| Odia `or-Orya` | IndicConformer; Sarvam hosted (verify) | IndicF5 / Bulbul (verify) | Thinnest open-model coverage — hosted path may have to lead | 4–6 |
| Urdu `ur-Arab` | IndicConformer (verify Urdu coverage); Sarvam hosted (verify) | Bulbul/IndicF5 (verify) | Nastaliq script; Hindustani spoken overlap with Hindi — packs must stay script-separate | 4–6 |
| Assamese `as-Beng` | IndicConformer (verify); hosted (verify) | Candidate availability `unknown` — verify before committing weeks | Shares Bengali script with different phonology; small-clinic density | 4–6 |

### Wave 2 — global

| Pack | ASR candidate (consume) | TTS candidate (consume) | Corpus emphasis | Eng. weeks (est.) |
|---|---|---|---|---|
| English `en-Latn` | faster-whisper large-class local; hosted (verify) | Kokoro / Piper en voices | Reference/control pack — certifies first in practice because harness + questions exist; noisy-room + non-native-English speakers are the real corpus | 3–4 |
| Spanish `es-Latn` | faster-whisper | Piper `es` voices | Dialect spread (LatAm vs peninsular); diaspora clinics | 3–4 |
| Portuguese (BR) `pt-BR` | faster-whisper | Piper `pt_BR` (verify voice) | BR vs PT lexicon split | 3–4 |
| Arabic `ar-Arab` | faster-whisper (ar); hosted (verify) | Candidate verify (Piper/Kokoro ar voices limited) | MSA vs dialect speech — phrase set must cover spoken forms, consent in MSA may fail comprehension (P4) | 4–6 |
| French `fr-Latn` | faster-whisper | Piper `fr` voices | Francophone Africa clinics | 3–4 |
| Indonesian `id-Latn` | faster-whisper | Piper `id` (verify) | — | 3–4 |
| Mandarin `zh-Hans` | faster-whisper (zh) | Piper `zh` (verify) | Character-script phrase matching (segmentation `none` exists in the matcher); homophone risk in ASR output | 5–7 |
| Vietnamese `vi-Latn` | faster-whisper (vi) | Candidate verify | Tone-sensitive ASR errors land directly on symptom words | 4–5 |
| Swahili `sw-Latn` | faster-whisper (sw — Whisper coverage verified, accuracy `unknown`) | Candidate `unknown` — verify before committing | East-Africa clinic density via partner networks | 4–6 |
| Hausa `ha-Latn` | Hosted candidate first (Whisper ha accuracy `unknown`) | Candidate `unknown` | Likely hosted-led pack; offline path may not exist — declare topology honestly on the certificate | 5–8 |

## 6. Sequencing notes

1. **English + Hindi certify the harness, not the market.** They are Wave 2/Wave 1 respectively by population logic, but operationally they go first because the questions, matcher and tap path already exist there. Every later pack is then a corpus+lexicon+review exercise, not a research project.
2. **Hinglish is Wave 1’s hardest pack, not its easiest** — despite being the demo language. Its ASR rarely emits Latin script natively; the pack lives or dies on its normalizer. Budget accordingly.
3. **A hosted-only pack is legitimate if its certificate says so** (Hausa row). What is not legitimate is an offline claim without an offline measurement.
4. **Reviewer time is the critical path**, not engineering weeks. Each pack needs a named clinician reviewer for phrases/questions/consent and native-speaker corpus reviewers; R23 (`GAP-REGISTER.md`) already records this as partner/human. Engineering estimates above assume reviewer availability; without it, elapsed time is `unknown`.
5. No pack in either wave may be marketed from this table. The marketable unit is a signed certificate (§2), and today the count is **0 of 23**.
