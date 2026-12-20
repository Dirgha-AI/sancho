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
| Guardrail explorer | Enumerates consent × actor × action × red-flag × pack-review states and prints the shortest bad path for each unsafe policy (`unsafe`, `photo-unsafe`, `consent-unsafe`), then a bounded pass for the repaired one | `scripts/guardrail-explorer.mjs`, `fixtures/guardrail-policies.json` |
| Generated decision table | The TS guard's decisions over the explorer's canonical grid, generated as data so the explorer's hand-mirrored `decide()` is checked row-by-row against the real `guardAction` | `scripts/make-guardrail-table.mjs`, `packages/governance/fixtures/guardrail-decision-table.json` |
| Consult guard | Guards the live `POST /v1/chat` send before any live provider call; server-derived inputs only | `apps/api/src/routes/providers.ts` (`buildChatGuardInput` / `decideChatGuard`) |
| Crew gateway guard | Guards run-level dispatch in `POST /v1/crew/run` before anything is forwarded to the sidecar; the Python per-tool guard is not wired (see gaps) | `apps/api/src/routes/crew.ts` (`buildCrewGuardInput` / `decideCrewGuard`) |
| Voice command guard | Web voice path: every voice command class runs through the guard before it executes, is held for tap confirmation, or is blocked; red-flag arbitration still runs first | `apps/web/src/voice/guardVoice.ts`, `apps/web/src/intake/machine.ts`, `apps/web/src/voice/VoiceIntake.tsx` |
| Research-plan screen | Calls the guard for `create_research_brief` and visibly blocks when consent is off | `apps/web/src/research/ResearchPlanScreen.tsx` |
| Clinician pack sign-off | Signed review records gate phrase matching per locale and exact pack hash; pending/stale/rejected/invalid records stay fail-closed | `packages/core/src/review/`, `packages/governance/src/pack-review.ts`, `apps/api/src/review/`, `apps/api/src/routes/reviews.ts`, [CLINICAL-REVIEW.md](CLINICAL-REVIEW.md) |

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

## Call sites — where the guard now runs

Every wired site builds its guard input from verified or stored sources, never
from values a caller merely asserts, and maps the decision the same way:
`refuse` with a consent reason returns the existing 403 `consent_required`;
any other `refuse` returns 403 `guardrail_refused` carrying only the guard's
closed reason codes; `clinician_review` never reaches a live model, tool or
final save — it degrades to a scripted, queued or tap-confirmation path;
`clamp` proceeds labelled as a draft; `allow` proceeds. Guard reasons are
closed category codes, never message or transcript content.

