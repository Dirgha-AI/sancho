# Targets: who to approach, and for what

Status: 5 December 2026. Bangalore first, because a pilot needs a site someone can drive to. Global platforms second, because they are distribution, not competition. Funders third, because a grant is a runway decision, not a strategy.

Rules for this list:

- **One ask per row.** "Partnership" is not an ask. "A two-week shadow-mode pilot in one OPD, with your clinician as accountable signatory" is.
- **A deadline is stated only where it was read.** Anything marked `[verify]` must be re-checked on the linked page before it enters a calendar. Grant dates move.
- **No cold spray.** Agents prepare the list, the evidence and the draft; a human sends and meets.
- **No external contact is authorised by this document.** The captain brief forbids contact; this is a plan, not permission.

---

## 1. Bangalore — health systems

| Organisation | Why us | Who to approach | The ask |
| :--- | :--- | :--- | :--- |
| **Victoria Hospital / Bangalore Medical College** | high-volume public OPD; the literacy and language problem is the default, not an edge case | professor of medicine / hospital administration; BMCRI innovation cell | a supervised shadow-mode study in one OPD, with a named clinician and ethics route |
| **Bowring & Lady Curzon / KC General** | same public profile, smaller; faster decision path | medical superintendent | one-week workflow observation, no patient data, to size the intake bottleneck |
| **Jayadeva Institute of Cardiovascular Sciences** | chest-pain triage is the strongest safety story we have; a cardiology OPD validates the red-flag path | head of emergency / cardiology | review of the chest-pain phrase pack by a cardiologist; then a shadow pilot |
| **NIMHANS** | tele-mental-health and code-switched speech; a research collaborator, not only a customer | Digital Health / Psychiatry faculty | joint protocol on code-switched intake; ethics submission |
| **St John's Medical College Hospital** | strong research office; urban poor catchment | research cell / community medicine | pilot site with an ethics-approved protocol |
| **Manipal Hospitals** | large private chain, Bangalore HQ; innovation procurement exists | group CIO / digital health lead | one-OPD pilot, then a chain-wide evaluation |
| **Narayana Health** | low-cost high-volume model; explicit interest in access | chief medical information officer | pilot in a secondary-care OPD; cost-per-encounter comparison |
| **Aster CMI / Sakra World** | private tertiary; multilingual patient base; telemedicine already running | COO / telemedicine head | teleconsult intake pilot with recording-consent artefact |
| **Cloudnine** | maternal care; appointments and reminders; a bounded, high-trust workflow | clinical director | follow-up reminder and intake pilot |
| **Apollo / Fortis Bangalore** | procurement is slow, but a reference logo matters later | innovation / digital health | not first. Use after a public or mid-size reference exists. |

## 2. Bangalore — public system and programmes

| Organisation | Why us | Who | The ask |
| :--- | :--- | :--- | :--- |
| **ABDM sandbox / National Health Authority** | the national rail; HIE-CM, UHI and NHCX sandboxes are live at `sbxai.abdm.gov.in` and `nhcxai.abdm.gov.in` (read 2026-12-05) | sandbox onboarding team; NHA developer forum | sandbox credentials for a HIP/HIU test entity; then a facility HFR registration through a pilot site |
| **Karnataka Health & Family Welfare Department** | state-level scale; PHC network | mission director, National Health Mission Karnataka | observe one PHC intake week; identify the ASHA/ANM workflow |
| **Karnataka Innovation and Technology Society (KITS)** | state startup programmes and grants | KITS programme office | eligibility check for a health-tech grant; introductions to state hospitals |
| **Suvarna Arogya Suraksha Trust (SAST)** | public insurance; claims data; NHCX relevance | scheme operations | not a pilot; a discovery conversation on claims friction |
| **BBMP health centres** | urban primary care; dense, walk-in population | chief health officer | one urban PHC shadow pilot |
| **Digital Square / PATH** | the market-access route for open-source global goods | India office; global goods team | map Sancho against the Global Goods Guidebook; identify the gap to a "global good" designation |

## 3. Bangalore — startups and industry partners

| Organisation | Why us | Who | The ask |
| :--- | :--- | :--- | :--- |
| **Practo** | largest Indian consumer health platform; teleconsult volume | product / clinical partnerships | intake layer for low-literacy teleconsult users; API integration |
| **Eka Care** | ABDM-native records and doctor tooling | founder / partnerships | FHIR + ABDM interop test; joint demo to a clinic chain |
| **HealthPlix** | EMR used by small clinics; the exact distribution we lack | product lead | embed Sancho intake as an optional module; revenue share |
| **Docon** | telemedicine and clinic software | founder | teleconsult intake integration |
| **Niramai / SigTuple** | Bangalore diagnostics AI; adjacent, not competing | clinical partnerships | referral workflow: our brief carries their result as an unconfirmed attachment |
| **Tricog / Dozee** | remote monitoring; post-discharge follow-up | partnerships | reminder-and-escalation pilot where a red flag routes to their monitoring desk |
| **HealthifyMe** | multilingual conversational health at scale | clinical safety lead | phrase-pack and ASR benchmark collaboration, not a clinical pilot |
| **Microsoft Research India / Google India** | research and cloud credits; both have health AI programmes | responsible AI / health leads | an evaluation grant and a technical review, not a sales meeting |

## 4. Bangalore — labs, universities, incubators

