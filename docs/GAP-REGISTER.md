# Sancho gap register

Status: 5 December 2026. Scope: everything between the working prototype on `sancho/main` and clinical infrastructure a clinic can run. A row is closed only by a merged, verified change — not by a plan.

Severity: **P0** blocks a first clinic pilot; **P1** blocks a second site or a paying contract; **P2** needed for an enterprise or public-programme buyer.

Verdict: **integrate** (adopt a maintained component), **build** (our differentiator or no maintained option), **buy** (contract, licence or service), **partner** (another organisation must act).

---

## 1. Register

| ID | Capability | Sev | Why it blocks a clinic | Verdict | Candidate / route | State today |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| R1 | Identity: patient, clinician, organisation | P0 | No clinician identity means no accountable signature; no org identity means no tenant isolation a hospital will accept | integrate + build | Keycloak (Apache-2.0) for OIDC; OpenFGA (Apache-2.0) for relationship authorisation; `smart-on-fhir/client-js` (Apache-2.0) for SMART launch. Build the org -> facility -> clinician mapping. | tenant header only (`apps/api/src/middleware/tenant.ts`); no OIDC |
| R2 | FHIR resource store | P1 | A hospital asks where the record lives; an export-only bundle has no answer | integrate | Medplum (Apache-2.0, TypeScript) behind the API, or HAPI FHIR (Apache-2.0, Java) as a separate service. Decide only when a deployment needs it. | export only (`packages/core/src/fhir.ts`) |
| R3 | Terminology licensing and service | P0 | Coded data without a licence is a legal defect, not a feature | buy + integrate | LOINC is free of charge under its own licence (attribution, no relicensing); SNOMED CT needs an affiliate/member licence, administered in India through the NRC; ICD-10/11 sit under WHO terms. No open dataset may be redistributed. Serve codes through Medplum/HAPI terminology, not a home-grown table. `[verify each licence at signing]` | none |
| R4 | ABDM / ABHA / HPR | P0 for India public work | A district hospital and a state programme will ask for ABDM; without it the record does not cross the fence | build (thin adapter) + partner (registration) | NHA sandbox (HIE-CM, UHI, NHCX). No maintained TypeScript SDK exists; community SDKs are 3–41 stars. Build the client to the published API flow. HFR facility registration is an organisational step. | mocked seam only (`research/submission-mechanics.md` §5) |
| R5 | HL7 v2 inbound (labs, HIS) | P1 | Most Indian lab analysers and many HIS speak v2, not FHIR | integrate | NextGen Connect / Mirth Connect (MPL-2.0, read from `LICENSE` on 2026-12-05) as a **separate process**; map ORU^R01 -> `Observation`/`DiagnosticReport` | absent |
| R6 | DICOM / imaging | P2 | Not on the current care path; a medicine-strip photo is not a study | partner / explicitly out of scope | Orthanc is GPL-3.0 and dcm4che is MPL-1.1; either is read-only for design. Integrate the hospital's PACS if a buyer demands imaging. | absent, and declared a non-goal |
| R7 | Telemedicine (SFU, recording, low bandwidth) | P0 | A clinic call that drops on 3G, or records without consent, is unusable | integrate (already present) | LiveKit server/SDK (Apache-2.0) and Pipecat (BSD-2-Clause); local egress only. Gaps: TURN for restrictive networks, bandwidth ladder, recording-consent artefact, per-call receipt. | voice lane in `infra/voice`; telephony profile needs a SIP trunk |
| R8 | Multilingual, code-switched ASR | P0 | Hinglish in a noisy OPD is the actual input; a demo in quiet English proves nothing | integrate + measure | sherpa-onnx (Apache-2.0) for on-prem/Android; whisper.cpp (MIT) or faster-whisper (MIT) server-side; hosted Indic providers behind the existing port. Adopt only after WER is measured on clinic audio. | provider ports exist (`apps/api/src/providers`); no clinic-audio benchmark |
| R9 | Prescriptions and pharmacy | P1 | A brief that cannot become a lawful prescription is a triage tool, not a clinic system | build | FHIR `MedicationRequest` behind the existing Ed25519 gate; pharmacy hand-off later. Telemedicine practice rules limit what may be prescribed remotely — counsel must confirm the list. | approval gate exists; no dispensing or pharmacy link |
| R10 | Labs and results | P1 | A clinic expects results to come back to the encounter | integrate | Mirth (R5) inbound; FHIR `DiagnosticReport`; clinician acknowledgement recorded | absent |
| R11 | Payments / UPI | P2 | A private clinic needs collection; a public one does not | integrate | Razorpay Node SDK (MIT) or Stripe; UPI as a method. Build reconciliation and refund policy, not the rail. | absent |
| R12 | Audit and break-glass | P0 | An auditor asks who saw what, and why an override was legitimate | build + integrate | Dirgha ledger and receipts are the spine; build time-bound, reason-coded break-glass that itself emits a receipt; OpenTelemetry (Apache-2.0) for traces, PHI-scrubbed. | audit events in store; no break-glass |
| R13 | Encryption at rest and key management | P0 | A stolen clinic box must not yield records | build | Per-tenant envelope keys, KMS/HSM, rotation, encrypted backups. A CMEK manager exists (`apps/api/src/crypto/cmek-manager.ts`) but is not a complete key lifecycle. | partial |
| R14 | Retention and erasure | P0 | DPDP erasure and clinical retention pull in opposite directions; the clinic needs a defensible policy | build | Retention schedule per record class; scheduled deletion with audit; legal hold; export-before-delete. | absent |
| R15 | De-identification | P1 | Research, DHIS2 rollups and model training all need it; ad-hoc masking leaks | integrate + build | Microsoft Presidio (MIT) as a sidecar for detection; Arniko/Dirgha rule packs for policy. Never put Presidio in the emergency path. | redaction exists (`packages/core/src/privacy`, `packages/governance/src/redact.ts`); no k-anonymity service |
| R16 | Device attestation | P2 | A clinician console on an unmanaged phone is a credential-theft path | integrate | Play Integrity / App Attest adapters; degrade to password + OTP, never fail open. | absent |
| R17 | Offline-first sync | P1 | Two devices in one clinic must converge without losing an encounter | integrate + build | Dexie (Apache-2.0) already queues; ElectricSQL (Apache-2.0) or CouchDB (Apache-2.0) for server sync. Conflict policy must be explicit and tested. | encrypted IndexedDB queue exists; no multi-device sync |
| R18 | App surfaces: patient, clinician, admin/ops | P0 | A clinic cannot onboard staff or configure a facility from a demo screen | build | Patient PWA and clinician console exist. Build admin/ops: facilities, staff, roles, consent defaults, retention, audit export, device status. | patient + clinician only |
| R19 | Scheduling | P2 | Follow-up appointments are expected, but not on the critical path | integrate | Cal.com is AGPL-3.0: use it as an unmodified hosted service under a DPA, or legal review before self-hosting. Do not fork it into the product. | absent |
| R20 | Notifications (SMS/email/WhatsApp) | P2 | Reminders improve outcomes; a leak by SMS is a breach | integrate | Resend or SES for email; an Indian SMS/WhatsApp provider under DPA. Consent per channel; no PHI in the message. | absent |
| R21 | Observability and error tracking | P1 | You cannot operate a clinic box you cannot see | integrate | OpenTelemetry traces/metrics; GlitchTip (MIT) self-hosted for errors, or a hosted tracker under DPA. Scrub identifiers before export. | logs only |
| R22 | Backup, restore and disaster recovery | P0 | An untested backup is a rumour | integrate + build | pgBackRest (MIT) or provider snapshots; quarterly restore drill; documented RPO/RTO per topology. | absent |
| R23 | Clinical review of language packs | P0 | An unreviewed Hindi red-flag phrase can miss a heart attack | partner (human) | Independent clinician signs the phrase pack per language. `REVIEWED_PACK` is false in `infra/voice/agent/sancho_voice/gate.py`; spoken escalation stays off until signed. | tap path safe; spoken escalation gated |
| R24 | Multi-tenant isolation proof | P0 | One clinic seeing another's patient ends the company | build + verify | RLS exists in `postgres-rls-store.ts`; add adversarial cross-tenant tests and an external pen test before a pilot. | implemented, not independently tested |
| R25 | Data residency | P1 | Indian public buyers require in-country processing | buy | `asia-south1`/`asia-south2` region, in-country backups, sub-processor list. Contractual before technical. | not configured |
| R26 | Consent artefacts (ABDM + recording) | P0 | An exchange without a consent artefact is unlawful, and a recorded call without one is worse | build | Model consent as a first-class case artefact with scope, purpose, expiry, revocation; bind to receipt. Align fields with ABDM consent. | per-permission UI flags only |

