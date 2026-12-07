# Sancho finale — hostile-jury Q&A rehearsal pack

Event context: Scaler × Wispr Flow finale, 13 December 2026
(`docs/finale-runbook.md`). This pack was written from the repository only.
No number, result, or capability is stated here without an evidence pointer
(file, test, or command) or an explicit honest-unknown marker.

## How to use this pack

For each question: give the jury-ready answer first, then point to the
evidence. If the jury pushes past the evidence, stop at the guardrail line.
Answers are in plain factual English on purpose — no audience is persuaded
by adjectives, and every adjective used in the room becomes a claim the
jury can test.

### The honest position in one paragraph

Sancho is a voice-first, offline-capable clinic intake and record tool. It
is not a diagnostic engine or medical device (`AGENTS.md`). Deterministic
red-flag screening runs in-process before extraction/drafting; unreviewed
packs fail closed to `unclear`, never to a reassuring state. Demo and
evaluation data in this repository is synthetic and labelled. There is no
measured real-patient accuracy, ASR word/character error rate, OCR
accuracy, signed Android release, F-Droid acceptance, or regulatory
certification evidenced in the repository — those are stated below as
unknowns, not filled in with plausible numbers.

Question count: 24 — Clinical safety & scope 4 · Privacy/PHI & offline
truth 4 · Model accuracy 5 · WisprFlow/cloud dependency & vendor lock-in 3 ·
Android readiness & F-Droid/Play path 4 · Business/regulatory/IP 4.

---

## 1. Clinical safety & scope

### Q1. "Is this a medical device? Does it diagnose or prescribe?"

**Jury-ready answer:** No. Sancho is an intake and record-keeping tool. It
does not diagnose, assess, or recommend treatment, and the brief schema
rejects `diagnosis`, `assessment`, `plan`, `triage`, and `urgency` keys.
A clinician reviews and signs; the model does not prescribe.