| Organisation | Why us | Who | The ask |
| :--- | :--- | :--- | :--- |
| **IISc — Computational and Data Sciences / Centre for Neuroscience** | speech, multilingual NLP, clinical signal processing | faculty in speech/ML | joint benchmark on code-switched clinic audio; a student project with real fixtures |
| **IIIT Bangalore** | health informatics and HCI; strong industry pipeline | health-informatics faculty | usability study with low-literacy participants; FHIR conformance work |
| **NCBS / inStem** | basic and translational biology; not clinical, but grant consortia | outreach office | not first. A consortium partner for a digital-health grant. |
| **St John's Research Institute** | clinical research infrastructure | director | protocol support for the shadow pilot |
| **C-CAMP** | Bangalore bio-incubator and a BIRAC BIG partner | incubation team | BIG application support; lab and clinical introductions |
| **IKP Knowledge Park** | life-science park; BIRAC partner | venture/incubation | same as C-CAMP; pick one as the BIG partner |
| **NSRCEL, IIM Bangalore** | startup programme; health-track mentors | health vertical lead | mentorship and a pilot introduction, not cash |
| **Social Alpha (Tata Trusts)** | health-tech incubator with public-health depth | health portfolio | pilot grant and a state-programme introduction |

---

## 5. Global integration partners (partners, not rivals)

| Organisation | What they own | Why integrate | The ask |
| :--- | :--- | :--- | :--- |
| **OpenMRS** | the reference open-source EMR, 40+ countries | FHIR R4 handoff means our brief lands in an EMR a district hospital already runs | a FHIR2 import test against a real container; a community talk, not a partnership MOU |
| **Bahmni** (ThoughtWorks) | OpenMRS distribution built for Indian district hospitals | the closest thing to our target site that already has a user base | joint deployment guide; one reference site |
| **Medplum** | TypeScript FHIR platform | if a buyer wants a real FHIR store, it is the shortest integration | technical validation; a hosted sandbox for the adapter |
| **HAPI FHIR** | reference validator and server | conformance credibility; CI validator | use the validator; contribute the test harness if useful |
| **Medic (CHT)** | offline-first community health at scale | ASHA/CHW workflows beyond the clinic | read for design; explore a referral handoff (AGPL: no code copied) |
| **OpenSRP / Ona** | Apache-2.0 CHW platform | same referral seam, permissive licence | integration conversation after the clinic pilot |
| **DHIS2** (HISP) | national aggregate reporting | makes a district pilot legible to the state | a de-identified nightly aggregate feed design |
| **Digital Square** | global-good market access | the route from "open repo" to "recommended product" | gap assessment against the Global Goods Guidebook |

---

## 6. Funders and programmes

| Programme | What it gives | Deadline / cadence | Status |
| :--- | :--- | :--- | :--- |
| **BIRAC Biotechnology Ignition Grant (BIG)** | up to INR 50 lakh, 18 months, proof of concept | calls announced **1 January and 1 July**, open about 45 days (read at `birac.nic.in/big.php`, 2026-12-05) | next window **1 Jan 2027**; needs a C-CAMP/IKP partner |
| **Hack2Skill · Build with Gemini** | prototype evaluation, cloud credits, visibility | prototype evaluation **7–13 Dec 2026** (internal status, 4 Dec) | submitted; shortlist pending |
| **Scaler × WisprFlow finale** | demo stage, 13 Dec, Scaler campus Electronic City | RSVP closes **9 Dec 2026**; event **13 Dec** (internal brief O36) | shortlisted; confirm attendance |
| **Grand Challenges India (BIRAC/DBT)** | mission-linked grants | periodic calls; no date asserted here — `[verify at birac.nic.in/grandchallengesindia]` | watch |
| **Wellcome Trust (via BIRAC partnership)** | translational and public-health funding | periodic; `[verify]` | watch |
| **Gates Foundation Grand Challenges** | global health innovation | periodic; `[verify]` | watch after a pilot result |
| **Digital Square Global Goods** | market access and co-investment | annual/periodic; `[verify]` | requires a deployment reference first |
| **Social Alpha / Villgro** | pilot grants and incubation | rolling/cohort; `[verify]` | apply after the first site says yes |
| **Karnataka KITS / Startup Karnataka** | state grants and introductions | scheme-dependent; `[verify]` | in parallel with the state health conversation |

A grant application is stronger with one signed pilot letter than with a better deck. The order is: pilot site -> letter -> grant. Not the reverse.

---

## 7. The first 90 days, concretely

**Days 1–30.** One public OPD observation (Victoria or Bowring) with no patient data. One cardiologist reviews the chest-pain pack. File the ABDM sandbox request. Confirm Scaler attendance. Prepare the BIG application with C-CAMP.

**Days 31–60.** Shadow-mode protocol with one site and an ethics route. IISc/IIIT-B benchmark on code-switched audio. First integration test against OpenMRS/Bahmni FHIR2. One clinic-chain conversation (Manipal or Narayana) with the shadow result in hand.

**Days 61–90.** Submit BIG on the 1 January window. Convert the shadow site to a supervised pilot with a named clinician. Publish the pilot protocol, the safety case and the receipt verifier — the evidence a second site needs.

The metric that matters is not meetings booked. It is **one named clinician at one named site who will sign a supervised-pilot protocol**.