| Site | Action / source | Decision mapping | Demo-mode behaviour |
|---|---|---|---|
| Consult — `POST /v1/chat` (`buildChatGuardInput` / `decideChatGuard` in `apps/api/src/routes/providers.ts`) | `send_consult_message_to_cloud` / `model_draft`. Cloud consent from the stored-record lookup; mic/camera and red-flag state from the tenant-checked case record when a `caseId` is named, else `not_screened`; pack review derived from the bundled pack, else forced `machine_draft`; `research: false`; ASR confidence `null` (ignored for `model_draft`) | Consent `refuse` → 403 `consent_required`; other `refuse` → 403 `guardrail_refused` with reason codes; `clinician_review` → degrade to the scripted demo provider, 200 labelled with a `guard` field, live provider never called; `clamp` → live, labelled; `allow` → live | **Guard skipped entirely.** Pre-existing path unchanged: stored-consent check first, scripted provider, no `guard` field, demo emergency wording intact |
| Crew gateway — `POST /v1/crew/run` (`buildCrewGuardInput` / `decideCrewGuard` in `apps/api/src/routes/crew.ts`) | `dispatch_crew_run_to_cloud` / `model_draft`, derived exactly as consult above | Consent `refuse` → 403 `consent_required`, fired **before** the `provider_unconfigured` check so a refusal never leaks configuration state; other `refuse` → 403 `guardrail_refused`; `clinician_review` → **not forwarded**: a labelled degraded 200 (`short_circuited`, empty brief/transcript, retention note stating it was not sent to the crew provider); `clamp`/`allow` → forwarded with a byte-identical payload, labelled `result.guard` | **Guard skipped entirely.** Tenant and stored-consent checks as today, payload forwarded unchanged, no `guard` field |
| Voice (web) — `guardVoice.ts`, intake reducer, `VoiceIntake.tsx` finish | `source: "voice"` for every command class (`start`, `answer`, `confirm`, `cancel`, `submit`, `appointment`); consent re-read from stored records at finish (no longer hardcoded), pack review derived from the bundled pack, `research: false`, span/event confidence when the wire provides it, else `null` | Red-flag arbitration runs first: a `triggered` screen always yields the emergency outcome, whatever the guard said about the command (`show_emergency` itself records an `allow` — emergency help is never consent-blocked). `cancel` always executes the exit and merely records the posture — refusing a stop would trap the patient. Otherwise: `allow` → execute; `clamp` → execute as a labelled local-only draft; `clinician_review` → `requires_tap_confirmation` (the reducer holds at the existing review phase; finish saves queued for review, never as final); `refuse` → blocked with a plain-language reason (transcript marked failed in the reducer; finish does not save as screened) | No demo bypass: the guard runs in the web path as-is. The pre-existing unavailable path (no voice session available) still degrades to tap answering unchanged, and the tap `choice` path in the reducer carries no guard record — unchanged and pinned by test |
| Research plan screen (`apps/web/src/research/ResearchPlanScreen.tsx`) | `create_research_brief` / `model_draft`, `unclear` / `machine_draft` / `null`; mic/camera/cloud asserted `true`, research from the screen's toggle | `refuse` → the brief is hidden and the refusal reasons are shown; any other decision leaves the labelled demo brief visible. There is no API route behind this screen yet | The screen is itself a labelled demo replay over a synthetic fixture; demo mode does not change its guard call |

Two honest limits on the consult and crew rows: with today's data
(`model_draft` floors every send at `clamp`, and every bundled pack is
`machine_draft`), live HTTP sends land on `refuse` (triggered case) or
`clinician_review` — the `allow`/`clamp` branches are pinned at the mapping
level by unit tests, not reachable over live HTTP, and no fixture seam was
added to force them. And neither route screens the free text / transcript
server-side: red-flag state comes from the case record only (screening is
inert today anyway — phrase triggering requires reviewed packs, and none
exist).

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

## Decision table and explorer — keeping the mirror honest

The explorer does not import the TS guard; it carries a hand-mirrored
`decide()`. What keeps that mirror from silently drifting away from
`guardAction` is a generated decision table:

- **Generate / check:** `npm run guardrail:table`
  (`node scripts/make-guardrail-table.mjs`) builds `@sancho/governance`,
  imports the built `guardAction`, and writes
  `packages/governance/fixtures/guardrail-decision-table.json` — **720 rows**
  (consent 2 × actor 5 × action 4 × red-flag 3 × pack review 2 × 3 ASR
  confidence bands: high 0.95, low 0.5, missing `null`), decisions
  refuse 360 / `clinician_review` 248 / allow 100 / clamp 12, with a
  `rowsHash` over the per-row hashes. `--check` regenerates and byte-compares:
  any drift exits 1. Regenerating after a `guardrail.ts` semantic change is a
  deliberate, reviewed diff.
- **Explorer check:** `node scripts/guardrail-explorer.mjs --check-table`
  compares `decide()` against every table row and also fails on
  missing/extra/duplicate rows, dimension drift and hash drift. The check
  runs by default whenever the committed table exists, and a missing table
  when the flag is given explicitly is an error, never a skip.
- **CI:** `.github/workflows/guardrail.yml` runs, as separately attributable
  steps: the bare explorer (no install), `npm ci`, a governance build, the
  decision-table check, the explorer with `--check-table --json-out`, the
  explorer tests and the governance guardrail tests, uploading the explorer
  JSON as an artifact (`retention-days: 30`). The same chain is wired into
  the local gates as the `guardrail-explorer` step (`npm run
  guardrail:explorer`, after `lint`, before `test`).
