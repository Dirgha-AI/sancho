# Sancho compliance

Status: 5 December 2026. This is an engineering and strategy document, not legal advice. Every "compliant", "certified" or "approved" below is a claim with an evidence requirement, and none of them is true today.

The rule this document exists to enforce: **nothing in the product, the deck or the README may claim a status we have not earned from the body that grants it.** A pilot is won on honesty about what is built; it is lost the day a hospital's compliance officer finds an overclaim.

---

## 1. Claims ledger

| Claim | May we say it today? | Why | Evidence required before it changes |
| :--- | :--- | :--- | :--- |
| "Engineering prototype on synthetic data" | **yes** | true, and stated in `README.md` | — |
| "Deterministic red-flag rules run before any model" | **yes** | code path in `packages/core/src/redflags`; test suite | keep the test green |
| "Approvals are Ed25519-signed and verifiable offline" | **yes** | `packages/governance`, browser verifier | signed test vectors published |
| "FHIR R4 document bundle export" | **yes, with the qualifier "structurally validated"** | `scripts/validate-fhir.mjs` is a structural check | official HAPI validator in CI, then say "validated" |
| "DPDP-aware" | **yes, if defined exactly as §3** | see §3 | never shorten it to "DPDP compliant" |
| "HIPAA compliant" | **no** | HIPAA has no certification; compliance is an operating posture plus BAAs | counsel-reviewed policies, BAAs, risk analysis, audit — a US covered entity's determination |
| "HITRUST certified" | **no** | HITRUST CSF is a paid, audited certification | assessor, scope, report |
| "CDSCO approved" | **no** | no application, no licence | CDSCO licence for the specific device and site |
| "CE marked" / "MDR compliant" | **no** | no notified body, no clinical evaluation | EU MDR conformity assessment |
| "Clinically validated" | **no** | no prospective study, no clinical sign-off | protocol, ethics approval, results |
| "Works in a real clinic" | **not yet** | only synthetic data and demo deployments | supervised pilot report with a named site |

Two phrases are banned from sales copy until the corresponding row flips: "hospital-grade" and "compliance-ready". Both are unfalsifiable and both invite the question that ends the meeting.

---

## 2. What certification actually means, per market

### India

**DPDP Act 2023.** Sancho would be a data fiduciary for the records it decides the purpose of, and a data processor where a hospital directs it. Obligations that touch engineering: notice and consent, purpose limitation, data minimisation, accuracy, storage limitation, erasure on withdrawal, grievance redressal, breach intimation, and security safeguards. Significant-data-fiduciary duties (DPIA, audit, algorithmic due diligence) apply above a threshold the government sets. The Rules and their phased commencement dates are `[verify with counsel — do not rely on a secondary summary]`.

What this means in code: purpose-bound consent artefacts (gap R26), retention and erasure (R14), breach detection and an incident path (R21), and a data-processing agreement with every sub-processor (R25). None of those is a certificate; they are controls an auditor can inspect.

**CDSCO / SaMD.** Software that is intended for diagnosis, treatment, prevention or monitoring of a disease is a medical device under the Medical Devices Rules, 2017, with a risk class from A to D. Intake, triage and a clinician brief sit close to that line; a red-flag router that tells a patient to seek emergency care is a safety function, not a wellness feature. Classification is a regulator's decision, not ours: `[verify the class and the applicable pathway with a CDSCO consultant before filing]`. A licence is site- and device-specific. There is no "CDSCO approved" state today, and no amount of engineering creates one.

**Telemedicine.** The Telemedicine Practice Guidelines, 2020 (now under the NMC framework) govern remote consultation: who may consult, what may be prescribed remotely, and which categories require an in-person examination. Sancho's telemedicine lane must encode those limits as policy, not leave them to clinician memory. `[verify the current guideline text and the scheduled-drug restrictions with counsel]`.

**ABDM.** The national rail is operated by the National Health Authority. A participant registers a facility in HFR and acts as a Health Information Provider (HIP) or Health Information User (HIU); exchange happens against a consent artefact held by a consent manager. Sandbox access is not production access. Credentials, entity registration and a data-processing agreement are organisational steps with no published SLA.

### United States

**HIPAA.** There is no certificate. A covered entity or business associate must implement the Security Rule, the Privacy Rule and the Breach Notification Rule, and a vendor touching PHI needs a BAA. "HIPAA compliant" in a pitch is a red flag to an experienced buyer. What we can honestly do: publish a security whitepaper, sign a BAA, complete a risk analysis, and let the covered entity decide.

**HITRUST CSF.** A certifiable framework widely demanded by US health systems. It is expensive, scoped, and audited by an authorised assessor. It is a later-stage investment, not a pilot prerequisite.

