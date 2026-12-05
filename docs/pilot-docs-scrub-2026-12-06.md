# Pilot-docs scrub — leakage removed from the clinic-sendable pilot pack (sancho-M13-pilot-docs-scrub, O139)

**Date:** 6 December 2026 · **Status:** done, verified on `dirgha-server` · **Scope:** leakage only — no commitment, price, scope or honesty qualifier changed.

## Where the pack actually lives (deviation from the brief's Workdir line)

The brief says "start: `research/sancho-pilot/` **if present in this worktree**". It is not present here: the M5 pack (O72) was produced in its own folder, `D:\Programs\Capy\workspace\research\sancho-pilot\`, which is a separate local git repository (branch `master`, one commit `49855ae` "O72 sancho-M5-pilot-pack: clinic pilot pack drafts"), per the M5 brief ("Work only in `D:\Programs\Capy\workspace\research\sancho-pilot\`"). Nothing under `docs/` in this worktree is a pilot-pack LOI/SOW/onboarding/targets/risks file — `docs/TARGETS.md` is Captain's internal target list, and `docs/pilot-rehearsal-2026-12-05.md` is an internal rehearsal log, so neither is sendable and neither was touched.

Consequence, recorded rather than worked around:

- The scrub of the sendable files is committed **locally in the pack's own repository**, on branch `mlai/sancho-M13-pilot-scrub` at commit `7e9de48` (it has no remote; nothing pushed).
- This note is committed **locally in this worktree**, on branch `mlai/sancho-M13-pilot-scrub` created from `c6dc0dd` (M9 tip), as the brief's §4 requires.
- No file was copied into this repo and no new path was invented for the pack.

## Inventory — sendable set and what was touched

Sendability is the pack's own classification (`README.md`, "Send with the LOI?"), not an assumption.

| File | Sendability | Pattern-pack hits before → after | Action |
| :--- | :--- | :--- | :--- |
| `PILOT-LOI.md` | Sent to the clinic (one variant, the other deleted) | 5 → 0 | Paths in the source key → plain document names; `[GAP, Rn…]` → `(open-items register)`; `[README, lines 5, 21–24]` → `[README, How it works]` |
| `PILOT-SOW.md` | Sent after Salik sets §6 | 5 → 0 | Repo paths inside `[DIRGHA-PILOT, …]` citations → named contract references; `[GAP, Rn…]` → `(open-items register)`; `M4 ports` → `telemedicine intake ports` |
| `ONBOARDING-CHECKLIST.md` | Clinic operations copy after signing (not sent with the LOI) | 1 → 0 | Source-key paths → plain document names; `(M2 deliverable)` dropped from a heading; `M2 cannot be tested` → `The ABDM sandbox cannot be tested`; `under M1 flow` → `under the standard desk flow`; "per the brief" → "per the pack's ownership rule" |
| `TARGET-CLINICS.md` | Salik's sequencing sheet — Salik reads the openers from it | 4 → 0 | `[GAP, Rn…]` → `(open-items register, licence section)`; `FHIR2` → `FHIR` (pattern false positive, see below) |
| `RISKS-AND-HONESTY.md` | Sent to the clinic with the LOI, unsolicited | 8 → 0 | `[GAP, Rn…]` → `(open-items register)`; "register row R1/R14/R26" → "known open item(s)" |
| `README.md` | Internal pack index (not sent) | — | **Not touched** (internal boundary, see below) |
| `VALIDATION.md` | Internal M5 evidence record (not sent) | — | **Not touched** (historical record of the M5 run; its hashes describe the pre-scrub files) |
| `validate_pack.py` | Internal acceptance script (not sent) | — | **One literal updated**, coupled to the SOW scrub: `"M4 ports are ready"` → `"telemedicine intake ports are ready"` |

Pattern pack used, exactly as the brief specifies: `worktrees/|/root/|[A-Z]+/?[A-Z]*R[0-9]+|\bR[0-9]{2}\b|ses_[a-z0-9]+|master[- ]session|milestone M[0-9]+|TODO|TBD|\[GAP` (case-insensitive).

## Plain-language replacements, by code class

| Code class | Example before | Replacement | Honesty preserved because |
| :--- | :--- | :--- | :--- |
| Repo/worktree path | `[LANG] = \`.../docs/LANGUAGE-AUDIT.md\`` | `[LANG] = the Sancho language audit` | The source is still named; only the navigation path is gone |
| Repo path inside a citation | `[DIRGHA-PILOT, \`packages/control-plane/src/pilot/sow.ts\`, \`contract.ts\`]` | `[DIRGHA-PILOT, SOW template and lifecycle contract]` | The cited artifact is described, not located |
| Internal register code | `[GAP, R23]` | `(open-items register)` | The claim the code backed stays in the sentence ("until an independent clinician signs the pack") |
| Internal register row named in prose | "is register row R1, not pilot scope" | "is a known open item, not pilot scope" | The absence is still stated as an absence |
| Milestone reference | "only if the M4 ports are ready" | "only if the telemedicine intake ports are ready" | The dependency, and its `TO BE SET / UNKNOWN` state, are unchanged |
| Milestone reference in a heading | `## 3. Days 1–2 — clinic-box install (M2 deliverable)` | `## 3. Days 1–2 — clinic-box install` | The step and its owner are unchanged |
| ABDM phase label | "create/verify/link ABHA under M1 flow" | "… under the standard desk flow" | Same flow, no program-internal phase label |
| Work-brief reference | "per the brief" | "per the pack's ownership rule" | The ownership rule is what the sentence means |

Register-row traceability was not destroyed, it moved: `[GAP, R23]` was the spoken-phrase-pack sign-off item, `R1` identity/OIDC, `R4`/`R7` telemedicine and voice-lane gaps, `R8` ASR measurement, `R13` key lifecycle, `R14`/`R26` retention/erasure and the consent artefact, `R24` multi-tenant isolation. Every one of those facts is still stated in the sendable text in plain words; the row numbers now live only here and in the internal register (`docs/GAP-REGISTER.md`).

## Boundary decisions — what stays internal, and why

- **`README.md` untouched.** It is the pack's internal index ("Send with the LOI?" is a note to Salik, not to a clinic), it carries the milestone id and the O72 code, and it deliberately does. Scrubbing it would put the pack's own internal classification beyond audit.
- **`VALIDATION.md` untouched.** It is a dated evidence record of the M5 run: its `sha256sum` values describe the pre-scrub files. Rewriting them would falsify an evidence document. A fresh verification transcript for this lane is in the next section instead.
- **`validate_pack.py` changed by one literal only.** The script asserts the SOW keeps its telemedicine dependency explicit. The dependency is still explicit; it is now worded without the milestone code, so the assertion tracks the scrubbed wording. No check was deleted or weakened.
- **No file was mixed sendable/internal.** Each of the five touched files is entirely sendable or clinic-visible (targets: Salik-facing), so no section boundary had to be drawn inside a file.
- **Nothing under `docs/` in this worktree was scrubbed** — those documents are internal engineering/rehearsal records, not pilot-sendable text.

### Residual internals deliberately retained

- `pilot-sow/1` — a real template identifier, the section order the SOW follows; the pack's own validator requires it.
- `FHIR R4`, `FHIR import test`, `Ed25519`, `SQLite`, `OIDC`, `TURN`, `HPR`, `HFR`, `ABHA`, `ABDM`, `DPDP` — real product and program names a clinic reader is expected to recognise. `FHIR2` was reworded to `FHIR`: it was an OpenMRS module name, but it also false-positives the pattern pack's `R[0-9]+` class, and "FHIR import test" says the same thing.
- `[TARGETS]`, `[COMP]`, `[LANG]`, `[BOX]`, `[RUNBOOK]`, `[ABDM]`, `[SANDBOX]`, `[DIRGHA-PILOT]`, `[README]` — citation keys, each now mapped to a plain document name in the source-key line.
- The word "register" in plain prose ("absent in the register", "a register row with an owner and a state") — describes the register as an artefact, carries no locator or code.

## Verification — run on `dirgha-server`, not locally

Host `dirgha-server` (`srv1215542`, Linux x86_64, Python 3.12.3), directory `/root/sancho-M13-scrub`, before/after trees extracted from `git archive` tarballs of `master` and of the scrubbed working tree. No build, no test suite (docs lane, and the host had 3.7 GB free). Commands: `scp` of the two tarballs plus `m13-verify.sh`, then `bash m13-verify.sh`.

Exact output:

```text
HOST=srv1215542 USER=root PY=Python 3.12.3 DATE=2026-12-05T19:47:34Z
PWD=/root/sancho-M13-scrub
== 1. pattern-pack hits per sendable file (line counts, BEFORE) ==
before  PILOT-LOI.md               hits=5
before  PILOT-SOW.md               hits=5
before  ONBOARDING-CHECKLIST.md    hits=1
before  TARGET-CLINICS.md          hits=4
before  RISKS-AND-HONESTY.md       hits=8
== 2. pattern-pack hits per sendable file (line counts, AFTER) ==
after   PILOT-LOI.md               hits=0
after   PILOT-SOW.md               hits=0
after   ONBOARDING-CHECKLIST.md    hits=0
after   TARGET-CLINICS.md          hits=0
after   RISKS-AND-HONESTY.md       hits=0
== 3. acceptance grep: pattern pack over the scrubbed sendable set (AFTER) ==
ACCEPTANCE_GREP_EXIT=1   # 1 = no matches = clean
== 4. price placeholder byte-identical (grep -c 'TO BE SET BY SALIK') ==
price   PILOT-LOI.md               before=0 after=0 EQUAL
price   PILOT-SOW.md               before=2 after=2 EQUAL
price   ONBOARDING-CHECKLIST.md    before=0 after=0 EQUAL
price   TARGET-CLINICS.md          before=0 after=0 EQUAL
price   RISKS-AND-HONESTY.md       before=0 after=0 EQUAL
== 5. fail-closed / honesty literals still present (AFTER) ==
literal machine_draft              after/RISKS-AND-HONESTY.md after/validate_pack.py after/PILOT-LOI.md
literal clinician_review_unclear   after/RISKS-AND-HONESTY.md after/validate_pack.py after/PILOT-LOI.md after/PILOT-SOW.md
literal TO BE SET / UNKNOWN        after/README.md after/PILOT-SOW.md
literal must never make            after/RISKS-AND-HONESTY.md after/validate_pack.py
literal 0 by construction          after/RISKS-AND-HONESTY.md after/validate_pack.py after/PILOT-SOW.md
literal 14 days                    after/TARGET-CLINICS.md after/validate_pack.py after/PILOT-LOI.md after/README.md after/PILOT-SOW.md
literal one site                   after/validate_pack.py after/PILOT-LOI.md after/README.md after/ONBOARDING-CHECKLIST.md after/PILOT-SOW.md
literal OPD intake only            after/validate_pack.py after/README.md after/PILOT-SOW.md
== 6. pack validator on the scrubbed tree ==
checks=330
markdown=6 files=README.md, PILOT-LOI.md, PILOT-SOW.md, ONBOARDING-CHECKLIST.md, TARGET-CLINICS.md, RISKS-AND-HONESTY.md
PASS (330 checks)
VALIDATOR_EXIT=0
```

### Committed tree re-check

The same checks re-run against `git archive HEAD` of the scrub commit (`7e9de48`, i.e. what is actually committed, not the dirty working tree), on the same host:

```text
HOST=srv1215542 PY=Python 3.12.3 TREE=/root/sancho-M13-scrub/final (git archive of commit 7e9de48)
ACCEPTANCE_GREP_EXIT=1
PRICE_PLACEHOLDER_SOW=2
checks=330
markdown=6 files=README.md, PILOT-LOI.md, PILOT-SOW.md, ONBOARDING-CHECKLIST.md, TARGET-CLINICS.md, RISKS-AND-HONESTY.md
PASS (330 checks)
VALIDATOR_EXIT=0
```

### Why the validator reports 330 checks, not the M5 run's 350

Twenty checks are gone because twenty fewer `[GAP, …]` bracket citations exist, and the validator runs one citation-key check per bracketed key it finds. No check was removed and no assertion was weakened; the single assertion whose wording tracked a milestone code was updated to track the plain wording. Every substantive assertion (banned claim phrases, required honesty literals, citation keys, target-name allowlist, telemedicine dependency, price placeholder) still runs and passes.

## Diff review — leakage only, three most sensitive lines

Every hunk in the scrub diff replaces a path, a code label, or a milestone label. Nothing else changed; `git diff` shows 32 insertions and 32 deletions across six files, and no hunk touches a commitment, a price, a scope line or a qualifier. The three lines where drift would have been most damaging:

1. **Price (SOW §6).** Byte-identical, still twice: `**Price band: \`TO BE SET BY SALIK\`** — no amount is stated in this draft …` and `(currency, amount, and what it includes — box time, training, support hours — all \`TO BE SET BY SALIK\` until written).` Count 2 before, 2 after.
2. **Spoken-path honesty (LOI, "Language status").** Only the trailing citation changed: `… until an independent clinician signs the pack. The deterministic tap path is the pilot's safety path. [LANG, §1, §3] [GAP, R23]` → `… [LANG, §1, §3] (open-items register)`. The claim "no language is verified", "fixture-only", "`machine_draft`", "fail closed to clinician review" is untouched.
3. **Telemedicine dependency (SOW §3).** `only if the M4 ports are ready` → `only if the telemedicine intake ports are ready`, and the qualifier stays verbatim: `` `TO BE SET / UNKNOWN — Sancho team confirms in writing before signing; if not confirmed, telemedicine is out of scope for this pilot.` ``

## Build vs integrate (factory POLICY)

Nothing commodity was built for this lane. No new dependency, no new installer, no new checker: the pack's existing standard-library `validate_pack.py` (itself an adoption of the "no new dependency" rule at M5) was reused as the acceptance oracle, with one literal retargeted. The scrub is text editing.

## Ready / not ready for Salik's pilot sends

**Ready, for this lane's scope.** The five clinic-visible/sendable files carry no repo path, no internal register code, no session or milestone code, and no unresolved marker: the pattern pack returns zero hits on the sendable set, the price placeholder is unchanged, and every honesty qualifier (no verified language, spoken path fail-closed, absent retention/erasure software, no approval mark, no HIPAA claim, unknown price and timeline) survives verbatim.

**Not a statement about sendability in general** — three things still gate an actual send and are unchanged by this lane:

- Salik still has to set the price in `PILOT-SOW.md` §6 (the placeholder is deliberate and must not be filled by an agent).
- The spoken-language sign-off still does not exist; only the tap path is offered.
- The warm introductions are still `UNKNOWN — Salik supplies`.

This lane makes the attachments match the rubric that the M11 pitch drafts already follow. It does not make the pilot itself closer to live.
