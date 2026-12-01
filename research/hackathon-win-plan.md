# Winning plan: Build with Google Gemini (PS 03 — Customer & Frontline Voice Agents)

Written 2026-12-01 IST, with the rubric, timeline, and prize structure read from the organiser's own pages rather than remembered.

## 1. The rubric is the spec

| Criterion | Weight | What it actually rewards |
| :--- | ---: | :--- |
| Use case & business impact | 20% | A named user, a measurable before/after, a credible first customer. Not "healthcare is big". |
| **Gemini Enterprise capability** | **25%** | Visible use of the Agent Platform — Agent Runtime, sessions, memory, tracing, `adk eval` — not just a Gemini API call. |
| **Product quality & execution** | **25%** | A working thing on video. No slideware, no roadmap promises. |
| Innovation & presentation | 20% | A demo that does something other teams' demos cannot. |
| User Generated Content | 10% | The LinkedIn post. Cheapest 10% in the competition. |

Timeline, corrected against the organiser's own phase table: idea submission closes **3 Dec** (date only is published, so file by 2 Dec); **the prototype build phase ends 6 Dec**; 7–13 Dec is the evaluation window, not a submission gate; top teams announced **15 Dec**; virtual demo day **18–19 Dec**. Shortlisted teams get **$100 GCP credits**. Jury round includes Google Cloud SMEs — which means the technical claims get read by people who can tell when a "multi-agent system" is three prompts in a trench coat.

Two halves of the field will split predictably: teams that build an impressive voice chatbot with the Gemini API (strong on product, weak on Enterprise), and teams that wire Gemini Enterprise into an enterprise workflow but demo an unremarkable conversation (strong on Enterprise, weak on product). **Only a team that scores on both can win**, and both are 25% each — half the total.

## 2. Where we win

**Gemini Enterprise capability (25%) is the field's weak spot, and we already have the hard part.** The four-agent crew is designed for ADK; the invariant list is the architecture a jury recognises as enterprise-grade: deterministic gate, server-enforced approval, signed receipts, offline degradation, `adk eval` datasets. If the crew runs on the Agent Platform with tracing visible and the eval suite shown, that 25% is ours for the taking while competitors demo a WebSocket to the Live API.

**Product quality (25%) comes from one decision: the demo shows a patient, not a slide.** A spoken Hindi complaint in a noisy room, a red flag that escalates with the network unplugged, an evidence-linked brief a doctor can read in 15 seconds. Every beat is visible in one take.

**Innovation (20%) is where the phone wins.** LiveKit SIP makes the demo a phone call from a feature phone to the system — no app, no install, no literacy. No other team will have that, because it looks hard and is a config file.

**Business impact (20%) is the cheapest to win and the easiest to lose to bullshit.** Numbers with sources, one pilot commitment stated precisely ("100 encounters in 1–2 clinics in the Hindi belt"), and a real cost per encounter. Judges discount unverifiable scale claims; they reward a specific, small, true one.

**UGC (10%) is free.** A LinkedIn post tagging Google Cloud, YourStory, Hack2skill with #BuildwithGemini — posted on day one of the prototype phase and again at submission, with the demo video embedded.

## 3. The demo is the deliverable

90 seconds, one continuous take, screen recording plus phone camera:

1. **0:00–0:10** A patient speaks Hindi into a phone. No app on screen. Caption: 287M Indian adults cannot read.
2. **0:10–0:30** The agent asks two follow-ups in the same language; the transcript fills in on the clinician screen with spans.
3. **0:30–0:40** "Chest pain, breathless." The screen flips to emergency, **Wi-Fi icon shows offline**, 112 prompt appears. Voiceover: this decision ran before any model call.
4. **0:40–1:05** Switch to the safe case: medicine strip photographed, OCR candidate marked unconfirmed, four facts with evidence spans, the clinician approves, the approval is signed.
5. **1:05–1:20** The FHIR bundle imports into OpenMRS; the signed receipt verifies in a browser with no network.
6. **1:20–1:30** Tracing view: four agents, one trace, `adk eval` results on screen. Logo, contact.

The rubric text the jury reads in those 90 seconds: Enterprise capability, product execution, innovation, and impact — in that order of prominence.

## 4. What we must research before building

Each item below changes a decision, so none of it is optional reading. Ordered by how much it can change the build.

