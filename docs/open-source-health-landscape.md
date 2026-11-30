# The global open-source health landscape, and where Dirgha fits

Written 2026-11-30. Star counts, licences, and last-push dates read from the GitHub API the same day; they drift, so re-check before citing them in a submission.

The question this answers: which open-source healthcare platforms exist worldwide, does Dirgha match them, and how does Sancho integrate rather than reinvent.

---

## 1. The landscape, in four tiers

### Tier 1 — systems of record

| Platform | Stars | Licence | Last push | What it actually is |
| :--- | ---: | :--- | :--- | :--- |
| [OpenMRS](https://github.com/openmrs/openmrs-core) | 2.0k | MPL-2.0 | 2026-11-30 | The reference open-source EMR. Java/Spring, concept-dictionary data model, deployed in 40+ low-resource countries. |
| [Bahmni](https://github.com/Bahmni/openmrs-module-bahmniapps) | 160 | MPL-2.0 | 2026-11-25 | An OpenMRS distribution built for Indian district hospitals — OPD, lab, radiology, billing, stock. ThoughtWorks. The one that is actually running in the settings Dirgha targets. |
| [DHIS2](https://github.com/dhis2/dhis2-core) | 362 | BSD-3-Clause | 2026-11-30 | Aggregate/public-health reporting, not patient records. National dashboards, district rollups. |
| [EHRbase](https://github.com/ehrbase/ehrbase) | 391 | Apache-2.0 | 2026-11-30 | openEHR server. Vendor-neutral clinical models; the European enterprise answer. |
| [Medplum](https://github.com/medplum/medplum) | 2.8k | Apache-2.0 | 2026-11-30 | FHIR-first healthcare platform in TypeScript, with React components and a real server. The only modern TS-native system of record in this list. |

### Tier 2 — interoperability plumbing

| Platform | Stars | Licence | Role |
| :--- | ---: | :--- | :--- |
| [HAPI FHIR](https://github.com/hapifhir/hapi-fhir) | 2.5k | Apache-2.0 | The reference FHIR R4/R5 implementation and validator. Conformance authority for anything we emit. |
| OpenHIE | — | — | The reference architecture for national health information exchange: client registry, facility registry, shared health record, terminology service. Not a codebase; a topology worth aligning to. |

### Tier 3 — diagnostics and imaging

| Platform | Stars | Licence | Role |
| :--- | ---: | :--- | :--- |
| [OHIF Viewers](https://github.com/OHIF/Viewers) | 4.4k | MIT | Zero-footprint DICOM viewer. |
| Orthanc | — | GPL | DICOM server. |

Both solve imaging. Dirgha's camera path captures a medicine strip, not a DICOM study, so this tier is out of scope — worth saying explicitly so nobody assumes we need it.

### Tier 4 — the graveyard, which is the useful lesson

[HospitalRun](https://github.com/HospitalRun/hospitalrun-server) (882★, MIT) last pushed 2023-01. [Opal](https://github.com/openhealthcare/opal) (288★) last pushed 2023-11. Both were credible, well-liked EMR projects that stopped. They stopped because an EMR's value is the long tail of clinical configuration, not the UI — and the long tail needs hospital customers who pay for it. Any plan that says "we'll build an EMR" is competing with OpenMRS at the one thing OpenMRS has twenty years of.

---

## 2. Dirgha does not match them, and should not try

Dirgha is not a system of record. It is the **front door and the audit trail**, which every platform above lacks.

Look at what each one starts with: a record that already exists, typed by a literate clerk, about a patient who has already been seen by someone. OpenMRS, Bahmni, DHIS2, EHRbase and Medplum all assume structured input arriving in a structured language. The intake moment — an illiterate patient in a noisy OPD, in Hindi, with no network — is where they have nothing, because it is where their data model cannot help.

So the match is deliberately asymmetric, on three axes:

| Axis | The incumbents | Dirgha |
| :--- | :--- | :--- |
| Record format | FHIR R4, openEHR archetypes, concept dictionaries | **FHIR R4 bundle** — we speak their language at the boundary, and store nothing else |
| Truth standard | The clinician's typed note | **Evidence-linked**: every fact carries an audio clip and a character span it came from |
| Safety | Workflow and role permissions | **Deterministic red-flag gate before any model call**, plus server-enforced clinician approval |
| Audit | Database rows and access logs | **Ed25519-signed, BLAKE3-hashed receipts** verifiable offline by a third party |
| Access | Assumes literacy and an app | **Voice-first, phone-capable, offline-degradable** |

Read that table the other way and it names the pitch: Dirgha is the intake layer that makes an existing EMR usable by the 287 million Indian adults who cannot read. Matching OpenMRS feature-for-feature would destroy the only advantage we have.

## 3. How Sancho integrates, concretely

Ordered by value per week of work, with the effort each actually costs.

### 3.1 OpenMRS / Bahmni — a FHIR R4 handoff (highest value)

OpenMRS ships a FHIR R4 module (`openmrs-module-fhir2`), so a clinic running Bahmni can accept our bundle without a bespoke adapter on their side. Work on ours: map the brief to `Encounter` + `Observation` + `Condition` + `Provenance`, carry the receipt as a `Provenance` extension, and post it to `/ws/fhir2/R4`. Effort: one adapter plus an import test against a real `Bahmni/bahmni-docker` container — and the container is the point. An integration nobody has run is a claim, not an integration.

Why it matters for the submission: Bahmni is deployed in Indian district hospitals right now. "Our brief lands in the EMR the district hospital already runs" is a sentence a judge can verify.

### 3.2 DHIS2 — the aggregate lane (cheap, strategically loud)

Our stated scale-up is 100 encounters, then 10 districts and ~10K ASHAs. District-level reporting means aggregates, not records — DHIS2's Web API takes data element values. A nightly push of de-identified counts (encounters, red flags caught, unconfirmed OCR candidates) is a small job with a large story: it makes the pilot legible to a state health department.

### 3.3 Medplum — our own store, if a buyer wants one

Today Dirgha exports a bundle and keeps no clinical record. An enterprise hospital will ask where the data lives. Medplum is Apache-2.0, TypeScript, and FHIR-native, so standing it up behind `apps/api` is a configuration decision rather than a second data model. Defer until an actual deployment needs it; do not adopt it speculatively.

### 3.4 HAPI FHIR validator — in CI, now

The validator is the difference between "well-shaped JSON" and "a valid FHIR R4 document". Container in CI, every build. Effort: an hour.

### 3.5 openEHR / EHRbase — the European door, later

Only if an enterprise or EU buyer demands vendor-neutral clinical models. Mapping a FHIR bundle to archetypes is genuinely expensive and buys nothing in India. Keep it as a documented non-goal.

### 3.6 ABDM — not optional, but not open source

The national rail (ABHA, consent manager, health information exchange) is a government API, not a repo. The community SDKs are 3–41 stars and skeletal. Build the client ourselves against the NHA sandbox, and treat ABDM as the integration ABDM judges care about most.

### 3.7 What to skip

OHIF and Orthanc (no DICOM in our path), HospitalRun and Opal (unmaintained), and any attempt at a first-class EMR. Also skip a second clinical data model: FHIR R4 at the boundary, our own contracts inside.

## 4. The strategic shape

Three sentences that survive scrutiny:

1. Every open-source health platform is a **record** system; the intake moment in a low-literacy, low-connectivity clinic is unserved by all of them.
2. Dirgha's differentiator is not features but **provability** — deterministic safety before inference, evidence spans behind every fact, signed receipts behind every approval. None of the platforms above can make that claim, and retrofitting it into an EMR is harder than being born with it.
3. Integration therefore happens at exactly one seam, **FHIR R4 outward**, which keeps the platform's surface small enough to be trusted and portable enough to be adopted.

The corollary is uncomfortable but worth writing down: if Dirgha's FHIR output is wrong or imprecise, nothing else about the product matters to a hospital, because the record is the only thing they can see. That is why the validator lives in CI rather than in a roadmap.

---

## Sources read for this note

Star counts, licences, and last-push dates from the GitHub API, 2026-11-30. Platform roles from each project's own documentation; the OpenHIE topology from its published architecture. Nothing here is quoted from a vendor's marketing page.
