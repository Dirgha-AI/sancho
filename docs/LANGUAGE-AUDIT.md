# Sancho language audit — claims vs evidence

Status: 5 December 2026, read from `sancho/main` at `f0cdd2c` plus the M2 changes in this commit.
Rule for this document (M2 brief): no claim stronger than the evidence beside it; an unmeasured number is `unknown`.

**Verdict definitions used here**
- **verified** — a live ASR path exists, the red-flag pack for that language is clinician-reviewed, and recall is measured on a human-reviewed corpus.
- **fixture-only** — demo fixtures and/or translated strings exist, but no live path is measured and/or the clinical pack is unreviewed.
- **claimed-but-absent** — marketing/docs/picker offer the language, but no usable live path or string catalog exists for it.

No language in this repository is **verified** today. That is the headline, and every section below is evidence for it.

---

## 1. The most important sentence

**If a patient speaks a language the red-flag phrase set does not reviewed-cover, or speaks a red-flag phrase in any language today, the spoken words never trigger the emergency screen: the bundled phrase lists are all `machine_draft`, so `reviewedPhraseListsFor` returns an empty set, `evaluateRedFlags` returns `unclear`, and the case goes to a clinician as `clinician_review_unclear` with the emergency signal, if spoken, lost. The tap path still works — an explicit tap “yes” on a red-flag question triggers `tel:112` — but a patient who cannot read the questions is exactly the patient who cannot tap accurately.**

Evidence, in one chain:
- `packages/core/src/redflags/data/red-flags.json:14,27,35,41,47,53,59,65,71` — every question and every phrase list is `"review": "machine_draft"`.
- `packages/core/src/redflags/pack.ts` (`reviewedPhraseListsFor`) — unreviewed lists are never returned.
- `packages/core/src/redflags/evaluate.ts:56,68` — transcript phrases are matched only against reviewed lists; `negative_by_explicit_answer` requires `isLanguageReviewed(...)`, which is false for every bundled language.
- `packages/core/src/redflags/route.ts:26-30` — `unclear`/`not_screened`/anything unexpected routes to `clinician_review_unclear`, never to reassurance. This fail-closed routing is correct and is not the defect; the defect is that *spoken* evidence can never escalate until a clinician reviews a pack.
- `infra/voice/agent/sancho_voice/gate.py:85-87` — `REVIEWED_PACK = False`, with the in-code reason: “The bundled phrases and questions are machine drafts. Keep this false until a qualified clinician reviews the pack; never upgrade its review status in code.”
- `apps/web/src/intake/machine.ts:8` — the web intake machine evaluates transcripts against `bundledRedFlagPack`, so the same empty reviewed set applies in the PWA.

This is by design (see `docs/GAP-REGISTER.md` R23: “tap path safe; spoken escalation gated”), but it means **spoken red-flag recall per language is currently 0 by construction** — not measured-low, exactly zero for the phrase path. Any document that implies spoken emergency detection works today in any language is wrong.

Fail-closed, but not silent-success: an uncovered-language patient keeps an audio recording (where consent allows), the case is never marked safe, and a human clinician receives it as unclear. In the LiveKit lane there is an additional honesty defect: the language is silently relabelled (see §4.3).

---

## 2. Every language claim, quoted

| # | Claim (quoted) | File : line |
|---|---|---|
| C1 | “a calm spoken conversation in Hindi, Hinglish, English, Tamil, or Arabic” | `README.md:5` |
| C2 | “Five large tap choices or voice capture in the patient's language” | `README.md:21` |
| C3 | “Guided intake (Hindi / Hinglish / English)” | `README.md:38` |
| C4 | “multi-language clinical catalogs” (`packages/core` role) | `README.md:67` |
| C5 | “Multi-language intake PWA” (Phase 1 · Complete) | `README.md:79` |
| C6 | “Independent medical sign-off on Hindi, Hinglish, and English spoken red-flag phrase lists (`REVIEWED_PACK`) to enable live spoken voice escalation alongside the deterministic tap path” (Phase 2, pending) | `README.md:80` |
| C7 | “turns intake into a structured spoken conversation in the patient's language” | `SUBMISSION.md:15` |
| C8 | `Patient (Hindi / Hinglish / EN)` (diagram) | `SUBMISSION.md:27` |
| C9 | “Switch to Hindi/Hinglish and test explicit per-permission toggles” | `SUBMISSION.md:55` |
| C10 | “Independent clinician review of Hindi, Hinglish, and English spoken red-flag phrase packs (`REVIEWED_PACK`) to unlock live voice emergency routing alongside tap mode” (Phase 2, pending) | `SUBMISSION.md:67` |
| C11 | “PWA intake, 5 languages, offline queue — built” | `docs/ARCHITECTURE.md:208` |
| C12 | Picker offers every registry entry with a capability label (“Speak & listen by voice”, “Text & tap buttons”, …), plus “My language is not listed (voice recording)” | `apps/web/src/intake/LanguagePicker.tsx:6-39,45-63,125-131` |
| C13 | “You can speak in Hindi, Hinglish, or English” (pathway hint) | `apps/web/src/intake/pathways.ts:88` |
| C14 | English subtitles over Hindi/Hinglish audio; Hindi/Hinglish demo dialogue | `research/demo-storyboard.md:3,27,29` |
| C15 | Registry tiers: `en,hi,ta = full_voice`; `hi-Latn = voice_no_tts`; `ar = transcribe_only`; `fr,es = text_only` | `packages/core/src/language/data/languages.json` (all entries) |
| C16 | “A screen must render entirely in the active language” + catalogs `strings/{en,hi,ta,ar}.json` | `AGENTS.md` §Internationalisation |