1. ~~Gemini Enterprise Agent Platform, TypeScript path.~~ **Closed: Python ADK on Agent Runtime.** TypeScript reaches Agent Runtime only through the custom-container tier; `adk eval` is Python-only in documented form and Agent Engine is Python-only. The gate becomes an in-process Python function, not a service. Citations on SAL-236 and in `submission-mechanics.md`.
2. ~~Live API limits and cost against $100 of credits.~~ **Partly closed:** the model is GA, the wall that bites is a roughly ten-minute WebSocket connection rather than the audio-session cap, and two-way talk costs about $0.023/min — so demo plus rehearsal fits inside $100 comfortably. The measured burn test still awaits a key.
3. **Chirp 3 accuracy on real Hinglish clinic audio.** No public benchmark answers this. We need 20–30 recorded synthetic clips (scripted, synthetic voices, noisy background) and a WER number we can quote — or a decision to route Indic ASR through a different path. This is the single biggest technical unknown.
4. ~~ABDM sandbox access.~~ **Closed: deck-only.** Enrolment requires HIP/HIU entity status plus health-facility registration with no published SLA. The demo shows a mocked gateway with real FHIR payloads and a real consent artefact.
5. ~~What "UGC" is scored on.~~ **Closed:** the rubric says "the reach and engagement they generate", so existence is not enough — two posts, at least one with video, planned for distribution.
6. **Prior Hack2skill winner shapes.** Two or three winning submissions from comparable editions, to see how much the jury rewards polish versus depth.
7. **PS 03's exact text** as published, to make sure every rubric phrase in our submission mirrors the organiser's own words.
8. **Submission mechanics.** Whether the repo must be public at submission, whether the demo video is uploaded or linked, and what the technical pre-screen inspects. Getting this wrong is a zero.

## 5. Final plan of action

### Phase A — Close the unknowns (Dec 1–3)

- Research items 1–3 in parallel; item 3 runs as a real fixture test, not a search.
- Freeze and re-upload the idea submission: verify the team name on slide 1, PS 03 selected, "take forward for evaluation: Yes", PDF under 5 MB. **Deadline 3 Dec; file by 2 Dec.**
- Publish the first LinkedIn UGC post (build-in-public framing), tagging the three handles.

**Exit:** idea submitted; a written answer to "TS ADK or Python ADK" with evidence; a measured ASR number; $100 credits requested if shortlisted.

### Phase B — Prototype sprint (Dec 3–6)

Two threads, non-overlapping:

- **Voice lane (SANC-2, running):** LiveKit + TS agent runtime + deterministic gate in-process + Egress; browser turn working; lazy-loaded voice route under the 200 KiB budget.
- **Enterprise lane (new thread):** crew on the Gemini Enterprise Agent Platform with tracing and `adk eval`; FHIR bundle → OpenMRS/Bahmni container import; receipt verification in the browser.
- **Telephony (inside the voice lane, timeboxed):** SIP path with a real number if a provider account lands in time; otherwise the Pipecat lane stays flagged off and the demo uses the browser microphone with a phone-shaped UI. Decide by Dec 4, not Dec 6.

**Exit:** all six demo beats exist separately and run from a cold start; the recording is a scheduling problem, not a debugging problem.

### Phase C — Submission (Dec 7–13)

- Record the 90-second demo three times, pick the take with the fewest apologies. Fallback: a screen capture with a voiceover, plus the raw takes as appendix.
- Technical pre-screen package: `adk eval` output, tracing screenshots, receipt verification, offline-mode proof, bundle size number, test counts.
- Second UGC post at submission.
- **Exit:** submission uploaded by Dec 13 with a checklist signed off, not "probably fine".

### Phase D — Finale (Dec 15–19)

Rehearse the live demo on the exact machine and network the finale uses. Live demos fail on unfamiliar audio devices and captive Wi-Fi; carry an offline recording and a local-only mode that runs with no network at all — which this product already has by design.

## 6. Risks, with the mitigation already in the architecture

| Risk | Mitigation |
| :--- | :--- |
| Credits arrive late or quotas throttle the demo | Local deterministic adapters are the default path; cloud is the enhancement. Demo works with keys unset — that is an invariant, not a fallback. |
| Live API session cap (15 min) interrupts a long demo | Demo beats are under 4 minutes total; session refresh handled in the agent runtime. |
| Indic ASR accuracy disappoints | Chirp 3 plus a constrained grammar for the intake fields; unconfirmed fields stay visibly unconfirmed, which is the product's honest posture anyway. |
| Jury reads the "multi-agent" claim as decoration | Tracing view and `adk eval` results shown on screen, not described. |
| Team name or PS mismatch in the idea submission | Verify on Dec 1, re-upload if wrong. A wrong PS is disqualifying, not penalised. |

## 7. What we will not do

No EMR features. No admin console. No multi-tenant billing. No second clinical data model. Feature breadth is how a 25%-weighted "product quality" score gets diluted into five half-built screens. The demo has six beats; everything else is a stub behind a flag, and the README says so plainly, which reads as engineering maturity rather than absence.

---

*Sources: rubric, prizes, and timeline from the organiser's event page and competition listing; Live API session limits and preview status from AI Studio docs; judging panel composition ("jury round with Google Cloud SMEs") from the event page. Star counts and licences for integrations are in `docs/open-source-health-landscape.md`.*