---

## 2. Licence register for candidates

Read from the repository's own `LICENSE` file or the GitHub licence API on **2026-12-05**. Re-check before adoption; a star count is not a licence.

| Component | Licence (source read) | Verdict under `factory/POLICY.md` |
| :--- | :--- | :--- |
| Keycloak | Apache-2.0 (GitHub API) | usable; pin version, NOTICE |
| OpenFGA | Apache-2.0 (GitHub API) | usable; pin version, NOTICE |
| Medplum | Apache-2.0 (GitHub API) | usable; pin version, NOTICE |
| HAPI FHIR | Apache-2.0 (GitHub API) | usable; pin version, NOTICE |
| HAPI validator wrapper | Apache-2.0 (GitHub API) | usable; CI container, pin digest |
| NextGen Connect (Mirth) | MPL-2.0 (LICENSE, `development` branch) | usable as a separate process; disclose file-level modifications |
| OpenMRS core / FHIR2 / esm-core | MPL-2.0 (LICENSE files) | usable; file-level obligations |
| Bahmni core | MPL-2.0 (LICENSE) | usable; file-level obligations |
| OpenSRP server core | Apache-2.0 (LICENSE) | usable; pin version, NOTICE |
| DHIS2 core | BSD-3-Clause (GitHub API) | usable; retain notice |
| LiveKit server / agents | Apache-2.0 (GitHub API) | already used; pin image digest |
| Pipecat | BSD-2-Clause (GitHub API) | already used; retain notice |
| sherpa-onnx | Apache-2.0 (GitHub API) | usable after accuracy test |
| whisper.cpp / faster-whisper | MIT (GitHub API) | usable after accuracy test |
| Presidio | MIT (GitHub API) | usable; sidecar only |
| Razorpay Node SDK | MIT (GitHub API) | usable; pin version |
| ElectricSQL | Apache-2.0 (GitHub API) | usable; evaluate size/fit |
| Dexie | Apache-2.0 (GitHub API) | already used |
| OpenTelemetry | Apache-2.0 | usable; scrub before export |
| Cal.com | AGPL-3.0 | **do not copy or ship**; hosted service under DPA or legal review |
| OpenEMR | GPL-3.0 (GitHub API) | **do not copy**; read for workflow design |
| Medic CHT | AGPL-3.0 (GitHub API) | **do not copy**; read for offline-CHW design |
| Orthanc | GPL-3.0 | **do not copy**; PACS integration only |
| dcm4che | MPL-1.1 (LICENSE.txt) | read; adopt only as a separate service with disclosure |
| HospitalRun / Opal | MIT | unmaintained; do not build on |

Every adoption adds a row to `docs/licences.md` and `THIRD_PARTY_NOTICES.md` in the same change. `npm run licences` and `npm run notices` enforce the first half of that sentence.

---

## 3. Sequencing

**P0 before a pilot (in order):** R1 identity -> R24 isolation proof -> R12 break-glass -> R13 keys -> R14 retention -> R26 consent artefact -> R18 admin console -> R22 restore drill -> R23 clinical sign-off. R3 and R25 are contracts, not code: start them in parallel, because they take longer than the engineering.

**P1 before a second site:** R2 FHIR store, R5/R10 lab loop, R7 telemedicine hardening, R8 ASR benchmark, R15 de-identification, R17 sync, R21 observability, R9 prescriptions.

**P2 on contract:** R6 imaging, R11 payments, R16 attestation, R19 scheduling, R20 notifications.

Two rules for this register. A row may not move to "done" on a code merge alone — it needs the acceptance command named in its worker brief. And no row is closed by a partner's promise; ABDM access, SNOMED licensing and clinical sign-off are only real when the document or credential exists.