C6/C10 are honest: they state clinician sign-off is pending. C3/C8/C9/C13 are narrow and match the pathway/demo reality (English/Hindi). C1, C2, C5 and C11 overclaim, for reasons in §3–§4. C11’s “5 languages” matches the 4 string catalogs + Hinglish sharing the Hindi catalog, but “built” is not defensible for Tamil/Arabic as §3 shows.

Corrections made in this commit (M2 Part A item 4): `README.md:5` and `docs/ARCHITECTURE.md:208` are corrected to the evidence in §3. C2 is left as a product goal statement about tap/voice capture mechanics, but §3 records that “the patient's language” today resolves to English questions for every language except Hindi.

---

## 3. What actually exists, per language

Provider reality (all languages): the default runtime is **demo fixtures** (`apps/api/src/providers/factory.ts:60-69`, `apps/web/src/intake/transcribe.ts` sends `fixtureId: "demo-asr"` unless `VITE_DEMO_MODE=false`). Live modes exist as adapters: Sarvam (`apps/api/src/providers/sarvam.ts` — header comment at lines 4–8: “UNVERIFIED… not checked against Sarvam's API reference”), Whisper HTTP (`apps/api/src/providers/whisper-http.ts` — contract bug fixed in this commit, see §6), Smallest TTS only (`apps/api/src/providers/smallest.ts`), and the local faster-whisper/Piper sidecar (`infra/voice/speech/app.py:18-24`, defaults `STT_MODEL=small`, `STT_LANGUAGE=hi`, single Piper voice `hi_IN-pratham-medium`). **No live path has a measured WER or red-flag recall on clinic audio; `evaluation/metrics.mjs:154-162` itself reports red-flag sensitivity, WER and latency as `not_available`.**

String reality: catalogs exist only for `en,hi,ta,ar` (175 keys each). Clinical entries (8 keys: consent/red-flag/medicine text) are `reviewed = 0` in every catalog — `machine_draft` except `medicine.intro`, which is `missing`/empty in `hi,ta,ar`. Registry review flags are `machine_draft` (or `missing`) for **every** language (`languages.json`), so the clinical double gate in `apps/web/src/i18n/resolve.ts:76-99` (catalog entry reviewed **and** registry flag reviewed) never passes: clinical catalog text resolves to `""` with `notReviewed: true` for all languages. The screens patients actually answer are pathway questions (`apps/web/src/intake/pathways.ts`), which are **English/Hindi only** (`BilingualText = {en, hi}`, line 4; `pickLangText` line 430–432 returns English for every non-Hindi tag) — and `QuestionView.tsx:169` suppresses the not-reviewed notice when a pathway question exists, so a Tamil patient sees English questions with no notice.

Fixture reality (demo mode, `fixtures/api/`): ASR — `en,hi,hi-Latn,ta,ar` (1–2 synthetic samples each, no `fr/es`); translate — `en,hi,ta`; TTS — `en,hi,ta` (all outputs the base64 for the literal string `SYNTHETIC`); LID/OCR — 7 tags including `fr,es` (identity fixtures: the fixture *is* the answer); extract — `en,hi,hi-Latn,ta,ar`. A fixture is not support.

Registry/router reality (`apps/api/src/providers/router.ts:11-19`): ASR requires tier `full_voice|voice_no_tts|transcribe_only`; translate and TTS require `full_voice`; therefore `hi-Latn` (translate/TTS refused), `ar` (translate/TTS refused) and `fr/es` (ASR/translate/TTS all refused) cannot complete a spoken conversation through the API even in demo mode. An unknown tag resolves to a `record_only` entry (`registry.ts` `recordOnlyEntry`) and is refused by ASR/translate/TTS — audio is recorded, nothing is transcribed.

| Language | ASR live | ASR demo | Strings/UI | TTS | Red-flag pack | Verdict |
|---|---|---|---|---|---|---|
| English (`en`) | Sarvam/Whisper adapters exist, unverified + contract fixed this commit; no measurement | 1 fixture | Catalog complete (175); pathways English | Browser voice + Smallest/Sarvam adapters; fixture audio is `SYNTHETIC` | 2 phrases, `machine_draft` | **fixture-only** |
| Hindi (`hi`) | Local sidecar default (`hi`, Piper `hi_IN`); Sarvam unverified; no clinic-audio measurement | 1 fixture | Catalog complete; pathways Hindi | Sidecar Piper Hindi voice is the only configured local voice | 2 phrases, `machine_draft` | **fixture-only** |
| Hinglish (`hi-Latn`) | Sidecar accepts `hi`; Whisper has no `hi-Latn` (adapter sends `hi`) | 1 fixture (contains a red-flag phrase) | No catalog; shares Hindi strings; pathways note it (C13) | Registry `voice_no_tts`; browser TTS forced to `hi-IN` (`tts.ts:14`) | 2 phrases, `machine_draft` | **fixture-only** |
| Tamil (`ta`) | Adapters accept the tag; sidecar would need a Tamil model/voice not configured; unmeasured | 1 ASR + 1 translate fixture | Catalog exists (175), clinical entries unreviewed; **pathway questions render in English** | `resolveSpeechLocale → ta-IN` browser voice if the OS has one; fixture audio `SYNTHETIC` | 2 phrases, `machine_draft` | **claimed-but-absent** for a spoken conversation (C1); fixture-only as a UI string set |
| Arabic (`ar`, RTL) | Adapters accept the tag (`transcribe_only`); unmeasured | 1 ASR fixture; no translate/TTS fixture | Catalog exists (175), `medicine.intro` missing; **pathway questions render in English** | Registry tier refuses TTS; browser `ar-SA` only if OS voice exists | 2 phrases, `machine_draft` | **claimed-but-absent** for a spoken conversation (C1); fixture-only as a UI string set |
| French (`fr`) | ASR refused by tier router; no fixture | LID/OCR identity fixtures only | **No catalog**; picker still offers it as “Text & tap buttons” (`LanguagePicker.tsx:28-32`) | Refused by tier | 2 phrases, `machine_draft` | **claimed-but-absent** |
| Spanish (`es`) | ASR refused by tier router; no fixture | LID/OCR identity fixtures only | **No catalog**; picker still offers it | Refused by tier (Smallest TTS maps `es`, but the router refuses `text_only` for TTS) | 2 phrases, `machine_draft` | **claimed-but-absent** |
| Any other language | Refused: `unsupported_language`; audio recorded only | — | English fallback (non-clinical) / blank clinical | None | No phrase list; evaluation returns `unclear` | **record-only by design** — except §4.3 |

Code-switching: partially anticipated. `evaluateRedFlags` accepts `languagesSpoken` and always also matches English (`evaluate.ts:54-58`; Python twin `redflags.py:238-240`), and the Hinglish fixture mixes scripts. But because no list is reviewed, code-switched spoken recall is also zero today. `hi-Latn` as a first-class tag is the one genuinely code-switch-aware piece of the current design.

Pre-generated prompt audio: `PROMPT_AUDIO` is an empty set (`promptManifest.ts:9`) — every spoken prompt falls back to on-device browser TTS. “Clinically reviewed recordings” (C16/design D6) exist for **no** language.

---

## 4. Defects found while auditing (each with its file)

1. **Spoken red flags can never escalate** — §1 chain. By design until clinician review (R23), but every spoken-language claim must be read with this attached.
2. **Tamil/Arabic/French/Spanish patients get English questions.** Pathways are `{en,hi}` only (`pathways.ts:4,430-432`); the picker offers `ta,ar,fr,es` (C12); for `fr/es` there is not even a string catalog, so non-clinical text falls back to English (`resolve.ts:64-72`) and clinical text to blank.
3. **The LiveKit voice lane silently relabels languages as Hinglish.** `apps/web/src/voice/VoiceIntake.tsx:47-51` coerces any tag outside `{hi,hi-Latn,en}` to `hi-Latn`; `infra/voice/agent/sancho_voice/main.py:25,37-38` does the same server-side; `apps/api/src/routes/voice.ts:21,122-124` defines the same 3-language set (`languageSupported` is exported but never called). A Tamil patient’s case record, STT language and gate language all say Hinglish. The tap/record lane (§3, record-only) is more honest than the voice lane.
4. **Live Whisper ASR could never succeed.** `whisper-http.ts` demanded a `transcript` field; OpenAI Whisper and Sancho’s own faster-whisper sidecar both return `text` (`infra/voice/speech/app.py:73`). Fixed in this commit (§6). Until today the only ASR that ever returned a transcript was the demo fixture provider.
5. **Sarvam adapter is unverified by its own header** (`sarvam.ts:4-8`): endpoint paths, model names (`saaras:v4`, `bulbul:v4`) and response fields were taken from a design document, not Sarvam’s API reference. Treat every Sarvam claim as `unknown` until a live call is made against the real docs (`docs/LANDSCAPE.md` records the public pricing surface).
6. **Emergency chat shortcuts cover only {en, hi, hi-Latn, ar-phrase}.** The demo chat provider (`demo.ts:218`) and the live Nemotron provider (`nemotron.ts:20-21`) hard-code emergency regexes over English/Hindi/Hinglish plus one Arabic phrase; Tamil, French, Spanish and every other language get no shortcut. These are *not* the deterministic gate (both files state routing stays in rules), but a patient-facing “call 112” reply in chat will not fire for a Tamil speaker saying the Tamil phrase in `red-flags.json`.
7. **Demo preset asserts a negative without evaluating.** The Kamla Devi synthetic preset hard-codes `redFlag: {state: "negative_by_explicit_answer"}` (`IntakeScreen.tsx:99`, `ChatIntake.tsx:171`) instead of running `evaluateRedFlags`. Demo-only and the preset answers contain no red flag, but the demo teaches an unsafe shortcut: a future preset copied from it would bypass the reviewed-pack gate.
8. **Licence register omits the Python speech stack.** `infra/voice/speech/requirements.txt` pins `faster-whisper==1.2.0` and `piper-tts==1.3.0`, but `docs/licences.md` has no rows for either, despite its own rule (line 3) that every shipped/running dependency gets a row. Piper also needs a licence check: the upstream Piper project was relicensed (MIT → GPL-3.0 in the current `piper1-gpl` line; the pinned 1.3.0’s licence is `unknown` until read from the artefact — see `docs/LANDSCAPE.md` §4). It runs as a separate sidecar process, which is the POLICY.md-compliant shape for GPL code, but the row must exist.

Items 3 and 8 are recorded as exact patch plans in `docs/DISPATCH-PLAN-M2.md`; item 1 is a human/clinician action (R23), not an engineering patch.

---

## 5. Corrections applied in this commit

Part A item 4 (“delete or correct every claim that is not verified”) was applied narrowly, to the two indefensible claims:

- `README.md:5` — Tamil/Arabic removed from the present-tense spoken-conversation claim; the sentence now states English/Hindi today, Tamil/Arabic in draft, and links here.
- `docs/ARCHITECTURE.md:208` — “PWA intake, 5 languages — built” corrected to catalogs `en,hi,ta,ar` with pathway questions English/Hindi only, unreviewed clinical packs.

Everything else quoted in §2 is either accurate as written (C3, C6, C8–C10, C13, C14) or is evidence the audit records rather than prose to rewrite (C2, C4, C5, C12, C15, C16). C12 (picker offers `fr/es`) and C15 (registry tiers promise `full_voice` for `ta`) are *behaviour* defects (§4.2), filed in `DISPATCH-PLAN-M2.md` — changing picker/registry behaviour is a code change beyond this commit’s single bounded fix.

---

## 6. The one bounded code change in this commit (Part D)

**Gap:** §4.4 — the Whisper HTTP adapter (`apps/api/src/providers/whisper-http.ts`) required `reply.transcript`, a field neither OpenAI’s transcription API nor Sancho’s own faster-whisper sidecar returns (both return `text`). Every live `PROVIDER_MODE=whisper` call therefore threw provider error 502; the “live ASR path” in C1/C2 did not exist for any language through the API.

**Change (integrate-first, per `factory/POLICY.md`):** speak the maintained components’ actual contract — accept `text` (OpenAI-compatible Whisper and the local sidecar), falling back to the legacy `transcript` field so existing test doubles/endpoints keep working. No new dependency; faster-whisper (MIT) and Whisper (MIT) remain the consumed ASR, behind the existing adapter.

**Test:** `apps/api/test/providers.test.ts` — the Whisper test double now returns the real OpenAI shape `{text: …}` (fails before the fix with a 502, passes after), plus a case proving the legacy `transcript` field still works. Full verification output is in the commit/ship report; numbers are not quoted here because they were not measured in this document.

Why this gap over §4.1–4.3: §4.1 cannot be closed by engineering (clinician review, R23). §4.2/4.3 are real but need product decisions (which languages to list before packs exist) and span web + Python + API. §4.4 is the only gap that (a) sits inside Part A’s “what actually exists: a live ASR path”, (b) is fixable safely in one shift, and (c) unblocks every Wave-1 language’s live path at once.