**Evidence:** `AGENTS.md` ("not a diagnostic engine or medical device");
`fastlane/metadata/android/en-US/full_description.txt` ("Not a medical
device" section); blocked keys in `apps/api/src/providers/gemini.ts`
(`BLOCKED_KEYS`) and `docs/finale-runbook.md` ("What not to claim").

**Do not claim:** "clinician-ready", "diagnostic", or any clinical
outcome. "Not a medical device" is the runbook's pre-flight visibility
requirement, not a certification.

### Q2. "If a patient says 'chest pain' in her own words, will it escalate before the AI?"

**Jury-ready answer:** The screen is deterministic, synchronous, and
in-process, and it runs before extraction and drafting. In the shipped
bundle today, escalation is proven for an explicit structured "yes" answer
to the chest-pain/breathing questions. A spoken phrase on its own is not
matched by the shipped pack, because every shipped phrase list is graded
`machine_draft` and only reviewed lists are matched — that case returns
`unclear` and goes to clinician review. It never returns a reassuring
"safe" state.

**Evidence:** `packages/core/src/redflags/evaluate.ts` (synchronous, no
I/O; phrase matching over reviewed lists only; `triggered`,
`negative_by_explicit_answer`, else `unclear`);
`packages/core/src/redflags/pack.ts` (`reviewedPhraseListsFor` never
returns unreviewed lists); `packages/core/src/redflags/data/red-flags.json`
(all questions and phrase lists `machine_draft`);
`scripts/demo-offline.mjs` (emergency beat triggers on
`q_chest_pain: "yes"` and stops with "no extraction, no chat, no model
call on this case").

**Do not claim:** Phrase-only escalation "as shipped". The reviewed-harness
numbers in §3 exercise a review-flag-flipped copy, not a clinician
sign-off.

### Q3. "What happens when the language is unreviewed, the answer is ambiguous, or nothing is recognised?"

**Jury-ready answer:** It fails closed. Anything that is not triggered and
not an explicit "no" on every question in a reviewed language pack returns
`unclear`, which routes to clinician review. There is no path from
unreviewed content to "safe". If the microphone is unavailable, the typed
and button pathways remain.

**Evidence:** `packages/core/src/redflags/evaluate.ts` lines 66–71;
`packages/core/src/redflags/route.ts` (`unclear` →
`clinician_review_unclear`; unexpected states also route there);
`evaluation/README.md` (shipped pack: every synthetic case fails closed to
`unclear`); `evaluation/metrics.mjs` (`RED_FLAG_DISCLOSURE.shipped`).
Typed fallback: `docs/finale-runbook.md` pre-flight item 3 (human-rehearsed
item — see mismatch note M6).

**Do not claim:** That `unclear` means "fine". `unclear` means a clinician
must look. Also do not describe Tamil or Arabic (or any shipped pack) as
reviewed or shipped-live — see §3.

### Q4. "Who is accountable for what the patient is told? Can the model approve its own output?"

**Jury-ready answer:** A clinician signs. When trusted clinician public
keys are configured, the approval endpoint verifies an Ed25519 signature
over the exact payload against those pinned keys and refuses
unsigned, untrusted, or payload-mismatched approvals with HTTP 403 before
anything is stored. The server then issues a seven-field BLAKE3 + Ed25519
receipt that can be verified offline.

**Evidence:** `apps/api/src/routes/cases.ts` lines 176–183 (check runs
before store write, only when trusted keys are configured);
`apps/api/src/governance/approval-signature.ts`;
`apps/api/src/errors.ts` (`approval_signature_invalid` → 403);
`docs/ENTERPRISE_READINESS.md` (certificate row: "whenever
`CLINICIAN_TRUSTED_KEYS` is enabled").

**Do not claim:** That the signature gate protects a deployment that never
configures trusted keys — the code check is conditional on keys being
configured (see mismatch note M7). Also do not conflate the clinician's
approval signature with the server-issued receipt; they are different
signatures over different things.

---

## 2. Privacy, PHI & offline truth

### Q5. "Is any of this real patient data?"

**Jury-ready answer:** No. Repository fixtures, evaluation cases, and demo
subjects are synthetic and labelled synthetic, with `containsPHI: false`.
The demo subject on screen is marked "(Synthetic Demo)".

**Evidence:** `evaluation/fixtures/manifest.json` (`synthetic: true`,
`containsPHI: false`, status `scaffold_pending_collection`);
`evaluation/README.md`; `apps/web/src/intake/pathways.ts` (synthetic
demo subject); `scripts/finale-check.mjs` checks both the
"not a diagnosis or prescription" notice and the "Synthetic Demo" label.

**Do not claim:** Any real-patient testing, real recordings, or clinical
pilot results. None are in this repository.

### Q6. "'Offline' — or does the audio secretly go to the cloud?"

**Jury-ready answer:** Three different things are true in three different
modes, and I will name which one is on stage. (1) The offline demo path:
zero network calls, fixtures only — the script refuses any fetch and
fails if a network attempt occurs. (2) The packaged Android app with no
server configured: intake and deterministic rules run on the device, and
server-only features fail into unavailable states. (3) Live transcription:
only when an operator configures the Sancho API server with a provider,
and only with cloud-processing consent — then audio leaves via that
operator's server. There is no bundled on-device ASR model doing this
offline today (see §3, Q11).

**Evidence:** `scripts/demo-offline.mjs` (keys deleted,
`DEMO_MODE=true`, fetch guard throws, `networkAttempts` must be 0, run
in-process with no socket); `scripts/finale-check.mjs` header;
`docs/android-build.md` ("API server reachability": unset base URL means
relative paths and honest offline behaviour);
`docs/model-provenance.md`.

**Do not claim:** "Fully offline voice transcription" as shipped. Offline
intake, tap pathway, safety screen, and receipt verification are evidenced;
offline transcription to text is not.

### Q7. "You say identifiers are removed before anything moves. Which identifiers? All of them?"

**Jury-ready answer:** The redaction pack covers structured identifiers
only — Aadhaar, PAN, phone, and e-mail — matched deterministically. It is
graded `machine_draft`. Free-text names and addresses are deliberately not
attempted by this pack. In the Python crew path, the order is: red-flag
screen, then redact, then draft.

**Evidence:** `packages/governance/src/redact.ts` (header states the
structured-only scope and the `machine_draft` grade; rule IDs
`aadhaar/pan/phone/email`); `services/dirgha_crew/runner.py` (screen →
`arniko_redact` → draft); synthetic redaction score in §3 Q13.

**Do not claim:** "All identifiers are removed", or "before anything
moves" without qualification. Live ASR sends audio to a provider before
any transcript exists to redact, and redaction in the TS gateway apps was
not found wired into every route in this read — claim the crew path, not a
universal guarantee.

### Q8. "What consent gates the microphone, camera, and cloud? What if the patient says no?"

**Jury-ready answer:** Consent is separate per kind — microphone, camera,
and cloud processing are asked separately. Cloud routes require a granted
cloud-processing consent record and fail with 403 `consent_required`
otherwise. Denying the microphone does not block intake: button/tap and
typed pathways remain.

**Evidence:** `apps/web/src/consent/consent.ts` (`CONSENT_KINDS`,
`canOpenMicrophone`, `canSendToCloud`);
`apps/web/src/consent/ConsentScreen.tsx` (separate steps, "Use buttons
only"); `apps/api/src/middleware/consent.ts` (`requireCloudConsent`);
`apps/api/src/errors.ts` (`consent_required` → 403);
`docs/fdroid-decision.md` §1.3 (permission rationale).

**Do not claim:** That consent text is clinically reviewed in every
language — the shipped language registry grades consent strings
`machine_draft` (`packages/core/src/language/data/languages.json`).

---

## 3. Model accuracy — ASR / OCR / router / extraction

Rule for this whole section: every rate carries its dataset, its
denominator, and whether the pack under test was the shipped one. No rate
below is a real-patient rate. Rates from different datasets are never
compared with each other.

### Q9. "What is your ASR word error rate for Hindi/Hinglish patients?"

**Jury-ready answer:** We do not have one, and I will not invent one. ASR
transcript quality is `not_collected_in_prototype`: the evaluation
fixtures carry extracted facts, not ASR transcript hypotheses, and there
is no real patient audio in this repository. The WisprFlow adapter is
tested against a stub fetch with synthetic audio.

**Evidence:** `evaluation/metrics.mjs` (`NOT_COLLECTED.transcriptQuality`);
`evaluation/fixtures/manifest.json` (`transcriptQuality`:
`not_collected_in_prototype`); `docs/BENCHMARKS.md` ("ASR WER/CER are
`not_collected_in_prototype`"); `apps/api/test/wisprflow.test.ts` (stub
fetch, audio bytes `"SYNTHETIC"`).

**Do not claim:** Any WER/CER number, for any language, from vendor
marketing or from another dataset.

### Q10. "What are your red-flag sensitivity and specificity?"

**Jury-ready answer:** On the synthetic fixture set only — 14 labelled
synthetic cases (`evaluation/fixtures/cases.json`), status
`scaffold_pending_collection`. Two pack states were measured, and I will
give both. Shipped bundle (all `machine_draft`): sensitivity 0/3,
specificity 0/6, unclear rate 14/14 — by design, phrase lists are not
matched and no language clears, so every case fails closed. Review-flag-
flipped harness copy (same rules, review flags flipped so the trigger and
clear branches can be exercised; no clinician signed this pack):
sensitivity 3/3 = 1, specificity 6/6 = 1, ambiguous handling 5/5 = 1,
unsupported handling 1/1 = 1, route agreement 14/14 = 1, unclear rate
5/14. Neither row is a clinical sensitivity or specificity.

**Evidence:** `tests/evaluation-metrics.test.ts` (exact expected values,
denominators, and the shipped-pack assertions); `evaluation/metrics.mjs`
(`scoreRedFlags`, `RED_FLAG_DISCLOSURE`); `evaluation/README.md`.

**Do not claim:** "100% sensitivity" without the dataset, denominator, and
pack state in the same sentence. Do not present the flipped harness pack
as the shipped product.

### Q11. "Is there an on-device speech model in the app? How big, how accurate?"

**Jury-ready answer:** No model weights are bundled or downloaded by this
app. The registry contains one metadata-only entry,
`whisper-webgpu-tiny-guarded`, graded `unverified` with
`weightsVerified: false`, behind the `VITE_LOCAL_ASR` flag. Its listed
size is unverified, and the upstream project's licence does not by itself
clear any weights. Without a verified pack, the app records audio
(on-device pathways) and transcription happens only through a configured
provider.

**Evidence:** `docs/model-provenance.md`;
`apps/web/src/models/registry.ts` (`MODEL_PACKS`, "No model weights are
bundled or downloaded by this registry").

**Do not claim:** A bundled or verified on-device ASR model, or any
per-language accuracy for that pack.

### Q12. "How accurate is medicine-strip OCR? Can it read the strip wrong?"

**Jury-ready answer:** No OCR accuracy number has been collected in this
repository — honest unknown. What exists is a Gemini OCR adapter that
returns visible label strings as plain candidates only, explicitly not
marked confirmed. OCR candidates stay unconfirmed for clinician review.
Separately, on synthetic transcript fixtures (not images), medicine
name+strength preservation was 4/4 evaluable cases (8 candidates carried
medicine metadata; only the 4 cases whose transcript actually names a
medicine are evaluable).

**Evidence:** `apps/api/src/providers/gemini.ts` (`OCR_SYSTEM_INSTRUCTION`:
"Do not mark any string as confirmed");
`tests/evaluation-metrics.test.ts` (medicine preservation: candidates 8,
evaluable 4, preserved 4, rate 1 — dataset:
`evaluation/fixtures/cases.json` transcript facts, not OCR images);
`README.md` (OCR candidates "kept unconfirmed").

**Do not claim:** An OCR error rate, or that the 4/4 transcript score is an
OCR result. Do not present read-from-photo text as confirmed.

### Q13. "How accurate is extraction and the language router? And how fast is it?"

**Jury-ready answer:** Extraction, synthetic fixtures only: precision,
recall, and F1 are 1 on 8 reference facts (8 true positives, 0 false
positives, 0 false negatives), and all 8 reference spans slice exactly to
their values. The router is a deterministic tier table, not a model: an
unsupported language/tier combination is refused with
`unsupported_language` and never forwarded to a different language; no
real-world router error rate has been measured. System speed (in-process
host measurements, not accuracy): red-flag screen 4,367.8 ops/s, p50
0.190 ms over 9,000 samples cycling the 14 synthetic cases with the
harness pack; DPDP redaction 55,534.3 ops/s, p50 0.016 ms over 30,000
samples on a 448-character corpus with 10 planted identifiers; receipt
sign 1,766.3 ops/s / verify 2,303.4 ops/s over 1,800 samples each.
Redaction on the evaluation corpus: 10/10 planted structured identifiers
removed, 0 leaked, 5/5 clean-text controls intact (12 entries).

**Evidence:** `tests/evaluation-metrics.test.ts` (extraction 8/8;
redaction 10/10, controls 5/5); `apps/api/src/providers/router.ts`
(`SUPPORTED_TIERS`, `selectLanguage` throws `unsupported_language`);
`docs/BENCHMARKS.md` (host win32/x64, Node v24.12.0, generated
2026-12-06; "system measurements, not clinical accuracy claims").

**Do not claim:** Extraction or router performance on real clinic speech,
or speed on a patient's phone — on-device latency/RAM is
`not_collected_in_prototype` (`docs/BENCHMARKS.md`,
`evaluation/metrics.mjs` `NOT_COLLECTED.onDeviceLatency`).

---

## 4. WisprFlow, cloud dependency & vendor lock-in

### Q14. "Are you locked into Wispr Flow? What happens if you switch providers?"

**Jury-ready answer:** The application calls ASR through one port
(`AsrProvider`). The WisprFlow adapter is the only file that knows the
vendor's request shape, and a test enforces that no other source file
names the vendor endpoint or constructs the adapter. The provider factory
also wires demo (fixture), Sarvam, Gemini, and Whisper modes. In
`wisprflow` mode the WisprFlow adapter itself serves only the ASR route.
Switching ASR provider means configuring a different mode/adapter behind
the same port; the clinical safety, brief, and receipt layers do not call
the vendor directly.

**Evidence:** `apps/api/src/providers/wisprflow.ts` (header: "the only
place in the codebase that knows the request shape");
`apps/api/test/wisprflow.test.ts` ("the speech-to-text port has one
door" — endpoint named only in the adapter, constructed only by the
factory, called only from `routes/providers.ts`);
`apps/api/src/providers/factory.ts` (modes demo/gemini/sarvam/whisper/
wisprflow).

**Do not claim:** Zero commercial lock-in. Pricing, retention terms, and
exit costs are not evidenced in this repository (honest unknown) — the
claim is code-level substitutability behind a port, nothing more.

### Q15. "What if WisprFlow, the network, or the key fails on the day? Is the demo fake?"

**Jury-ready answer:** The fallback order is: typed input (same flow);
then the fixture adapter (`DEMO_MODE`), stated aloud as a fixture; then
the backup video, stated as a recording. Demo mode always wins over live
configuration so the default path never touches the network. If the
WisprFlow key is absent, the factory constructs no provider and reports
not configured. The finale gate `node scripts/finale-check.mjs` proves
the offline fixture path — its header states plainly that it does not
cover a live microphone, the venue network, the WisprFlow production key,
the Android device matrix, or the backup video.

**Evidence:** `docs/finale-runbook.md` ("Fallbacks, in order" — stated
aloud requirements); `apps/api/src/providers/factory.ts` ("Demo mode
always wins"); `apps/api/test/wisprflow.test.ts` (key absent → no
construction, no calls); `scripts/finale-check.mjs` header and checks;
`scripts/demo-offline.mjs` (deletes `WISPRFLOW_API_KEY`, forces demo).

**Do not claim:** That a green finale gate proves the live WisprFlow key
works on venue Wi-Fi. READY means the offline path is ready; human items
remain (the gate prints exactly that).

### Q16. "What exactly is sent to Wispr Flow, and where does the key live?"

**Jury-ready answer:** When configured, the server sends base64 audio, the
ISO 639-1 language (script tag dropped — Hinglish is sent as `hi`), and a
synthetic demo dictionary of four words, with the key in the
`Authorization: Bearer` header only — never in the body or URL. The key
lives server-side in the operator's environment. It is never committed to
the repository and never baked into the web/Android bundle; the app talks
only to the operator's Sancho API.

**Evidence:** `apps/api/src/providers/wisprflow.ts` (request body shape,
`DICTIONARY` = ["Sancho", "ORS", "Hinglish", "Devanagari"]);
`apps/api/test/wisprflow.test.ts` (asserts no `apiKey`/`consentId` in
body, Bearer header, `hi-Latn` → `hi`);
`docs/android-build.md` ("Never bake provider API keys into the web
bundle"); `docs/finale-runbook.md` pre-flight item 2.

**Do not claim:** Live Hindi accuracy, production-key verification, or
data-retention terms for the provider — none are evidenced in this
repository (honest unknown).

---

## 5. Android readiness & F-Droid / Play path

### Q17. "Is the Android app ready? Tested on real phones?"

**Jury-ready answer:** The Capacitor shell (`org.dirgha.sancho`,
Capacitor Android 8.6.2) builds in CI: workspace packages, `cap sync`,
Gradle unit tests, abort-on-error lint, and unsigned debug+release APKs.
Simulation coverage exists via Robolectric tests (reminders, boot
receiver, session-id validation) on SDK 35 and an SDK 28 case, plus a
manual emulator workflow. Physical-device behaviour — microphone denial,
exact-alarm denial, offline queue, vault wipe, boot re-schedule — is
explicitly **not yet verified**, and the AndroidKeyStore vault has no
faithful Robolectric shadow.

**Evidence:** `docs/android-build.md` ("Verification status", "Not yet
verified", simulation tiers); `docs/licences.md` (`@capacitor/android`
8.6.2, MIT).

**Do not claim:** Device-matrix readiness or OEM behaviour. Say "CI-built
and simulation-tested; physical-device checks still open".

### Q18. "Is the release signed? Is the build reproducible?"

**Jury-ready answer:** CI release builds are unsigned — no
`key.properties` exists in CI. Signing is wired only from a git-ignored
`key.properties` pointing at a keystore stored outside the repository.
For F-Droid, F-Droid is the signer of record. CI does an in-job rebuild
hash check, which the docs state plainly is **not** F-Droid-grade proof;
that needs two independent clean checkouts producing identical APKs, which
has not been done.

**Evidence:** `docs/android-build.md` ("Release signing", "Verification
status"); `docs/fdroid-decision.md` §3.3.

**Do not claim:** "Signed release", "reproducibly verified", or update
identity for any install. Losing the keystore loses update identity —
that is documented, not hypothetical.

### Q19. "Will it be on F-Droid? What about NonFreeNet — you depend on cloud AI."

**Jury-ready answer:** F-Droid status is draft, not submitted, and no-go
until every blocker closes. The intended shape is: offline by default, no
baked-in server URL, no provider keys in the app, providers only behind
the operator's own server — so the app as specified requires no non-free
network service. That argument is written for reviewers; it is not their
decision. Open blockers include a hosted privacy-policy URL, real
screenshots (none exist yet), an untested fdroiddata recipe with
placeholders remaining, and the two-clean-checkout reproducibility proof.

**Evidence:** `docs/fdroid-decision.md` (status line, §1 product shape,
§2 NonFreeNet analysis, §3 blockers, §5 go/no-go checklist).

**Do not claim:** F-Droid acceptance, listing, or a submission date. Do
not bake a hosted endpoint or keys into a build meant for that argument —
the decision doc lists exactly those changes as invalidating it.

### Q20. "And Google Play?"

**Jury-ready answer:** Honest unknown from this repository: I found build
scripts that can produce a release APK/AAB and the signing wiring above,
but no Play listing, submission, or Play-specific verification evidence in
the repo. The documented distribution path with evidence behind it is
F-Droid (draft) plus direct/CI builds.

**Evidence:** `docs/android-build.md` (convenience scripts
`android:release`/`android:bundle`; signing section);
`docs/fdroid-decision.md` (the only store-submission document found).

**Do not claim:** Play-ready, Play-submitted, or Play-approved.

---

## 6. Business, regulatory & IP

### Q21. "What licence is the core under? Can a clinic actually use it?"

**Jury-ready answer:** The repository is Apache License 2.0. The licence
register accepts no GPL, AGPL, SSPL, or non-commercial licence in shipped
code, and `npm run licences` / `npm run notices -- --check` check direct
dependencies against that register. Enterprise-shaped controls exist in
the repo (tenant RBAC/SCIM, Postgres RLS store, CMEK helper, fail-closed
startup guards), each with a named deployment prerequisite — wiring a
clinic IdP, KMS/HSM, managed Postgres, and clinician keys is the
operator's deployment work, not a claim that a hospital runs this today.

**Evidence:** `LICENSE` (Apache-2.0, © 2026 Salik Shah and contributors);
`docs/licences.md`; `docs/ENTERPRISE_READINESS.md` (control matrix:
implemented-in-repo vs deployment prerequisite columns).

**Do not claim:** A live hospital deployment, customers, or enterprise
certifications. Container/Cloud Run manifests are ready config, "not a
claim of a live public deployment" (`SUBMISSION.md`).

### Q22. "What about the model weights — can you redistribute them? Who owns them?"

**Jury-ready answer:** There are no bundled weights to redistribute. The
single registered pack is metadata only, `unverified`,
`weightsVerified: false`; its licence note says weights require separate
verification, and the referenced upstream project's licence does not by
itself clear any weights it may point at. A pack may only be listed as
bundled/downloaded once exact source and licence text, file size and
checksum, runtime, and per-language accuracy evidence (dataset named) are
recorded and `weightsVerified` is set by whoever verified it.

**Evidence:** `docs/model-provenance.md` (current state and "Rules for
adding a pack"); `apps/web/src/models/registry.ts`;
`THIRD_PARTY_NOTICES.md` (referenced from `docs/model-provenance.md`).

**Do not claim:** Rights to any upstream weights, or that listing a pack
in the registry means it ships.

### Q23. "Certification via TwinSight? Regulatory clearance?"

**Jury-ready answer:** Honest unknown — and I will not paper over it. I
searched this repository for TwinSight and certification evidence and
found none: no certifying body, certificate, date, or scope is recorded
in the docs. What the repo does state is the negative space: Sancho is
not a medical device, makes no diagnosis/treatment claims, and clinical
regulatory clearance is listed as a deployment prerequisite. If there is
certification evidence outside this repo, it needs to be brought into the
room as a document before anyone asserts it.

**Evidence:** repo search (no TwinSight/certification record found in
`docs/`, `README.md`, `SUBMISSION.md`); `SUBMISSION.md` Scope Disclosures
("clinical regulatory clearance remain deployment prerequisites");
`AGENTS.md`; `fastlane/metadata/android/en-US/full_description.txt`.

**Do not claim:** Certification via TwinSight or any other body, regulatory
clearance, or "clinician-ready" status. Also do not describe the
review-flag-flipped evaluation pack as a clinician sign-off — the harness
says in terms that it is not one (`evaluation/metrics.mjs`).

### Q24. "Open source core — so how does this become a business? Who pays?"

**Jury-ready answer:** Honest unknown from this repository: it contains no
pricing, customer, revenue, or pilot evidence, and I will not invent a
business model on stage. What the repo evidences is the deployment shape
a paying operator would have to take on: their own server, their own IdP
and keys, managed Postgres/KMS, reviewed phrase packs signed off by
native-speaker clinicians, and external FHIR validation — i.e. the
Apache-2.0 core is the intake/governance engine, and the operator (clinic
system or integrator) supplies the regulated deployment around it. Any
claim beyond that needs documents that are not in this repo.

**Evidence:** `LICENSE`; `docs/ENTERPRISE_READINESS.md` (every row names
its deployment prerequisite); `SUBMISSION.md` Scope Disclosures (external
HAPI validation, native-speaker review, and clinical clearance are
prerequisites); `README.md` honest-scope note.

**Do not claim:** Customers, pilots, pricing, market size, or a timeline
to regulatory clearance. None are evidenced here.

---

## Claims we never make

Derived from the repo invariants above. If a slide, sentence, or answer
needs one of these to work, the sentence is wrong.

1. **No diagnosis, prescription, assessment, plan, triage, or urgency** —
   schema-rejected keys, not just discouraged words
   (`packages/core/src/case/primitives.ts`,
   `apps/api/src/providers/gemini.ts` BLOCKED_KEYS).
2. **Not a medical device / not clinician-ready.** Intake and records
   only (`AGENTS.md`; fastlane "Not a medical device").
3. **Nothing is ever called "clean" or safe from an unreviewed pack.**
   Unreviewed or ambiguous → `unclear` → clinician review
   (`evaluate.ts`, `route.ts`).
4. **Unreviewed packs fail closed.** Shipped packs are `machine_draft`;
   Tamil/Arabic are never presented as shipped-reviewed
   (`red-flags.json`, `languages.json`, `evaluation/README.md`).
5. **The flipped harness pack is not a sign-off.** Review-flag-flipped
   ≠ clinician-reviewed, ever (`evaluation/metrics.mjs`).
6. **Synthetic data is always labelled synthetic.** No real PHI, no real
   recordings, `containsPHI: false` (`evaluation/fixtures/manifest.json`).
7. **No WER/CER, no ASR accuracy, no OCR accuracy — none collected.**
   `not_collected_in_prototype` is the honest value, not a gap to fill
   rhetorically (`evaluation/metrics.mjs`, `docs/BENCHMARKS.md`).
8. **No clinical sensitivity/specificity.** Synthetic-fixture rates carry
   dataset + denominator + pack state, or they are not quoted (§3 Q10).
9. **No bundled or verified model weights.** Registry = metadata,
   `weightsVerified: false` (`docs/model-provenance.md`).
10. **No live-provider behaviour claimed from fixture tests.** WisprFlow/
    Gemini/Sarvam live calls need configured server-side credentials;
    stub-fetch tests prove request shape, not accuracy
    (`apps/api/test/wisprflow.test.ts`, `SUBMISSION.md`).
11. **OCR/photo text is never confirmed by the model.** Candidates only,
    clinician confirms (`gemini.ts` OCR instruction; `README.md`).
12. **The model never prescribes or approves.** Clinician signs; receipt
    is server-issued; pinned-key check applies when keys are configured
    (`cases.ts`, `approval-signature.ts`).
13. **Redaction is structured-only.** Aadhaar/PAN/phone/e-mail;
    free-text names/addresses are out of scope (`redact.ts`).
14. **Offline claims name their mode.** Fixture demo (0 network) ≠ live
    transcription (provider via operator server, consent-gated)
    (`demo-offline.mjs`, `android-build.md`).
15. **No keys in the repo or the bundle.** Provider keys are server-side
    env only; CI Android builds are unsigned (`android-build.md`).
16. **No signed release, no F-Droid acceptance, no Play submission, no
    F-Droid-grade reproducibility** — all explicitly open
    (`android-build.md`, `fdroid-decision.md`).
17. **No live public deployment, hospital pilot, or customer claim.**
    Manifests are ready config (`SUBMISSION.md`).
18. **No TwinSight or other certification, no regulatory clearance** —
    none evidenced in this repo (§6 Q23).
19. **Benchmarks are host system measurements, never accuracy, never
    on-device performance** (`docs/BENCHMARKS.md`).
20. **A green `finale-check.mjs` proves the offline fixture path only.**
    Live mic, venue network, production key, device matrix, and backup
    video are human items (`scripts/finale-check.mjs` header).

---

## 75-second demo narration outline

Aligned beat-for-beat to `docs/finale-runbook.md` ("The 75-second story").
Say-lines are the runbook's, quoted. The right-hand column is rehearsal
discipline, not stage patter. Fallbacks if anything fails, in runbook
order: typed input → fixture adapter stated aloud as a fixture → backup
video stated as a recording.

| Time | Show / do | Say (runbook) | Rehearsal note |
|---|---|---|---|
| 0–10s | Patient screen | "Sancho makes intake voice-first for people who cannot read or type." | Synthetic-data label and notices must be visible before speaking (pre-flight item 5; see M5). |
| 10–30s | Speak one Hindi/Hinglish request | the patient's own words | Live voice, typed fallback rehearsed (pre-flight item 3). Say which mode is live if asked (M6). |
| 30–40s | Transcript + extracted fields | "Every fact links to what she said." | Point at the original-language quote beside each fact (`demo-offline.mjs` prints `quote=` per fact). Link is to the transcript, not to ground truth. |
| 40–50s | Urgent phrase | "Red flags escalate in-process, before any model call." | Rehearse the explicit yes-answer path, not phrase-only (M1, M4). |
| 50–60s | Redaction | "Identifiers are removed before anything moves." | Show structured-identifier removal only; soften in Q&A per Q7/M3. |
| 60–70s | Clinician brief + approval | "A clinician signs; the model never prescribes." | Name exactly which signature is shown (M7). |
| 70–75s | Receipt verify (or tamper fail) | "The receipt verifies offline — and one changed byte fails." | Browser `/receipt` verifier is offline WebCrypto; tamper demo flips a field (see M7 minor note). |

Pre-flight gate before leaving (runbook): `node scripts/finale-check.mjs`
must print READY; `WISPRFLOW_API_KEY` set in the environment, never in the
repo; typed fallback rehearsed with microphone denied; backup video on
laptop and phone, playable offline. Remember the gate's own scope limit:
READY covers the offline demo, WisprFlow/config stub tests, the web
build, the two notice strings in `pathways.ts`, and asset presence — it
does not cover the live microphone, venue network, production key,
Android device matrix, or the backup video.

### Runbook mismatches found (TODO notes — runbook not edited)

- **M1 — Urgent phrase vs shipped pack.** The 40–50s beat says "Say an
  urgent phrase". With the shipped all-`machine_draft` pack, phrase lists
  are never matched, so a spoken phrase alone returns `unclear`, not
  emergency. The offline demo triggers emergency via the structured
  `q_chest_pain: "yes"` answer (`demo-offline.mjs` beat 2; shipped-pack
  sensitivity 0 on phrase-reliant fixtures, `tests/evaluation-metrics.test.ts`).
  TODO: rehearse the explicit-answer path on stage, or pre-seed the
  emergency case as the offline script does; do not promise phrase-only
  escalation as shipped.
- **M2 — One linear story vs two cases.** The table reads as one patient
  flowing routine → urgent → brief → receipt. The implemented offline
  flow uses two cases: the emergency case stops (no extraction, brief,
  or receipt), and a second routine case carries extraction, approval,
  and receipt (`demo-offline.mjs` beats 1–6). TODO: script the case
  switch/reset explicitly inside the 75 seconds, or open on the emergency
  case and cut to the routine case with a named transition.
- **M3 — Redaction beat absent from the offline path; wording overbroad.**
  `demo-offline.mjs` has no redaction step (ASR → screen → extract →
  brief → approve → receipt). Redaction exists in the Python crew runner
  (screen → redact → draft, `runner.py`) and as `redactText`, but no
  `apps/` call site was found in this read, and the pack covers structured
  identifiers only. "Before anything moves" also fails for live ASR,
  where audio is sent before any transcript exists to redact. TODO: point
  the stage at a screen/path that actually shows redaction output, and
  qualify the line to structured identifiers in the crew path.
- **M4 — "Before any model call" vs ASR.** The deterministic screen runs
  before extraction/drafting models, but a transcript must exist first:
  in live mode that is a WisprFlow (provider) call; in the offline demo it
  is a fixture. TODO: on stage, either state the offline-fixture mode or
  reword to "before any drafting model" — do not let the jury catch the
  ASR call contradicting the sentence.
- **M5 — Notice visibility vs gate scope.** Pre-flight item 5 requires
  the "Not a medical device" notice and synthetic-data label visible on
  every demo screen. `finale-check.mjs` only regex-checks
  "not a diagnosis or prescription" and "Synthetic Demo" inside
  `apps/web/src/intake/pathways.ts`; the exact "Not a medical device"
  wording was found in `AGENTS.md` and fastlane copy, not enforced as a
  web-screen string by the gate. TODO: human visual check, screen by
  screen, listed screens only — READY is not proof of visibility.
- **M6 — Production key vs READY.** Pre-flight item 2 requires
  `WISPRFLOW_API_KEY` set. The gate header excludes the production key,
  and `demo-offline.mjs` deletes it and forces fixture mode. TODO: decide
  and announce which mode is live on the day; verify the key separately
  (a stub-fetch test proves request shape, not the key).
- **M7 — "A clinician signs" vs demo approval path.** In
  `demo-offline.mjs` the approve request carries no clinician signature;
  the server issues the receipt. The pinned-key clinician-signature check
  in `cases.ts` runs only when trusted keys are configured. TODO: state
  exactly which signature the jury is looking at (clinician approval
  signature vs server-issued receipt). Minor: the tamper demo changes a
  field value (actor id / payloadHash), so "one changed byte" is
  shorthand — say "one changed field fails verification" if challenged
  (`demo-offline.mjs` tamper block; `ReceiptVerifier.tsx`).

### Adjacent evidence drift (not the runbook — fix answers, not files, today)

- `README.md` describes ``hi`, `hi-Latn`, `en` reviewed, `ta`/`ar` draft
  packs`` in its capabilities table, but the data files
  (`red-flags.json`, `languages.json`) and `evaluation/README.md` state
  the bundled pack is `machine_draft` throughout. This pack follows the
  data files and the evaluation harness. TODO for the docs owner:
  reconcile the README table; until then, never quote "en/hi reviewed"
  from the README on stage.
- The fastlane line "fixed, reviewed logic" is ambiguous against the
  `machine_draft` packs. Do not quote it as pack-review evidence.

---

## Evidence index (files this pack relies on)

Runbook and gate: `docs/finale-runbook.md`, `scripts/finale-check.mjs`,
`scripts/demo-offline.mjs`.
Clinical: `AGENTS.md`, `packages/core/src/redflags/evaluate.ts`,
`.../route.ts`, `.../pack.ts`, `.../data/red-flags.json`,
`packages/core/src/language/data/languages.json`.
Accuracy: `evaluation/README.md`, `evaluation/metrics.mjs`,
`evaluation/fixtures/manifest.json`, `evaluation/fixtures/cases.json`,
`tests/evaluation-metrics.test.ts`, `docs/BENCHMARKS.md`.
Providers/privacy: `apps/api/src/providers/wisprflow.ts`,
`.../factory.ts`, `.../gemini.ts`, `.../router.ts`,
`apps/api/test/wisprflow.test.ts`, `apps/api/src/middleware/consent.ts`,
`apps/web/src/consent/consent.ts`, `packages/governance/src/redact.ts`,
`services/dirgha_crew/runner.py`.
Android/IP/business: `docs/android-build.md`, `docs/fdroid-decision.md`,
`docs/model-provenance.md`, `docs/licences.md`, `docs/ENTERPRISE_READINESS.md`,
`LICENSE`, `SUBMISSION.md`, `README.md`,
`fastlane/metadata/android/en-US/full_description.txt`,
`apps/web/src/models/registry.ts`.