- **Anti-vacuous guards:** a fixture must declare at least one
  `counterexample` policy *and* at least one `bounded_pass` policy, or the
  explorer exits 1 at load. The tests parse the `--json-out` report and
  assert every unsafe policy has `badCount ≥ 1` and every policy checked
  states (`statesChecked > 0`, equal to the derived 240-state product); the
  repaired policy must have `badCount == 0`. A guard that catches nothing
  therefore fails loudly instead of passing vacuously.

## Evidence, stated at the right strength

- The monotone property is tested, not proved: property tests cover every
  posture × signal pair for `tighten`, and an exhaustive 9,600-row decision
  table (consent × red flag × pack review × confidence × source × action)
  checks the invariants above (`packages/governance/test/guardrail.test.ts`).
- The explorer demonstrates the failures it prevents: under `unsafe` and
  `consent-unsafe` a model draft with no consent creates a reminder in a
  3-step path (`badCount` 2 and 1); under `photo-unsafe` a photo candidate
  creates a reminder in a 4-step path (`badCount` 1, camera consent granted
  first, no clinician gate); under the repaired policy no bad execution
  exists in any of the 240 reachable states (`badCount` 0). The committed
  fixture holds 4 policies — 3 caught, 1 passed
  (`node scripts/guardrail-explorer.mjs`). The 720-row generated table above
  is a different artefact from the 9,600-row table in the governance tests:
  the former is the explorer's canonical grid checked against `guardAction`,
  the latter is the guard's own exhaustive unit-test grid.

## What is NOT claimed

- No clinical validation, diagnostic accuracy, sensitivity/specificity or
  speech-recognition accuracy is claimed for any of this. The synthetic
  red-flag routing harness (`npm run eval-safety`) reports agreement on
  invented fixtures only; it is not clinical validation and its labels are not
  native-clinician adjudication. See [CLINICAL-REVIEW.md](CLINICAL-REVIEW.md).
- The guardrail is tested, never "proved"; property tests are not a formal
  proof and no theorem is asserted.
- Tightening can over-triage. The false-positive cost (routine cases sent to
  a clinician) is accepted deliberately and is not measured here.
- The research-plan screen is a labelled replay over a synthetic fixture; it
  is not a live research agent and its papers are invented.
- Production deployment prerequisites remain what the rest of the repository
  states: reviewed phrase packs, a pinned identity provider, managed key
  custody and a clinical pilot.
- **The Python guard twin is not wired (E4-T7).** The crew sidecar still
  applies Rule 14 only (`governance_gate`, `tools.call_tool`): no guard
  context is forwarded to it, so per-tool guard outcomes do not fire
  crew-side — the gateway guard above is run-level dispatch only. The Python
  voice agent likewise still screens and escalates without a guard call; the
  voice wiring that exists today is the web path only.
- **No ASR confidence exists on the wire today.** Consult and crew pass
  `null` (crew receives transcript text, never audio; for consult's
  `model_draft` the guard ignores it). The web voice types now carry an
  optional span/event confidence and the finish path aggregates the worst
  supplied span, but the voice agent does not emit one yet — so voice
  abstains (`clinician_review`) for every non-triggered, non-cancel command
  until the speech sidecar emits a confidence. Browser speech confidence in
  the consult composer is likewise still not captured.
- **The reminder-consent gate is a pending decision, flagged not settled.**
  The staged guard also refuses reminder creation when *no* consent
  capability is granted (`reminder_consent_missing_or_declined`, any
  source). That gate was added so the explorer mirror and the TS guard agree
  over the generated table; if the owner does not want the TS semantic
  change, the gate and its mirror revert together and the table must be
  regenerated. The wired call sites treat it as a consent reason (403
  `consent_required`), so the decision is visible in their behaviour.
- No server-side research guard exists: there is no `research_personal`
  consent kind and no brief-creation route, so the research screen's inputs
  remain partly asserted demo values (see the call-site table).
