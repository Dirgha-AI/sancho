# Personalised medical research plan

**Thesis:** Sancho turns a person's own case into a question they can actually
research, while a clinician keeps the pen. Voice makes this possible for
people who cannot read or type a form: the question is narrative — timeline,
triggers, adherence, family story — in the patient's own words, and the plan
is explained back by voice. Voice widens who can speak; it never widens what
the model can decide.

The screen lives at `/research`
(`apps/web/src/research/ResearchPlanScreen.tsx`). It has four steps on one
screen - consent, snapshot preview, replay brief, spoken summary - and a deterministic guard in front of the action that creates a brief.

## Step 1 — Separate research consent (live, default OFF)

Research sharing is its own consent, separate from microphone, camera and
cloud. It defaults to **off**, in plain language (English and Hindi strings;
other languages fall back to English until translated). Turning it off is not
just a preference: the screen calls `guardAction` for
`create_research_brief`, and with research consent off the guard returns
`refuse` with reason `research_consent_missing_or_declined`. The refusal is
shown on screen and the brief is not rendered. Nothing is created or sent.

## Step 2 — "What would leave this device" snapshot preview (live)

Before anything could leave, the patient sees exactly the scrubbed snapshot:

- a pseudonym-style case reference (`case_7f3a` in the replay fixture),
- the age band if known, otherwise **"not recorded"**,
- scrubbed lists (symptom categories; medicine *categories* with names
  removed),
- the question in the patient's own words.

And an explicit OFF list, always visible:

> Name, phone, email and IDs never leave this device.

The never-leave list also covers government IDs, exact address and the voice
recording itself. The preview is local: showing it sends nothing.

## Step 3 — Research brief (labelled REPLAY)

With consent on, the screen shows a brief panel labelled, in full:

> **REPLAY - recorded synthetic example**

It is a recording over a synthetic fixture
(`fixtures/research-brief.example.json`), not a live agent run. The brief
contains two candidate explanations, each with *supports* and *contradicts*
lines carrying citations, a visible evidence grade, the gaps in the snapshot,
and questions for the clinician. Its papers are **invented for the demo** —
ids such as `synthetic-t2d-001`, each marked synthetic — and no real
literature is claimed. The panel footer reads:

> Research synthesis - non-diagnostic, requires clinician verification

with the safety literals spelled out:
`diagnostic: false · prescription: false · clinicalAuthority: false · synthetic: true`.

A "Hear the summary" button reads the plain-language summary through the
same device text-to-speech path the rest of the app uses. Where the device
has no speech voices, the button is disabled with that reason shown — never
faked — and the summary text remains on screen.

## Status of each step

| Step | Status | What actually happens today |
|---|---|---|
| 1. Separate research consent | **LIVE** | Default-off toggle; the guard refuses `create_research_brief` while it is off |
| 2. Snapshot preview (what leaves / never leaves) | **LIVE** | Renders the scrubbed snapshot and OFF list locally; sends nothing |
| 3. Research brief with citations, gaps, clinician questions | **REPLAY** | Recorded synthetic example with invented papers, labelled on screen |
| 4. Spoken summary | **LIVE where the device allows** | Device text-to-speech; disabled with a stated reason when unavailable |
| Live literature retrieval behind consent + guard | **ROADMAP** | Not built in this repository; requires reviewed packs and a clinician-verified workflow |
| Clinically reviewed phrase packs for spoken routing | **ROADMAP** | All bundled packs remain `machine_draft`; spoken cases fail closed to clinician review |

## Consent, de-identification and the firewall, in one paragraph

Research consent is separate from every other consent in the app and defaults
off. The only thing that may leave the device under it is the scrubbed
snapshot previewed in Step 2: pseudonym-style reference, age band or
"not recorded", symptom and medicine categories, and the patient's question
in their own words. Names, phone numbers, email addresses, government IDs,
exact addresses and voice recordings never leave. The guard is the firewall
enforcement point in this build: no research consent, no brief — and even
with consent, a model-drafted brief is held at `clinician_review`, because
the clinician keeps the pen (see [`GUARDRAILS.md`](GUARDRAILS.md)).

## What is NOT claimed

- No live research agent, literature search or real citations exist in this
  build; the brief is a labelled replay and its papers are invented.
- No diagnosis, prescription or clinical authority: the safety literals on
  screen are `false / false / false`, and the synthesis is explicitly
  non-diagnostic pending clinician verification.
- The replay case is a separate synthetic case. It is not continuous with the
  intake flow and not the clinician demo case.
- No de-identification guarantee beyond the snapshot shown: free-text the
  patient dictates can contain identifying detail, which is why the preview
  is shown and research consent defaults off. Production use would need a
  reviewed redaction and consent workflow with a clinical pilot.
- Spoken summaries depend on device voices; where unavailable, the button is
  disabled and says so.
