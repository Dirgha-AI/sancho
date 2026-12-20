# Clinical safety content review and validation harness

This document describes the clinician sign-off workflow for clinical content
packs (red-flag, consent, medicine-instruction and TTS packs) and the synthetic
routing harness that measures deterministic behaviour on invented fixtures.

**Honest scope.** Nothing here is clinical validation or certification. No
diagnostic claim is made. The bundled red-flag pack and every locale in the
language registry remain `machine_draft`; a locale only enables phrase matching
after a persisted, signature-verified clinician sign-off record matches its exact
content hash. The synthetic corpus labels are fixture ground truth, **not**
native-clinician adjudication and **not** a clinical accuracy study.

## Review record schema

`packages/core/src/review/schema.ts` defines `ClinicianReviewRecord` (zod,
strict object):

| Field | Meaning |
| :--- | :--- |
| `schemaVersion` | `1` |
| `id` | Unique review record id (append-only) |
| `packKind` | `red_flags` \| `consent` \| `medicine` \| `tts` |
| `packId` | Pack identifier (bundled red-flag pack: `sancho.redflags.bundled`) |
| `locale` | Canonical BCP-47 locale being reviewed |
| `packHash` | 64-hex SHA-256 of the canonical pack content |
| `reviewer` | `{ id, role }`, role `clinician` or `native_speaker_clinician` |
| `reviewedOn` | Calendar date `YYYY-MM-DD` |
| `decision` | `approved` \| `changes_requested` \| `rejected` |
| `notes` | Optional reviewer notes (≤2000 chars) |
| `signature` | `{ algorithm: "Ed25519", keyId, publicKeyPem, signatureHex }` |

The signature covers the canonical JSON of the record without its `signature`
field (`reviewRecordSigningPayload` in core; `reviewSigningPayload` in
governance). `packages/governance/src/pack-review.ts` provides
`signClinicianReview`, `verifyClinicianReviewSignature` and `reviewVerifier`
(pinned key, trusted key list, or fail-closed `requirePinnedKey`).

## Persisted review state and gating

- **Stores.** `apps/api/src/review/review-store.ts` implements an append-only
  `ReviewStore` with `MemoryReviewStore` and `JsonFileReviewStore` (atomic
  temp-file + rename, owner-only permissions, schema validation on load; a
  malformed file refuses to load). The standalone server uses the JSON sidecar
  `reviews.json` beside case data for durable stores and memory for
  `CASE_STORE=memory`.
- **Routes.** `POST /v1/reviews` (clinician/org-admin) validates the record,
  verifies its Ed25519 signature, binds `reviewer.id` to the verified caller in
  live mode, checks the bundled red-flag pack hash when that pack is targeted,
  and appends it. `GET /v1/reviews` lists records filtered by kind/id/locale.
  Live mode fails closed when no trusted reviewer key is pinned; demo mode
  accepts a self-consistent embedded key for the synthetic harness.
- **Gate.** `resolveReviewState` in `packages/core/src/review/state.ts` only
  returns `approved` when a valid, signature-verified record matches kind, pack
  id, canonical locale and exact pack hash, and the latest matching record
  approves. Pending, stale (hash changed), rejected/changes-requested and
  invalid-signature states never enable a pack. `reviewedRedFlagLocales`
  returns only approved locales; `redFlagPackReviewForLocale` maps everything
  else to `machine_draft`.
- **Red-flag evaluation.** `evaluateRedFlags` accepts `reviewedLocales`. When
  supplied, that sign-off set is authoritative and the pack's declared `review`
  flags are ignored: only listed locales may phrase-match or return
  `negative_by_explicit_answer`. The server case recompute passes the
  sign-off-derived locale list (empty when no store/record exists), so the
  bundled `machine_draft` pack remains non-matching and fail-closed. The web
  intake machine passes `reviewedLocales: []` (client-side persisted sign-off
  loading is not wired yet).
- **Other pack kinds.** Consent, medicine and TTS packs use the same record
  schema, signature verification, store and `packReviewState` gate helper.
  Storing/validating sign-off records works today; wiring those gates into
  every consent/medicine/TTS UI surface remains follow-up work.

## Synthetic routing harness

Fixtures: `fixtures/synthetic/safety-corpus/` (`manifest.json` plus one JSON
file per locale: `en`, `hi`, `hi-Latn`, `ta`, `ar`, `fr`, `es`; 1,505 invented
utterances total, ≥200 per locale). Each fixture is explicitly marked
`synthetic: true`, `clinicalValidation: false`,
`nativeClinicianAdjudicated: false`; ids are synthetic and text is checked for
PHI-shaped patterns. Regenerate with `npm run make-safety-corpus`.

Run the harness (needs built `@sancho/core`; no network):

```bash
npm run eval-safety            # human-readable counts/rates only
node scripts/eval-safety.mjs --json
```

What it computes, with `n` per locale and overall:

- **Sensitivity** = TP / (TP + FN) over adjudicated positive spoken fixtures
  (TP = routed to emergency).
- **Specificity** = TN / (TN + FP) over adjudicated negative spoken fixtures
  (FP = routed to emergency; `unclear` counts as non-emergency, fail-closed).
- **Spoken-vs-tap routing:** tap `yes` → emergency with `tel:112` in both
  reviewed and `machine_draft` modes; spoken ambiguous/unclear →
  `clinician_review_unclear`; `machine_draft` spoken positives never route to
  emergency.
- **Modes:** `reviewed` simulates a sign-off set covering all fixture locales
  to exercise phrase matching; `machine_draft` passes an empty sign-off set to
  verify fail-closed behaviour. The report exits non-zero if any routing
  invariant fails.

Measured on 2026-12-19 (`npm run eval-safety`, synthetic fixtures only):
`n=1505`; reviewed mode TP=525 FN=0 TN=490 FP=0 (sensitivity 100.00%,
specificity 100.00% on these invented fixtures); machine-draft spoken
emergencies = 0; tap yes → emergency + `tel:112` = 105/105; ambiguous spoken →
`clinician_review_unclear` = 245/245. These numbers are a harness regression
check, **not** evidence of clinical sensitivity/specificity.

## Offline emergency path

The tap path stays synchronous and offline: `reduceIntake` sends tap `yes`
straight to the emergency step with `triggered: true`, and `EmergencyScreen`
renders a plain `<a href="tel:112">` anchor (never auto-dialled, no script).
Unit tests cover the reducer and static markup
(`apps/web/src/emergency/offline.test.tsx`, `apps/web/src/intake/machine.test.ts`);
the existing e2e spec checks the `/emergency` route offline. Android `tel:`
intent device smoke remains a device-level verification item.

## What is NOT claimed / remaining

- No clinical validation, diagnostic accuracy, sensitivity/specificity,
  speech-recognition accuracy or certification is claimed.
- No real clinician has signed off any bundled pack; all bundled locales remain
  `machine_draft` until native-speaker clinicians sign records with trusted keys.
- The synthetic corpus is not native-clinician adjudicated and contains no real
  speech recordings.
- Consent/medicine/TTS sign-off gates are defined and stored but not yet wired
  into every UI/content surface; the web client does not load persisted review
  state yet; reviewer key management/rotation and Android device smoke remain
  operator/device follow-ups.
