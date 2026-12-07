# Design-partner pilot brief (30 days, one facility)

For: a single clinic (standalone or small chain site) evaluating Sancho
voice/tap intake for walk-in patients. Sendable as-is once the bracketed
items are filled by the sender. No pricing is quoted in the pilot itself.

## The problem we solve together

Patients who cannot comfortably read or type a form describe symptoms by
speaking (or tapping), in their own language. Front-desk staff stop
transcribing paper; the clinician receives a structured brief where every
fact links to the patient's exact words, approves it, and the signed
receipt + FHIR bundle close the loop. Works offline; syncs when the
clinic's own server is reachable.

## Pilot scope (30 days)

- **One facility, one department** (suggest: general OPD intake).
- **Languages:** Hindi + English initially (Tamil/Bengali as packs are
  expert-reviewed). Tap pathway always available.
- **Deployment:** your server (Docker) preferred, or a managed pilot
  tenant in-region if you prefer zero setup. Your data stays in your
  deployment; pilot data handling agreed in writing before go-live.
- **People:** one named clinician reviewer (~30 min/day), one front-desk
  lead. We provide: deployment help, one 60-minute staff training,
  a support channel during pilot hours.

## Success criteria (agreed before day 1)

1. ≥ 80% of pilot intakes completed via voice-or-tap pathway without
   staff re-typing answers.
2. Median clinician review time measured and reduced vs. paper baseline
   (baseline captured in week 1).
3. 100% of approved intakes verify offline (signed receipt) and export
   to FHIR R4 without error.
4. Zero diagnosis/prescription claims by the system; every AI-drafted
   fact traceable to the patient's words (spot-checked weekly).

## Boundaries (non-negotiable)

- Sancho is an intake/record tool, **not a diagnostic or medical device**.
- Demo/pilot fixtures are synthetic until a written data agreement moves
  real patients onto the deployment.
- Emergency symptoms follow your existing escalation protocol; Sancho's
  deterministic red-flag checks support, never replace, that protocol.
- Exit anytime: export all cases as FHIR + JSON, we delete pilot-tenant
  data on request, no lock-in (the core is Apache-2.0).

## After the pilot

Options, in order: (a) join as a certified deployment (TwinSight
certificate for your provider/model configuration, annual), (b) move to
managed hosting, or (c) stop with your data exported. Pilot pricing, if
any, is agreed in writing before day 1 — default pilot is free-fee for
the evaluation period in exchange for the success-criteria measurements
and a reference conversation at the end.

## Sender checklist (fill before sending)

- [ ] Facility name + department: `[TODO-org]`
- [ ] Languages for pilot: `[TODO-languages]`
- [ ] Deployment choice (your server / managed pilot tenant): `[TODO-choice]`
- [ ] Named clinician reviewer + front-desk lead: `[TODO-names]`
- [ ] Start date + review date (day 30): `[TODO-dates]`
- [ ] Sender contact: `[TODO-contact]`
