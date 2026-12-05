# Dispatch plan — M2 follow-up workers

Status: 5 December 2026. Written after `LANGUAGE-AUDIT.md`, `LANDSCAPE.md`, `LANGUAGE-ARCHITECTURE.md`, `LANGUAGE-PACKS.md`. Per the M2 brief: at most two workers, and only after this plan exists. **No worker was launched in this shift** — the plan is ready for the captain’s go; launching is a dispatch decision, not a documentation consequence. The one gap from Part A that was fixed in-shift (Whisper contract) is recorded in `LANGUAGE-AUDIT.md` §6; everything below is deliberately not started here.

Rules inherited from M1 (`docs/DISPATCH-PLAN.md` discipline): one writer per worktree, TokenRouter only, no push/public repo/external contact/spend/install/live model call without a human gate, verification on `dirgha-server`, local commit with milestone id.

---

## Worker 1 (dispatch first) — Stop relabelling languages as Hinglish

**Gap:** `LANGUAGE-AUDIT.md` §4.3. A patient who picks Tamil/French/any uncovered language in the LiveKit voice lane is silently processed as `hi-Latn`: wrong STT language, wrong gate language, a case record that lies to the clinician.

**Exact patch plan (bounded, 3 files + 2 tests):**
1. `apps/web/src/voice/VoiceIntake.tsx:47-51` — delete `LANGUAGE_TAGS`/`voiceLanguage` coercion; resolve via the existing `lookupLanguage(bundledRegistry, languageTag)` (already imported). Unknown tags then yield the registry’s honest `record_only` entry (`packages/core/src/language/registry.ts` `recordOnlyEntry`) instead of `hi-Latn`. Export the resolver for testability.
2. `infra/voice/agent/sancho_voice/main.py:25,36-38` — `pick_language`: return the candidate unchanged when it is a *known registry tag or any well-formed tag* (the gate fails closed on unknown languages already: `gate.py` → `unclear` → clinician review); only a missing/empty candidate keeps the `hi-Latn` default. Remove the 3-language allowlist coercion. (Server-side `apps/api/src/routes/voice.ts:21,122-124` `LANGUAGES`/`languageSupported` is dead code — delete it in the same change so there is one source of truth, in `packages/core`.)
3. Behaviour preserved where it must be: prompts fall back to English for uncovered languages (`session.py:113` `.get(..., prompts["en"])` pattern), escalation speech falls back to English (`session.py:157`), and the gate still routes uncovered speech to `clinician_review_unclear`. Nothing becomes *less* safe: the same audio, honestly labelled, with correct STT language where a model exists.
4. Tests: web — `voiceLanguage("ta") === "ta"`, `voiceLanguage("tlh")` (Klingon, deliberately absurd) yields tier `record_only` with the tag preserved, never `hi-Latn`; python — `pick_language({}, "ta") == "ta"`, `pick_language({}, None)` with no metadata still defaults `hi-Latn`. Run on `dirgha-server`: `npm run typecheck`, targeted `vitest` for `apps/web`, `pytest infra/voice/agent/tests` (existing `test_gate.py` must stay green).

**Why first:** it is the only audited defect that actively falsifies a clinical record, it is small, and every later language pack inherits whatever this lane does with tags.

## Worker 2 (dispatch second, after Worker 1 lands) — Pack harness + English/Hindi reference packs

**Gap:** `LANGUAGE-AUDIT.md` §1/§4.1 and `LANGUAGE-PACKS.md` §3–5. No pack can be certified today because there is no corpus, no end-to-end measurement harness, and no certificate store. This worker builds the harness and the first two (reference) packs’ engineering halves; clinical review itself is a human action (below), so this worker’s output is “packs ready for signature”, not “packs shipped”.

**Scope (one worktree, sequenced inside the brief):**
1. Corpus scaffold: directory + manifest schema for pack corpora (`LANGUAGE-PACKS.md` §4 splits), seeded with *synthetic/actor* material only (no real patient audio without ethics/consent paperwork — human gate). Include the code-switch and digits/dates splits from day one.
2. Measurement harness: script that runs audio → ASR adapter (demo fixture provider *disabled* for certification runs) → `evaluateRedFlags`/`routeRedFlags` → per-split recall/false-escalation report in the `evaluation/metrics.mjs` `not_available`-with-reason style, so an unrun pack reports honestly instead of passing silently. Must reproduce today’s known result as its first assertion: bundled packs ⇒ spoken recall 0, tap path unaffected.
3. Certificate record: pack manifest type (Zod, core) implementing `LANGUAGE-PACKS.md` §2 fields, defaulting every pack to record-only behaviour until a complete certificate is loaded.
4. Reference packs `en-Latn` then `hi-Deva`: lexicon/normalizer drafts marked `machine_draft`, phrase sets prepared for clinician review (no status flips — flipping is the clinician’s signature, per `gate.py` law), ASR candidate comparison (faster-whisper vs IndicWhisper on the seed corpus; hosted Sarvam excluded until Worker-gate H1 clears).

**Acceptance:** harness runs on `dirgha-server`; the en/hi seed-corpus report prints measured recall (expected: non-zero only where a pack is artificially marked reviewed *inside the test fixture*, proving the pipe, with production packs still `machine_draft`); `npm test` + `npm run gates` green.

## Human actions (not dispatchable to workers)

- **H1 — Sarvam live verification.** The adapter is self-declared UNVERIFIED (`sarvam.ts:4-8`). Clearing it needs a real API key and live calls against Sarvam’s current docs — spend + external contact, i.e. a human gate under M1 rules. Until then every Sarvam row in `LANGUAGE-PACKS.md` stays “verify”.
- **H2 — Clinician review (R23).** Independent clinician sign-off of phrase packs, questions and consent scripts per language. This is the critical path for *every* pack (`LANGUAGE-PACKS.md` §6.4) and cannot be delegated to an agent or faked in code.
- **H3 — Corpus ethics/consent.** Real clinic audio for certification corpora needs consent paperwork and ethics review. Synthetic/actor seed corpora (Worker 2) are the interim.

## Explicitly not dispatched

- Rewriting pathways to be multilingual (product decision: which languages earn pathway text before packs exist — Worker 1 + pack certificates decide this, in that order).
- Piper licence remediation beyond registering the row (`LANGUAGE-AUDIT.md` §4.8): read the pinned 1.3.0 artefact licence, add rows for faster-whisper/piper-tts to `docs/licences.md`, regenerate notices. Small enough to fold into Worker 1’s commit if the captain prefers; listed here so it is not lost.
- Any marketing/copy change beyond the two corrections already made in this commit (`README.md:5`, `docs/ARCHITECTURE.md:208`).