**FDA and clinical decision support.** The 21st Century Cures Act narrowed FDA oversight of certain clinical decision support, but software that drives diagnosis or treatment, or that a clinician cannot independently review, remains device software. Intended use is the pivot. `[verify the CDS criteria against the current FDA guidance with regulatory counsel]`. A 510(k) or De Novo path is a funding and timeline decision, not a sprint task.

### European Union

**GDPR.** Health data is special-category data: a lawful basis plus an Article 9 condition, a DPIA for high-risk processing, a record of processing, processor contracts, and data-subject rights including erasure and portability. There is no general "GDPR certificate"; Article 42 certifications exist but are not a market entry requirement.

**MDR.** A CE mark for a medical device requires a qualified person, a quality management system (ISO 13485 in practice), a clinical evaluation, post-market surveillance, and a notified body for most classes. Software as a medical device follows the same route. **AI Act.** A medical device that is an AI system is likely high-risk under the Act's product-safety annex; the obligations stack on top of MDR. Timelines and delegated acts are `[verify]`.

### What none of this changes

No regulator certifies a demo. The fastest honest path to revenue is a supervised pilot where the clinic remains the decision-maker, the data is minimised, and the system is explicitly not making a diagnosis. That is also the safest engineering posture: every claim above maps to a control we can build and test.

---

## 3. "DPDP-aware" — the exact definition

Use the phrase only with this footnote:

> **DPDP-aware** means the software implements purpose-bound consent capture, per-channel data-sharing toggles, identifier redaction before logs and URLs, a retention schedule with erasure, and an exportable audit trail, so that a data fiduciary can meet its DPDP Act 2023 obligations using the product. It does **not** mean Sancho is certified, audited or legally determined to be compliant.

Implemented today: per-permission consent toggles; identifier redaction (`packages/core/src/privacy`, `packages/governance/src/redact.ts`); tenant isolation in Postgres; audit events; no PHI in API paths. Missing: purpose-bound consent artefact, configurable retention, erasure workflow, breach workflow, DPA templates. Those are R26, R14 and R21 in the gap register.

---

## 4. The honest path to a first clinic pilot

| Stage | What happens | What we may claim | Gate |
| :--- | :--- | :--- | :--- |
| 0. Synthetic demo | current state; no patient data | prototype claims in §1 | none |
| 1. Shadow mode | Sancho runs beside paper/EMR on real encounters but produces no instruction the clinic acts on; data minimised; explicit research/quality basis | "evaluated in shadow mode at <site>" with the site's written approval | clinic sign-off, DPIA, data-processing agreement, incident plan |
| 2. Supervised pilot | clinician uses the brief and signs approvals; red-flag routing active; no autonomous action; weekly review | "supervised pilot", with metrics and a named accountable clinician | ethics/IRB if research; security review; restore drill |
| 3. Limited production | agreed scope, retention and SLA; break-glass and audit export exercised | "in production at <site>, scope <x>" | contract, insurance, support rota, pen test |

Do not skip stage 1. It is where the ASR benchmark, the phrase-pack review and the workflow fit are actually tested, and it is the only stage where a mistake costs a conversation rather than a patient.

---

## 5. What requires a human, and which human

| Item | Who | Why engineering cannot close it |
| :--- | :--- | :--- |
| DPDP notice, consent text, DPA, cross-border position | Indian privacy counsel | statutory interpretation and contractual liability |
| CDSCO classification and device licence | regulatory consultant + CDSCO | a regulator grants it |
| Telemedicine prescribing limits | clinician + counsel | clinical judgement and law |
| Red-flag phrase packs per language | independent clinician | clinical accountability; `REVIEWED_PACK` stays false until signed |
| ABDM entity registration and credentials | clinic/NHA + ops | facility identity and government approval |
| HITRUST / ISO 27001 / SOC 2 | accredited assessor | independent audit |
| CE marking | notified body + QMS lead | conformity assessment |
| Pen test and threat model sign-off | external security firm | independence |
| Research ethics | IRB/ethics committee | approval to involve patients |
| Insurance and indemnity | broker + counsel | financial risk transfer |

The captain's job is to keep that table visible. An engineer who says "we can just add a checkbox" for any row above is wrong, and the error is expensive.

---

## 6. Incident posture (minimum before stage 2)

1. A named incident owner and a one-page runbook, tested once.
2. Breach detection on access anomalies; clock-synchronised logs; 72-hour GDPR and DPDP intimation paths drafted with counsel.
3. Ability to revoke a clinician key and re-issue without losing the audit trail.
4. Ability to export one patient's records and delete them, with a receipt for the deletion.
5. A public security contact and a disclosure policy (`SECURITY.md`).

None of these is certification. All of them are what a clinic's compliance officer will actually ask for in the first meeting.
