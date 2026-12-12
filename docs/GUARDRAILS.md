# AI guardrails — Detective, Guard and Bridge in Sancho terms

Sancho's AI components are allowed to be wrong in one direction only: they may
guess, draft and abstain, but they may not decide anything that matters. Three
roles keep that true:

- **The Detective guesses.** Speech recognition, a medicine-strip photo read,
  a machine-drafted phrase pack and a language-model draft are all fallible.
  Each produces a *candidate*, labelled with where it came from
  (`voice`, `tap`, `photo_candidate`, `model_draft`, `clinician`).
- **The Guard decides, in plain rules, with no AI inside.** Before an action
  runs, deterministic code classifies it. Rules decide urgency (the red-flag
  screen before any model), whether consent exists for the capability being
  used, and whether a clinician must look first. Nothing learned, sampled or
  networked participates in the decision.
- **The Bridge only tightens.** Detector signals — low speech confidence, a
  machine-draft pack, a model draft, a photo candidate — are fed through
  `tighten(posture, signal)`, which can only *raise* the restriction. A signal
  can send a case to a clinician; it can never talk the guard out of doing so.
  "I don't know" is a first-class outcome: the guard abstains to
  `clinician_review` instead of guessing.

The closing rule of the demo is the whole design in one line:

> Rules decide urgency. The model drafts. The clinician decides.

## Where the pieces live

| Piece | Role | Where |
|---|---|---|
| `guardAction(input)` | Pre-action decision: `allow < clamp < clinician_review < refuse`, with reason codes | `packages/governance/src/guardrail.ts` |
| `tighten(posture, signal)` | Monotone bridge: detector signals raise the posture or leave it; they never lower it; unknown signals fail closed to `refuse` | `packages/governance/src/guardrail.ts` |
| Red-flag screen | Urgency before any AI; `triggered` refuses every non-emergency action | `packages/core/src/redflags/` (unchanged) |
| Rule 14 tool gate | The existing signature gate for clinical tool calls; unchanged by this layer | `packages/governance/src/policy.ts` |
| Guardrail explorer | Enumerates consent × actor × action and prints the shortest bad path for an unsafe policy, then a bounded pass for the repaired one | `scripts/guardrail-explorer.mjs`, `fixtures/guardrail-policies.json` |
| Research-plan screen | Calls the guard for `create_research_brief` and visibly blocks when consent is off | `apps/web/src/research/ResearchPlanScreen.tsx` |

## The hard rules (fail closed)

- A **triggered** red flag refuses every non-emergency action. The emergency
  route itself is never refused.
- A **model draft** is clamped by construction and can never proceed past
  `clamp` on its own; a consequential model draft (a reminder, a research
  brief, an approval) goes to `clinician_review`.
- A **photo candidate** can never become an instruction: OCR text from a
  medicine strip stays an unconfirmed candidate for a clinician until a
  clinician confirms it.
- **Missing or declined consent blocks only its own capability**: microphone
  for voice input, camera for photo candidates, cloud consent for cloud
  actions, and the separate research consent for research actions.
- **Machine-draft spoken input** goes to `clinician_review`, and a
  machine-draft pack can never clear a red flag to "negative by answer".
- **Low or missing speech confidence on voice input abstains** to
  `clinician_review`. Tap input has no confidence to distrust, so speech
  confidence never changes a tap decision — the tap mirror is always there.

Unclear or unscreened red-flag states also abstain to a clinician. Unknown
sources, pack states or actions from untyped callers are refused, not allowed.

## What this layer does not replace

`guardAction` is deliberately small. It sits *before* the existing machinery
and does not loosen any of it: the red-flag screen still runs before any
model, Rule 14 still requires a verified clinician signature for clinical
tool calls, and a reminder still appears only from a clinician approval.

## Tradeoff table — the measured price of safety, stated plainly

| Guardrail | What it costs | What remains available |
|---|---|---|
| Low/missing ASR confidence → `clinician_review` | Spoken routing is unavailable until phrase packs are clinically reviewed and speech recognition is validated in clinic noise | Tap mirror on every spoken question; the case still reaches the clinician queue |
| Machine-draft packs → spoken input reviewed by a clinician | Every bundled pack, including English, is `machine_draft` today, so spoken cases fail closed as `unclear`, never `safe` | Explicit tap answers route normally; unclear cases are queued, not dropped |
| Model drafts clamped | A draft cannot create a reminder or a brief on its own | The clinician sees the draft with its source quotes and decides in two steps |
| Photo candidates never become instructions | A medicine-strip read needs a human confirmation tap | The candidate is shown, labelled unconfirmed, beside the clinician brief |
| Research consent off → brief refused | No research brief is created at all | The local snapshot preview still shows exactly what *would* leave the device |
| Monotone tightening only | Over-triage is possible: a noisy room can push a routine case to a clinician | That is the intended failure direction — a human reviews, nothing is silently cleared |

## Evidence, stated at the right strength

- The monotone property is tested, not proved: property tests cover every
  posture × signal pair for `tighten`, and an exhaustive 9,600-row decision
  table (consent × red flag × pack review × confidence × source × action)
  checks the invariants above (`packages/governance/test/guardrail.test.ts`).
- The explorer demonstrates the failure it prevents: under an unsafe policy a
  model draft with no consent creates a reminder in a 3-step path; under the
  repaired policy no bad execution exists in any of the 240 reachable states
  (`node scripts/guardrail-explorer.mjs`).

## What is NOT claimed

- No clinical validation, diagnostic accuracy, sensitivity/specificity or
  speech-recognition accuracy is claimed for any of this.
- The guardrail is tested, never "proved"; property tests are not a formal
  proof and no theorem is asserted.
- Tightening can over-triage. The false-positive cost (routine cases sent to
  a clinician) is accepted deliberately and is not measured here.
- The research-plan screen is a labelled replay over a synthetic fixture; it
  is not a live research agent and its papers are invented (see
  [`PERSONAL-RESEARCH-PLAN.md`](PERSONAL-RESEARCH-PLAN.md)).
- Production deployment prerequisites remain what the rest of the repository
  states: reviewed phrase packs, a pinned identity provider, managed key
  custody and a clinical pilot.
