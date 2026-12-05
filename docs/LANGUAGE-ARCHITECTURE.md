# Language architecture — first principles, then the design

Status: 5 December 2026. Inputs: `docs/LANGUAGE-AUDIT.md` (what exists), `docs/LANDSCAPE.md` (what the market sells), `docs/GAP-REGISTER.md` R8/R23. The pack contract and wave tables are in `docs/LANGUAGE-PACKS.md`; this document argues the principles and places the language layer in Sancho’s architecture.

---

## 1. The premises, taken seriously

**P1 — “A language is supported only when a patient speaking it, in that script, in a noisy room, gets the same red-flag recall as an English speaker.”**
Agreed, and it is falsifiable — which is why it is useful. Today no language meets it, including English (`LANGUAGE-AUDIT.md` §1). The premise also kills the marketing unit “N languages”: support is per (language × script × acoustic condition), or it is a claim about demos.

**P2 — “A misheard symptom is a safety event… red-flag recall per language is the gate, and no language ships on WER alone.”**
Agreed with one amendment. Recall must be measured **end-to-end** (microphone → VAD → ASR → phrase matcher → routing decision), not on perfect transcripts fed to the matcher. A pack can have a reviewed phrase list and still miss every emergency if the ASR normalizes the dialect away. Amendment two: a recall-only gate is gameable by over-triggering. The gate therefore has two numbers — a recall floor (safety) and a false-escalation ceiling (clinician burden) — in `LANGUAGE-PACKS.md` §3. WER remains a useful engineering metric inside development; it is never a shipping criterion, because WER weights a missed “can’t breathe” the same as a missed filler word.

**P3 — “Code-switching is the norm… The unit is a conversation, not a language.”**
Agreed clinically, with an engineering tension the brief should name: certification needs a stable unit, and conversations are unbounded. Resolution used here: **certify packs, evaluate conversations.** A pack is (language × script); the *evaluation corpus* is conversations, including code-switched ones (Hinglish is already a first-class tag, and every evaluation pack includes a code-switch split matched against all reviewed lists the conversation touches — the mechanism exists in `evaluateRedFlags(languagesSpoken)`). Shipping unit = pack; evidence unit = conversation. Treating “Hinglish” as a language of its own was the right instinct; `hi-Latn` stays.

**P4 — “Script, digits, dates and names differ; so does comprehension of consent. A consent screen a patient cannot read is not consent.”**
Agreed, and currently violated: non-Hindi pathway questions render in English with the not-reviewed notice suppressed (`LANGUAGE-AUDIT.md` §3). Consequences adopted here: (a) consent text is a pack artifact with its own review flag (already true in the registry schema — it is just never `reviewed` today); (b) digits/dates/names get a normalization+read-back step in the brief (“you said: two tablets, morning” read back in the patient’s language) because a correct transcript with wrong digits is still a safety event; (c) no pack ships with consent in another language, however good its ASR is.

**P5 — “Cost and latency per language matter: a 2-minute intake on a CPU-only clinic box rules out most hosted models.”**
Mostly agreed, with the landscape’s correction (`LANDSCAPE.md` §2): hosted Indic speech is now priced per minute/character in rupees, so hosted ASR for a 2-minute intake costs on the order of ₹1 at published Sarvam rates — cost no longer rules hosted models out. What rules them out on a clinic box is **connectivity, latency variance, and data residency**, not unit price. The design constraint is therefore: a pack must have an offline-capable path (local ASR/TTS behind the port) for the clinic-box topology, and may *additionally* use a hosted path where connectivity and consent allow. Both paths must pass the same recall gate; “the cloud heard better” is not a certification.

## 2. Where the language layer sits in Sancho

```
patient audio (consent-scoped)
  → VAD/endpointing            [consume: Silero-class; today: RMS thresholds in session.py]
  → ASR in the spoken tag(s)   [consume: faster-whisper/IndicWhisper/IndicConformer local; hosted behind port]
  → codeswitch-tolerant transcript + read-back of digits/dates/names   [build: pack lexicon/normalization]
  → deterministic red-flag gate (packages/core, no model, no network)  [BUILD — exists; needs reviewed packs]
  → clinician brief in clinician language + patient-language read-back [build; MT consumed]
  → prompts/TTS in patient language [consume: Piper sidecar/Kokoro/IndicF5/browser-with-notice]
```

Rules that follow from the audit:
1. **The gate never sees a language it cannot name.** Unknown/uncovered input is `record_only` + `unclear` — recorded honestly, never relabelled (the LiveKit coercion in `LANGUAGE-AUDIT.md` §4.3 is the anti-pattern; patch plan in `DISPATCH-PLAN-M2.md`).
2. **Review status is data, not code.** Registry + pack already carry `review` fields; shipping a language = flipping its pack fields to `reviewed` *with a signed corpus record attached* (`LANGUAGE-PACKS.md` §2), never editing thresholds in code (the `REVIEWED_PACK=False` comment in `gate.py` is the existing law).
3. **Every provider is behind the existing ports** (`apps/api/src/providers/*`, sidecar in `infra/voice/speech`). Swapping Sarvam ↔ faster-whisper ↔ IndicConformer must not change a clinical surface (POLICY.md: depend behind an adapter).
4. **Failure is a routing decision, not an error page.** ASR unavailable, pack unreviewed, language uncovered → `clinician_review_unclear` with audio preserved. The patient experience degrades to tap+record; the safety semantics do not degrade at all.

## 3. The Language Pack contract (summary — normative text in LANGUAGE-PACKS.md)

One pack, one certificate, one owner. A pack for (language × script) contains exactly: ASR model reference, lexicon/normalizer, reviewed red-flag phrase set + questions, TTS voice reference, consent script (reviewed), UI strings (reviewed where clinical), and a human-reviewed evaluation corpus (including code-switch and noisy-room splits) with a stated recall threshold and the measured result. Anything missing ⇒ the pack does not exist, and the language presents as record-only — not as “beta”.

## 4. Coverage waves (summary — tables in LANGUAGE-PACKS.md)

Ordered by population × clinic density × device reach, not prestige:
- **Wave 1 (India + diaspora):** Hindi, Hinglish, Bengali, Marathi, Telugu, Tamil, Gujarati, Kannada, Malayalam, Punjabi, Odia, Urdu, Assamese.
- **Wave 2 (global):** English, Spanish, Portuguese (BR), Arabic, French, Indonesian, Mandarin, Vietnamese, Swahili, Hausa.

English sits in Wave 2 by the brief’s population logic but is the *reference* language for every gate today; practically it certifies first because the harness, phrases and tap questions already exist in English — it is the control against which “same recall” is measured (P1). `LANGUAGE-PACKS.md` gives, per wave, the ASR/TTS candidate, corpus needed, recall threshold and engineering-week estimates. All week figures there are **estimates, not measurements**, and are labelled as such.

## 5. What this architecture deliberately refuses

- A language count in marketing. The certifiable claim is a list of pack certificates.
- A model in the emergency path (AGENTS.md invariant 1; `docs/ARCHITECTURE.md` §9). ASR proposes text; deterministic rules dispose.
- Rebuilding commodity speech (POLICY.md). ASR/TTS/VAD/MT are consumed (`LANDSCAPE.md` §4–5); Sancho builds packs, corpora, gates and receipts.
- Shipping Tamil-before-Hindi because a vendor demo was in Tamil. Wave order is population × clinic density × device reach, and the corpus — not the demo — decides readiness.
