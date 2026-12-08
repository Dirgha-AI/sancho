# Voice call compliance checklist

**Status:** Draft for clinic counsel/DPO, clinical leadership, security, and Sancho engineering review. This is an operational checklist, not legal advice. Items marked **Counsel-review** require a qualified lawyer or the clinic's Data Protection Officer to decide.

**Date:** 2026-12-08

**Scope:** Sancho intake over LiveKit WebRTC and SIP, including browser, Android, and PSTN calls. India is the default pilot jurisdiction. US HIPAA controls apply only if a US deployment involves a covered entity or business associate and protected health information (PHI).

**Product boundary:** Sancho collects information, routes possible emergencies, and prepares a draft for a human clinician. Sancho does not diagnose, prescribe, or replace an RMP's judgement. The Telemedicine Practice Guidelines state that AI/ML platforms may not counsel patients or prescribe medicines; only an RMP may do so, and the final counselling or prescription must be delivered directly by the RMP. [S5]

**Decision reference:** `docs/decisions/0002-voice-media-plane.md` is a proposed decision. It does not enable production voice. The standalone API still sets `livekit: null`, and `services/voice-agent/` is a non-live worker skeleton.

---

## 1. Legal and policy baseline

| Source | What this checklist takes from it |
|---|---|
| DPDP Act, 2023 | Processing requires consent or a "certain legitimate use"; notice and consent must be specific and provable; the Data Fiduciary remains responsible for processors; rights, erasure, breach, and transfer rules apply. [S1] |
| DPDP commencement notification and 2025 Rules | Most substantive Act provisions and Rules 3, 5–16, 22, and 23 commence 18 months after Gazette publication. PIB states the date as **13 May 2027**. Rule 4 commenced one year after publication. [S2][S3][S4] |
| Telemedicine Practice Guidelines, 2020 | Patient consent is required. Patient-initiated consent may be implied; consultation initiated by an RMP, health worker, or caregiver requires explicit consent, which may be recorded in words, email, text, audio, or video and must be kept in the patient record. RMP identity, patient identity, privacy, documentation, and platform duties also apply. [S5] |
| LiveKit HIPAA documentation | A LiveKit Cloud BAA is available only after review for eligible Scale, Enterprise, or approved Startup-program projects. Coverage begins only on written confirmation and only for listed projects and eligible services. Self-hosted LiveKit and direct third-party provider plugins are not covered by the Cloud BAA. [S6][S7] |
| HHS HIPAA guidance | A BAA is required when a vendor creates, receives, maintains, or transmits PHI as a business associate. A carrier acting only as a transient conduit may not need a BAA, but an app that stores recordings or transcripts is more than a conduit. [S15][S16] |

### 1.1 Roles to record before go-live

- **Clinic:** normally the Data Fiduciary because it determines the clinical purpose and means of intake. If HIPAA applies, the clinic is normally the covered entity.
- **Sancho:** normally a Data Processor acting on documented clinic instructions. If HIPAA applies, Sancho is normally a business associate.
- **RMP:** the registered medical practitioner responsible for clinical evaluation, counselling, diagnosis, and prescribing.
- **Carriers and providers:** processors, subcontractors, or conduit providers depending on what they actually do with the data.
- **Independent Sancho uses:** product analytics, model training, or other secondary use may change Sancho's role for that processing. Do not permit these uses on call data without a separate lawful basis, contract, notice, and **Counsel-review**.

### 1.2 Data to treat as personal data and, where applicable, PHI

Treat all of the following as sensitive intake data:

- caller ID and phone number;
- live audio and any recording;
- partial and final transcripts;
- intake answers, reported symptoms, medicines, and clinician briefs;
- call time, duration, IP/device metadata, and transfer records;
- consent, withdrawal, audit, and deletion records;
- recordings, exports, backups, and vendor observability copies.

Do not describe a call as anonymous merely because the room name is opaque. Voice, phone number, transcript, and context can identify a person.

---

## 2. Current repository release blockers

These are code facts observed on 2026-12-08. They are not findings of legal non-compliance; they are controls that must be resolved or explicitly accepted before real patient calls.

| Area | Current state | Required before real calls |
|---|---|---|
| Production enablement | `apps/api/src/server.ts` passes `livekit: null`. `services/voice-agent/` refuses to start an audio pipeline. | Keep voice disabled until every gate in this document has evidence. Enablement must be a reviewed deployment change, not only an environment variable. |
| Consent scopes | `ConsentKind` contains only `microphone`, `camera`, and `cloud_processing`. There is no recording or transcription consent kind. [R1] | Add distinct, versioned scopes for transcription, cloud processing, recording, transfer, and any voicemail/SMS. |
| Consent binding | `requireCloudConsent` checks a granted consent on a stored case and tenant. The lookup is tenant-scoped by consent ID; it does not bind the consent to the requested `caseId`. [R2] | Bind consent to tenant, patient/authorized representative, case, call, purpose, notice version, and provider. Reject cross-case reuse. |
| Prototype recording | `infra/voice/agent/sancho_voice/session.py` previously started RoomCompositeEgress unconditionally. It now defaults recording off and requires both an explicit flag and a separate recording-consent identifier; durable consent-record/API wiring is still pending. [R3] | Keep recording OFF until Egress is gated by a validated, durable recording-consent record and clinic policy flag. |
| Recording access | The prototype recording endpoint verifies a LiveKit token with a room claim, but does not check that the claim matches the recording's room, case, or tenant. [R4] | Authorize every recording read against the Sancho tenant, case, call, role, and consent scope. |
| Recording retention | The prototype writes `intake-<caseId>.ogg` to a persistent Docker volume. No deletion job or lifecycle policy is present. [R3] | Use opaque object names, encryption, lifecycle deletion, backup expiry, legal-hold handling, and deletion evidence. |
| Browser admission | `VoiceIntake.tsx` checks local consent and posts to `/v1/voice/session`, but the shown request does not attach a bearer token. The route requires tenant authentication outside demo mode. [R5] | Implement and test the clinic's patient/service authentication flow before enabling the browser lane. |
| Room identity | The current route uses `intake-${caseId}` as the room name. [R5] | Use opaque call/room identifiers. Do not place case IDs, phone numbers, names, or transcripts in room names or dispatch metadata. |
| Database isolation | `PostgresRlsCaseStore` enables RLS and sets `app.current_tenant_id`, but the repository schema does not define production RLS policies or a non-owner database role. [R6] | Apply and test real policies with the production role. Prove cross-tenant denial against a real Postgres instance. |
| Server encryption | `CmekManager` implements AES-256-GCM envelope encryption, but the case store and prototype recording volume do not automatically call it. [R7] | Wire field-level or provider-managed encryption to every store, bucket, backup, and recording path; document key ownership and rotation. |
| Device encryption | Browser IndexedDB payloads use AES-GCM. Android `SanchoVault` uses Android Keystore AES-GCM, but `SanchoRecordingService` writes temporary raw `.m4a` files before collection. [R8] | Encrypt native temporary audio at rest or prove an equivalent device control; test crash cleanup and deletion. |
| Redaction | The Arniko redactor covers Aadhaar, PAN, phone, and email only, and is marked `machine_draft`. Names, addresses, and other free text are out of scope. [R9] | Do not present it as de-identification. Add reviewed controls for the actual data and keep raw health data access-controlled. |
| Approval receipts | Receipts cover clinician approval of a prescription/instruction. They do not prove notice, consent, recording permission, transfer, or deletion. [R10] | Add a tamper-evident call audit record for compliance events. Do not reuse approval receipts as consent evidence. |
| Emergency copy | The prototype says a clinician has been notified, but the code only publishes an event; no acknowledgement is required. [R3] | Say "notified" only after a documented acceptance/acknowledgement. Otherwise use approved fallback copy. |
| Clinical language | Some repository copy calls Sancho a "triage assistant" or uses "triage" internally. The product boundary is intake and routing, not clinical triage. [R11] | Review all patient-facing and marketing copy. Use "intake" and "routing" language unless clinical and legal reviewers approve otherwise. |
| State-machine parity | The TypeScript call contract includes `ringing`; the Python skeleton does not. The Python README says the machines must be reconciled. [R12] | Reconcile states, events, persistence, idempotency, and tests before a worker is enabled. |

---

## 3. Call-flow compliance checklist

### 3.1 Pre-call purpose and lawful basis

- [ ] The clinic has approved a written purpose for the call: for example, symptom intake, appointment routing, clinician follow-up, or emergency routing.
- [ ] The data map lists each data item, recipient, storage location, retention period, and deletion method.
- [ ] The role allocation is written into the clinic–Sancho contract and privacy notice.
- [ ] The basis for each processing purpose is recorded. Routine intake should use consent as the product default. Any use of DPDP section 7 "certain legitimate uses" is **Counsel-review** and must be purpose-specific. [S1]
- [ ] Patient-initiated telemedicine consent and DPDP consent/notice are treated as separate questions. Implied telemedicine consent under the Telemedicine Practice Guidelines does not by itself prove DPDP-compliant consent to transcription, cloud processing, or recording. [S1][S5]
- [ ] Provider-initiated follow-up has a process for explicit consent and for recording that consent in the patient record. [S5]
- [ ] Patient identity and authority are verified to the clinic's standard. For a caregiver, health worker, minor, or person with a lawful guardian, record the relationship and authority. **Counsel-review:** confirm the applicable DPDP child/guardian rules and the clinic's clinical policy. [S1][S3]
- [ ] If an RMP will join, the patient can verify the RMP's name, qualifications, registration number, and contact details. [S5]
- [ ] The tenant, language, accessibility needs, approved providers, region policy, emergency destination, and human-transfer destination are resolved before admission.
- [ ] Demo and test environments use synthetic data only. No production credentials or PHI are present.

**Evidence:** approved purpose/basis register, data map, role allocation, identity procedure, RMP credential source, and tenant configuration record.

### 3.2 Opening notice script

Use a clinic-approved translation. The script must be understandable without opening a link. Replace every bracket before use.

> Hello, this is [Sancho legal/product name], an automated intake assistant working for [clinic name]. [If a clinician will join: Your clinician is Dr. name, qualification, RMP registration number, contact details.]
>
> I am collecting information so the clinic can review your concern and arrange care. I do not diagnose, prescribe, or provide treatment.
>
> During this call we collect [voice audio, caller ID or phone number, a text transcript, your answers, call time, and technical call metadata]. Your voice is transmitted through [LiveKit and named approved providers] for the call. The audio is processed [locally / by named approved provider] to create text.
>
> [Recording is off. This call is not being recorded.] [or: Recording is off unless you separately agree to it.]
>
> The clinic and its approved service providers use this information for [specific purpose]. It is retained for [clinic-approved period or rule]. You can ask for a person, stop the call, or contact [clinic privacy contact, phone, email, rights URL] to withdraw consent or exercise your rights.
>
> Do you want to continue and allow live transcription [and cloud processing by named provider] for this intake?

If recording is offered, ask separately after the intake/transcription question:

> Recording is optional and is not required for intake. May we record this call for [specific purpose]? The recording will be kept for [period] and can be accessed by [roles]. Do you consent to recording?

Required behavior:

- [ ] Say whether recording is off or on. Never use ambiguous silence.
- [ ] Identify the clinic, Sancho, and any RMP who will participate.
- [ ] State the purpose, data categories, recipients/providers, retention, withdrawal route, rights route, and contact.
- [ ] Provide repeat, stop, language, and human-transfer options.
- [ ] For PSTN, accept an explicit DTMF choice with a voice fallback. Silence, a hang-up, or an unparseable response is not consent. LiveKit supports DTMF input and spoken-digit fallback. [S22]
- [ ] Log the exact notice version/hash and language presented.
- [ ] Do not start patient transcription, model processing, or recording while the notice is still playing.

**Counsel-review:** final wording, translations, retention statement, rights/contact details, and whether any DPDP section 7 basis is used.

### 3.3 Affirmative consent before transcription or recording

- [ ] Microphone permission is treated as device capability, not legal consent.
- [ ] Consent to a telemedicine consultation is not treated as consent to store audio.
- [ ] `cloud_processing` consent is not treated as recording consent.
- [ ] No STT request, LLM request, transcript persistence, Egress start, or provider dispatch occurs before the relevant affirmative consent.
- [ ] The consent event is bound to tenant, case, call, patient/authorized representative, scope, notice version/hash, language, provider, and timestamp.
- [ ] The consent event records the affirmative action: spoken yes, DTMF selection, signed form, or equivalent. Silence is rejection for product purposes.
- [ ] Consent records are append-only or tamper-evident. A later withdrawal does not erase the earlier grant.
- [ ] A declined or withdrawn consent stops new processing and causes processors to stop, unless a documented legal basis requires otherwise. [S1]
- [ ] Transient pre-consent buffers are discarded. There is no hidden pre-roll recording.
- [ ] Replays, cross-tenant consent IDs, cross-case consent IDs, expired notices, and wrong-provider consent are rejected.
- [ ] The patient can withdraw by a method comparable in ease to giving consent. [S1][S3]

**Minimum consent event fields:** `event_id`, `call_id`, opaque `room_id`, `tenant_id`, `case_id`, `subject_or_representative_ref`, `authority_method`, `notice_version`, `notice_hash`, `language`, `scope`, `provider`, `affirmative_method`, `result`, `timestamp`, `channel`, `withdrawal_route`, and `policy_version`. Keep raw audio and transcript out of this event.

**Tests required:** no STT/model/Egress/provider call on decline; no intake before grant; withdrawal stops capture; wrong tenant/case/provider fails closed; replay fails; notice hash mismatch fails.

### 3.4 Emergency handling

- [ ] The emergency route can activate without waiting for routine intake consent when needed to prevent harm. DPDP section 7(f) permits processing for a medical emergency involving a threat to life or immediate health. [S1]
- [ ] The system gives only clinic/RMP-approved emergency routing copy, such as directing the caller to 112 or the nearest emergency facility. It does not diagnose or provide autonomous treatment advice.
- [ ] Any first-aid or clinical guidance is approved and delivered under the clinic's RMP protocol. The Telemedicine Practice Guidelines place emergency clinical judgement with the RMP. [S5]
- [ ] Only the minimum data needed for emergency help is collected: for example, callback number, approximate location, and the triggering words.
- [ ] The system does not say a clinician was notified unless a human or downstream system has acknowledged receipt.
- [ ] The audit record contains the triggering rule ID, exact source span, time, copy version, data collected, lawful basis, transfer attempts, and final disposition.
- [ ] Recording and ongoing transcription do not continue merely because an emergency was declared. Use separate consent or another documented basis approved for the deployment.
- [ ] After immediate safety routing, give the notice and obtain consent before resuming routine intake. If consent is declined, close with the approved emergency fallback.
- [ ] Emergency transfer failure, unreachable clinician, abandoned call, and language failure have named fallback states.

**Tests required:** synthetic chest-pain and breathing cases; consent declined before intake; emergency copy in each supported language; clinician acknowledgement absent; transfer failure; no model call before the deterministic gate; minimal audit only.

### 3.5 Human transfer

#### Warm transfer

- [ ] Tell the caller that a transfer is requested and place the caller on approved hold copy.
- [ ] Verify the receiving clinician/staff member and destination.
- [ ] Create a private consultation room. Do not move the clinician into the patient room until the handoff is accepted. LiveKit documents this warm-transfer pattern. [S20]
- [ ] Pass only the minimum context in the table below.
- [ ] Record queue time, target, acceptance/failure, handoff result, and the receiving person's role.
- [ ] Pause recording unless all required parties have consented and clinic policy permits continuation. Re-state recording status when a new party joins.
- [ ] If no clinician accepts, return to the caller with the approved fallback or callback path.

#### Cold transfer

- [ ] Tell the caller that the call is being transferred.
- [ ] Use only a verified clinic destination.
- [ ] Record the transfer request and provider result.
- [ ] Do not assume the caller reached a clinician. LiveKit states that after SIP REFER it has no visibility into the call, and a voicemail box or IVR can count as a successful transfer. [S21]
- [ ] Provide a callback or clinic fallback when the transfer fails or the destination is not verified.

#### Context passed to a human

| Context | Default |
|---|---|
| Opaque call/case ID | Pass |
| Verified patient name or clinic identifier | Pass only if needed for the handoff |
| Callback number | Pass only if needed and permitted |
| Language and accessibility needs | Pass |
| Reason for call in the patient's words | Pass the minimum necessary excerpt |
| Red-flag rule ID and exact source quote | Pass; do not convert it into a diagnosis |
| Consent scopes and recording status | Pass |
| Full transcript | Do not pass by default; make it available through authorized clinic access if needed |
| Raw recording | Do not pass by default |
| Diagnosis, assessment, plan, or prescription from Sancho | Never pass; Sancho does not create these |

- [ ] No PHI appears in room names, participant names, dispatch metadata, push notifications, voicemail subjects, or general logs. LiveKit warns that individual SIP dispatch room names can contain caller phone numbers and that those names appear in logs and traces. [S23]

### 3.6 Recording

- [ ] Recording is **OFF by default** in Sancho policy, LiveKit project settings, Egress configuration, and deployment manifests.
- [ ] Recording has its own explicit consent scope and consent ID.
- [ ] Egress starts only after the consent event is durably recorded and the clinic recording flag is enabled.
- [ ] The caller hears an active recording notice and can stop recording without losing access to intake or human transfer, unless the clinic documents a narrower service limitation.
- [ ] A new participant, transfer, or reconnect triggers a recording-status check and any required re-consent.
- [ ] The recording is encrypted in transit and at rest, access-controlled, and audited on play, download, export, and delete.
- [ ] The clinic has approved a retention period for raw audio and a deletion job. The period is not inferred from this checklist.
- [ ] Deletion covers primary objects, caches, exports, vendor observability, Egress backups, and backup expiry. Legal hold is documented and access-restricted.
- [ ] Call audio is not used for model training, product development, or marketing under the proposed voice decision.
- [ ] Recording failure is visible. A workflow that requires recording fails closed rather than silently continuing as if evidence exists.
- [ ] A test proves that no Egress job starts without both recording consent and the clinic flag.

**Counsel-review:** recording-consent rules by Indian state and US state, retention periods, medical-record obligations, litigation holds, and whether any recording can be made without consent in an emergency.

### 3.7 Transcript and PHI storage

- [ ] Every store has a named owner, region, encryption method, key owner, access policy, retention rule, backup rule, and deletion method.
- [ ] HTTPS/WSS uses TLS. WebRTC uses DTLS-SRTP. SIP uses TLS for signaling and SRTP for media. LiveKit documents TLS/SRTP secure trunking. [S13]
- [ ] Data at rest uses AES-256-GCM or an equivalent approved provider control. Keys are held in a KMS/HSM or approved mobile keystore and are rotated.
- [ ] Tenant authorization is enforced server-side. Staff use named accounts, MFA, least privilege, and time-bounded break-glass access.
- [ ] Audit events cover view, play, download, export, consent change, transfer, approval, administrative access, and deletion.
- [ ] General logs contain no audio, transcript, patient name, phone number, case content, tokens, or secrets. The repository's privacy-safe event schema is the minimum contract. [R13]
- [ ] LiveKit observability is disabled or minimized unless approved. The LiveKit DPA states that observability data may include transcripts and limited audio and is retained for up to 30 days in active systems, with backups no later than 60 days. [S8]
- [ ] Egress output goes to an approved bucket or volume in the required region. LiveKit documents that the destination bucket determines recording storage region. [S14]
- [ ] Backups are encrypted, restore-tested, and expire on a documented schedule.
- [ ] Mobile devices use screen lock, encrypted storage, remote wipe where available, and no uncontrolled downloads.
- [ ] The Arniko redactor is used only for its stated structured-identifier scope. It is not treated as a PHI de-identification guarantee. [R9]
- [ ] Raw transcripts and recordings are stored separately from the PHI-free call state/audit envelope.

---

## 4. Processor and vendor matrix

Complete this matrix with legal names, product names, project IDs, regions, retention, and signed agreement references. Review LiveKit's current sub-processor list as part of the vendor review. [S9] **Counsel-review:** confirm that each agreement expressly covers India DPDP and the clinic's required terms; do not assume a generic DPA or HIPAA BAA is sufficient.

| Component | Expected role | Data touched | Agreement and go-live condition | Region/retention evidence |
|---|---|---|---|---|
| Clinic | Data Fiduciary; HIPAA covered entity if applicable | All call and clinical data | Clinic privacy notice, clinical policy, retention schedule, RMP credentials, incident and rights owners | Clinic systems and record-retention policy |
| Sancho | Data Processor; HIPAA business associate if applicable | Audio transport metadata, transcripts, intake data, briefs, consent/audit | Processor terms covering instructions, confidentiality, security, subprocessors, breach notice, audit help, rights help, return/deletion, and no secondary use | Sancho deployment, database, backups, logs, key management |
| LiveKit Cloud | Processor/subprocessor for media, SIP, eligible Egress/agent services | Real-time audio/video/data, session metadata, optional recordings/observability | Eligible plan; BAA approved in writing if HIPAA; project/workspace listed; eligible services/models only; DPA reviewed | Project data region, realtime pinning, agent region, SIP endpoint, observability retention. [S6][S7][S8] |
| Self-hosted LiveKit | Clinic/Sancho-operated infrastructure | Media, SIP, recordings | Not covered by a LiveKit Cloud BAA. Requires a separate security, operations, and legal decision. [S6] | Hosting region, patching, keys, storage, logs, backups |
| SIP carrier/PSTN provider | Conduit or processor depending on services | Call signaling, caller ID, audio, call-detail records | Carrier agreement, TLS/SRTP, transfer support, recording policy, breach notice, data-use limits | India routing, endpoint, carrier retention, CDR access. **Counsel-review:** conduit versus business-associate analysis. [S16] |
| STT provider | Processor/subprocessor | Audio and transcript | Direct provider agreement/BAA where required. If using LiveKit Inference, confirm the exact model and service are covered by the effective LiveKit BAA/DPA; do not assume. | Provider region, retention, training opt-out, logs |
| LLM provider | Processor/subprocessor | Transcript, prompts, outputs | Direct provider agreement/BAA where required; no training/secondary use; prompt/log retention limits | Provider region and retention |
| TTS provider | Processor/subprocessor | Prompt text and generated audio | Direct provider agreement/BAA where required; voice-cloning features excluded unless separately approved | Provider region and retention |
| Cloud host/database/storage | Processor/subprocessor | Cases, transcripts, recordings, backups | DPA/BAA as applicable, encryption, access logs, region, deletion, backup expiry | Database/bucket region, CMEK, lifecycle policy |
| KMS/HSM | Security service | Keys and key metadata | Key ownership, rotation, revocation, access policy, audit | Key region and administrators |
| Observability/logging/analytics | Processor/subprocessor | Logs, traces, possible transcript/audio snippets | Disable or approve explicitly; DPA/BAA; no PHI in general logs | Retention and region; LiveKit DPA exceptions. [S8] |
| Identity provider | Processor/subprocessor | Staff identity, roles, tenant claims | SSO/MFA, provisioning, offboarding, audit | Region and retention |

**LiveKit-specific conditions:**

- Scale, Enterprise, and eligible Startup-program projects may apply for a BAA; approval is not guaranteed. [S6]
- Coverage starts only when LiveKit confirms in writing. Only projects/workspaces listed in the BAA may handle PHI. [S6]
- The open-source self-hosted server is not covered by the Cloud BAA. Direct third-party plugin providers are not covered; Sancho needs its own agreements with them. [S6]
- LiveKit Inference has a separate eligible-model list. Verify the selected model and service rather than relying on the provider name alone. [S7]

---

## 5. India data residency and region pinning

### 5.1 Legal position

The DPDP Act does not state a blanket requirement that all personal data remain in India. Section 16 allows the Central Government to restrict transfers to notified countries or territories and preserves stricter sectoral laws. Rule 15 allows transfers subject to government requirements. Rule 13(4) adds India-processing restrictions for specified personal data of a notified Significant Data Fiduciary. [S1][S3]

**Counsel-review:** determine whether the clinic is a Significant Data Fiduciary, whether any health-sector or state rule imposes stricter residency, whether any current government order applies, and whether cross-border support access is permitted.

### 5.2 Operational pinning checklist

Region pinning is not one setting. LiveKit documents project data region, realtime region pinning, agent deployment, telephony, inference, and external storage as separate controls. [S12] Record evidence for each layer.

| Layer | Required setting or decision | Evidence |
|---|---|---|
| LiveKit project data region | Select the approved region at project creation if using Cloud observability/agent data | Dashboard export and project ID |
| LiveKit realtime signaling/media | Pin to `india` where required; protocol-based pinning is available on Scale or higher | LiveKit support confirmation and configuration. [S10][S11] |
| Agent compute | Deploy in `ap-south` Mumbai or another clinic-approved India region | Deployment manifest and runtime region |
| SIP | Use the India regional SIP endpoint and set outbound `destination_country` to `in` | Trunk/dispatch configuration and test call |
| STT/TTS/LLM | Use the local speech sidecar or a provider with an approved India region and contract | Provider configuration and contract |
| Egress and recordings | Use an India bucket/volume with encryption and lifecycle deletion | Bucket/volume policy and region |
| Sancho API/database | Use an approved India region | Cloud/database configuration |
| Backups and replicas | Keep in approved regions or document the exception | Backup/replica configuration |
| Logs and observability | Disable or configure approved region and retention | Log sink, observability settings, DPA review |
| Carrier routing and CDRs | Confirm India routing, storage, access, and retention | Carrier contract and sandbox result |
| Support and administrators | Assess access from outside India as a cross-border access question | Access list, audit logs, **Counsel-review** |

LiveKit's DPA states that region pinning does not cover every category: observability and telemetry follow the project data region; inference follows the selected provider/region; telephony metadata may follow carrier routing; some service logs are processed in the US; beta features may process in the US. [S8] Do not claim "all data stays in India" without evidence for every row.

If an approved region is unavailable, fail closed or use only a pre-approved in-region fallback. Do not silently route to another country.

---

## 6. DPDP rights, erasure, and breach

### 6.1 Rights and withdrawal

- [ ] The clinic publishes a rights and grievance contact. Sancho publishes or displays the clinic-approved contact in the call flow and rights responses. [S1][S3]
- [ ] The clinic can provide the access information required by section 11, including a summary of processing and identities of other Data Fiduciaries/Data Processors with whom data was shared. [S1]
- [ ] The clinic can correct, complete, update, and erase data where required. [S1]
- [ ] A withdrawal stops new consent-based processing and causes processors to cease within a reasonable time, unless retention is required by law. [S1]
- [ ] Rights requests are identity-verified without collecting excessive new data.
- [ ] Responses and decisions are logged without placing raw health data in general logs.

### 6.2 Erasure and retention

- [ ] The clinic has a data-class retention schedule for audio, transcripts, briefs, call metadata, consent records, audit logs, security logs, exports, and backups.
- [ ] Erasure runs when consent is withdrawn or the purpose is no longer served, unless legal retention is required. The Data Fiduciary must cause processors to erase data made available to them. [S1]
- [ ] Deletion covers LiveKit rooms/recordings, Egress output, observability, carrier records where contractually possible, Sancho primary stores, search indexes, caches, exports, and backups.
- [ ] Backup deletion follows a documented expiry cycle. Restores do not silently resurrect deleted patient data without re-applying tombstones.
- [ ] A minimal deletion record is retained: request ID, time, scope, systems, result, legal-hold reason if any, and operator/service.
- [ ] **Counsel-review:** reconcile clinical-record retention with DPDP Rules 6 and 8. Rule 6 includes security logs and related personal data retention for one year; Rule 8 includes a minimum one-year retention rule for specified processing records/logs and erasure afterward unless law requires otherwise. Do not turn those provisions into a blanket one-year recording-retention policy. [S3]

### 6.3 Breach response

- [ ] Sancho detects and escalates suspected incidents to the clinic through a named 24/7 channel.
- [ ] The contract sets a notification deadline short enough for the clinic to meet its own obligations; do not rely on the statutory outer limit.
- [ ] The clinic owns the legal assessment and notifications. Sancho provides facts, containment, processor contacts, and remediation evidence.
- [ ] Under DPDP Rule 7, the Data Fiduciary informs each affected Data Principal without delay and informs the Board without delay, with detailed information within 72 hours unless the Board allows longer. [S3]
- [ ] The breach notice includes nature, extent, timing, likely consequences, mitigation, protective steps, and a business contact. [S3]
- [ ] Evidence is preserved without spreading PHI into incident tickets or chat.
- [ ] A tabletop exercise tests a recording exposure, transcript leak, wrong-tenant access, and vendor incident.

---

## 7. US HIPAA expansion conditions

HIPAA is in scope only after the clinic confirms a US covered-entity/business-associate relationship and PHI. A LiveKit BAA does not establish that Sancho as a whole is HIPAA-compliant, and it does not cover India DPDP. [S6]

- [ ] The clinic documents HIPAA applicability and any state telehealth, recording-consent, licensure, and payer requirements. **Counsel-review.**
- [ ] A clinic–Sancho BAA is effective before PHI is processed.
- [ ] Sancho has downstream BAAs or equivalent agreements with every subcontractor that creates, receives, maintains, or transmits PHI on its behalf. HHS requires satisfactory written assurances and permits direct liability for certain business-associate obligations. [S15]
- [ ] LiveKit Cloud is on an eligible plan, the BAA is approved in writing, and every PHI project/workspace is listed. [S6]
- [ ] Only LiveKit eligible services and eligible inference models are used. [S7]
- [ ] Self-hosted LiveKit is not represented as covered by the LiveKit Cloud BAA. [S6]
- [ ] Direct STT, LLM, TTS, storage, analytics, and SIP services have their own required agreements. [S6]
- [ ] A Security Rule risk analysis and risk-management plan covers the voice flow. [S18]
- [ ] Access controls, audit controls, integrity controls, authentication, and transmission security are implemented and tested. [S18]
- [ ] Encryption is used at rest and in transit as Sancho policy, with any exception documented and approved.
- [ ] The minimum necessary standard is applied to provider requests, transfers, exports, and support access. [S19]
- [ ] Workforce training, sanctions, access review, incident response, contingency planning, and vendor management are documented.
- [ ] Breach terms require business associates to notify the covered entity; covered-entity notices to individuals, HHS, and where applicable media are made without unreasonable delay and no later than 60 days. [S17]
- [ ] No PHI is used in demo, development, evaluation, or support artifacts.

---

## 8. Prohibited claims and copy rules

| Do not claim | Use instead / condition |
|---|---|
| "Sancho diagnoses", "assesses", "triages", "prescribes", or "recommends a dose" | "Sancho collects intake information and routes it for human clinician review." Only an RMP may diagnose, counsel, or prescribe. [S5] |
| "You are safe", "no emergency", "clean", or "no findings" | State the actual routing result and its limits. Unreviewed or unclear results fail closed. |
| "A clinician has been notified" | Say this only after a documented acknowledgement. Otherwise: "We are trying to reach the clinic." |
| "This call is not recorded" | Say this only after proving Egress and all provider recording features are off. |
| "Your data never leaves India" | Name the verified regions and exceptions. Do not make a blanket claim from LiveKit pinning alone. [S8] |
| "End-to-end encrypted" | Say TLS/SRTP is used for transport if verified. Do not imply that LiveKit, Sancho, STT, or other processors cannot process content. |
| "Anonymous" or "de-identified" | Use "pseudonymous room identifier" only where accurate. Voice, phone, transcript, and context remain personal data. |
| "HIPAA-compliant" or "DPDP-compliant" | Describe specific contracts and controls after review. A BAA or checklist is not a certification. |
| "Not a medical device" | Use only after regulatory review for the intended market and claims. |
| "Clinician-ready" or "doctor-approved" without evidence | Use "draft for clinician review" until an RMP approval and receipt exist. |
| "AI output is confirmed" | Keep model output labelled **AI-drafted** and unconfirmed until clinician action. |
| "Consent to the call means consent to recording" | Treat consultation, transcription, cloud processing, and recording as separate scopes. |

Existing copy that calls Sancho a "triage assistant" should be reconciled with the intake-only boundary. Internal red-flag routing is not clinical triage.

---

## 9. RACI

**R** = performs the work. **A** = accountable for the decision. **C** = consulted. **I** = informed.

| Activity | Clinic | Sancho | Carriers/providers |
|---|---|---|---|
| Role allocation, lawful basis, privacy notice | A/R | C | I |
| RMP credentials and clinical scripts | A/R | C | I |
| Consent wording, translations, and withdrawal route | A | R | C |
| Consent capture and enforcement | A | R | C |
| Recording policy and retention schedule | A | R | C |
| Emergency script, referral, and transfer destination | A | R | C |
| Warm/cold transfer execution | A | R | R |
| Vendor contracts, DPAs, and BAAs | A for clinic vendors | R for Sancho subprocessors | R for own terms |
| Region, storage, key, and logging configuration | A | R | R |
| Tenant user access and offboarding | A/R | R | I |
| Security monitoring and incident containment | A | R | R |
| DPDP rights and erasure decision | A | R | R |
| Breach notification to individuals/regulator | A/R | C | C |
| Clinical content and prohibited-claims review | A/R | R | I |
| Go-live approval and rollback decision | A | R | C |

---

## 10. What Sancho code already enforces vs what operations/legal must supply

"Enforces" below means the repository contains a code contract or test for the control. It does not mean the control is deployed or sufficient for compliance.

| Control | Code already enforces | Limit or gap | Operations/legal must supply |
|---|---|---|---|
| Consent record shape | `ConsentRecord` is strict and stores ID, kind, grant, time, language, optional text version and provider. `makeConsent`/`withdraw` create records. [R1] | Only microphone, camera, and cloud scopes exist. No recording/transcription scope, notice hash, subject authority, or case/call binding. | Approved scope model, notice text/version/hash, identity/authority evidence, withdrawal semantics, retention. |
| Server consent gate | `requireCloudConsent` refuses with `403 consent_required` before provider calls; tests cover missing and cross-tenant consent. The voice route also checks microphone consent before token issuance. [R2] | Consent lookup is tenant-scoped, not bound to the requested case. Demo mode uses a synthetic tenant. | Production IdP/patient auth, live mode, case-bound consent, replay protection, audit evidence. |
| Voice admission | `/v1/voice/session` requires tenant context, `case_write`, cloud consent, and microphone consent; issues a 600-second token for one room. [R5] | Room name contains the case ID; no explicit agent dispatch, production admission control, or browser bearer token in the shown request. Standalone server disables LiveKit. | Opaque IDs, browser auth, explicit dispatch, admission limits, clinical readiness, deployment enablement. |
| Call state | TypeScript `CallRecord` defaults `recordingEnabled` to false; strict events contain no transcript/patient free text; intake cannot start before consent; terminal states reject events. [R12] | No persistence, idempotency store, notice version, recording-consent link, or live media. TypeScript and Python state sets differ. | Durable call store, reconciled state machine, audit event schema, failure/reconnect tests. |
| Worker policy | `services/voice-agent/` defaults to deny-all, requires a service token, redacts secrets from config representation, and advances state only after a governed side effect succeeds. [R12] | The worker is non-live and has no audio, STT, TTS, model, or provider integration. | Production service identity, scopes, secret manager, worker deployment, media implementation, load/drain tests. |
| Recording default | The new call contract defaults recording to false and prevents events from changing recording policy. [R12] | The prototype `IntakeSession` still starts Egress unconditionally. The default is not wired to the prototype. [R3] | Separate recording consent, clinic flag, Egress gating, active notice, retention/deletion, failure behavior. |
| Recording authorization | Prototype recording GET verifies a LiveKit token. [R4] | It does not match the token's room to the recording, case, or tenant. | Sancho authorization on every read; role/consent checks; access audit. |
| Tenant authentication | Live mode verifies HS256 bearer tokens, issuer, expiry, optional `nbf`, tenant claims, and roles. SCIM requires `org_admin`. [R14] | Current verifier uses a shared HS256 secret, not JWKS. Production IdP claim mapping must be verified. Raw tenant headers are not trusted. | IdP integration, key rotation, MFA, claim mapping, tenant onboarding/offboarding, access review. |
| Postgres isolation | Store sets `app.current_tenant_id` per transaction and enables RLS on case-related tables. [R6] | Repository schema has no production policies and no proof of a non-owner role. | Real policies, migration, production role, cross-tenant penetration test, backup isolation. |
| Server encryption | `CmekManager` implements AES-256-GCM envelope encryption and fails on inactive keys. [R7] | It is a helper; case store and recording volume do not automatically use it. Standalone build fails if CMEK is enabled without an embedded KMS provider. | Wire KMS/CMEK to all data paths or approve provider-managed encryption; key region, rotation, revocation, restore tests. |
| Device encryption | Browser payloads use AES-GCM. Android vault uses Android Keystore AES-GCM. [R8] | Android native recorder writes temporary raw `.m4a` files before collection. | Encrypt temporary audio or approve equivalent controls; crash cleanup, device policy, remote wipe, deletion proof. |
| Audit and receipts | Case audit events record clinician approval. Approval signatures use pinned Ed25519 keys; seven-field BLAKE3 + Ed25519 receipts bind case and prescription and verify offline. [R10] | Receipts do not cover call notice, consent, recording, transfer, access, or deletion. | Tamper-evident call audit, retention, clock controls, key custody, independent verification. |
| DPDP redaction | Arniko removes Aadhaar, PAN, phone, and email and reports rule counts; TypeScript/Python parity exists. [R9] | `machine_draft`; no names, addresses, or general free text; no audio protection; not de-identification. | Reviewed redaction scope, data minimization, access controls, disclosure review, vendor configuration. |
| No-diagnosis schema | `ReportedFact` rejects diagnosis/assessment/plan/triage/urgency and related keys; Rule 14 denies diagnosis and dose-changing tools; model output is labelled AI-drafted. [R15] | Schema cannot prevent every diagnostic sentence in free text, prompts, audio, or marketing. | Clinical/linguistic review, output tests, prohibited-claims review, RMP approval workflow. |
| Emergency routing | Deterministic red-flag code runs before model calls and can route to `tel:112`; unreviewed packs fail closed. [R16] | Bundled voice pack is unreviewed; prototype copy claims clinician notification without acknowledgement. | Clinician-approved pack/copy, transfer acknowledgement, emergency drills, audit and fallback. |
| Privacy-safe logging | `PrivacySafeEventSchema` rejects URLs, bearer tokens, API keys, UUID-like identifiers, and arbitrary fields; API logger projects an allowlist. [R13] | Voice/provider logs may still contain room/case IDs or exception text; redaction is not automatic everywhere. | Log inventory, PHI leak tests, provider log settings, retention, access and alerting. |
| Enablement | Standalone API keeps LiveKit disabled; worker skeleton refuses to start media. [R5][R12] | Prototype and deployment scaffolding exist and must not be mistaken for a production service. | Signed go-live record, phased rollout, rollback/kill switch, on-call ownership. |
| Rights, erasure, breach | Case delete endpoint and local wipe exist. [R17] | No end-to-end vendor deletion, rights, or breach workflow is implemented. | Clinic procedures, processor assistance, deletion jobs, breach contacts, tabletop evidence. |

---

## 11. Go-live evidence checklist

No item is a pass without an artifact path or ticket, date, owner, and result. Use synthetic data for all pre-production tests.

| ID | Evidence required | Owner | Pass condition |
|---|---|---|---|
| G01 | Signed role allocation and processor terms | Clinic counsel/DPO + Sancho legal | Clinic Data Fiduciary and Sancho processor roles confirmed; instructions, subprocessors, breach, audit, rights, deletion, and no-secondary-use terms signed |
| G02 | Approved notice and consent scripts in every supported language | Clinic clinical/privacy + Sancho | Identity, purpose, data, providers, recording status, retention, withdrawal, rights, and contact are present; translations reviewed |
| G03 | Consent event schema and automated tests | Sancho engineering | Separate scopes; affirmative action; notice hash; tenant/case/call binding; no processing before consent; withdrawal and replay tests pass |
| G04 | Recording-off proof | Sancho engineering + clinic security | No Egress or provider recording starts without separate consent and clinic flag; dashboard/config export attached |
| G05 | Retention and deletion evidence | Clinic DPO + Sancho operations | Approved schedule; deletion job; backup expiry; legal-hold process; vendor deletion assistance; restore test |
| G06 | Emergency drill | Clinic clinical lead + Sancho | Consent is not a barrier to approved emergency routing; minimal data; no false notification claim; failure paths recorded |
| G07 | Warm and cold transfer drill | Clinic operations + Sancho + carrier | Verified destinations, minimum context, recording re-consent, failure/callback path, provider result semantics documented |
| G08 | Tenant isolation and authorization test | Sancho security + clinic IT | Cross-tenant and cross-case reads, writes, consent reuse, recording access, exports, and receipts all denied |
| G09 | Encryption and key-management evidence | Sancho security + clinic IT | TLS/SRTP, at-rest encryption, KMS/HSM, rotation, revocation, backup encryption, and mobile temp-file handling verified |
| G10 | Region map and configuration export | Sancho operations + clinic DPO | Every vendor, database, bucket, agent, SIP endpoint, inference provider, log, backup, and support path has an approved region or documented exception |
| G11 | Vendor contract matrix | Clinic counsel/DPO + Sancho legal | All providers named; DPAs/BAAs effective; LiveKit eligible plan/project/services confirmed if HIPAA |
| G12 | RMP credential and clinical-copy approval | Clinic medical director | RMP identity display, red-flag pack, emergency copy, transfer script, and prohibited-claims list approved |
| G13 | DPDP rights and breach tabletop | Clinic DPO + Sancho incident lead | Access/correction/erasure/withdrawal/grievance workflows tested; breach contacts and 72-hour evidence pack exercised |
| G14 | HIPAA package, if applicable | Clinic compliance + Sancho security | Applicability decision, BAAs, risk analysis, minimum necessary, workforce procedures, and breach terms approved |
| G15 | PHI/log leakage test | Sancho security | No PHI, tokens, phone numbers, transcripts, or case content in general logs, room names, dispatch metadata, notifications, or error reports |
| G16 | Backup/restore and deletion tombstone test | Sancho operations | Restore works; deleted data is not reintroduced; backup expiry verified |
| G17 | Mobile device security test | Sancho mobile + clinic IT | Screen lock, encrypted storage/vault, temporary audio handling, crash cleanup, export controls, and wipe verified |
| G18 | Synthetic end-to-end call test | Sancho QA + clinic operations | Browser/Android/PSTN notice, consent, intake, emergency, transfer, brief, approval, receipt, close, and deletion states exercised |
| G19 | Rollback and kill-switch drill | Sancho operations + clinic sponsor | Voice can be disabled without losing existing cases; in-flight calls have a safe fallback; carriers/providers notified |
| G20 | Final go-live approval | Clinic sponsor/DPO/medical director + Sancho owner | All required evidence accepted; open risks have named owners and dates; production voice explicitly enabled for the approved tenant/region only |

---

## 12. Sources

### India

- [S1] Ministry of Electronics and Information Technology, *Digital Personal Data Protection Act, 2023*: <https://www.meity.gov.in/static/uploads/2024/06/2bf1f0e9f04e6fb4f8fef35e82c42aa5.pdf>
- [S2] MeitY, commencement notification G.S.R. 843(E): <https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf>
- [S3] MeitY, *Digital Personal Data Protection Rules, 2025*, G.S.R. 846(E): <https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf>
- [S4] Press Information Bureau, *Consent Manager Registration Framework Comes into Effect*, 14 Nov 2026, noting 13 May 2027 for other key provisions: <https://www.pib.gov.in/PressReleseDetailm.aspx?PRID=2336151&lang=1&reg=3>
- [S5] Ministry of Health and Family Welfare / Board of Governors in supersession to MCI, *Telemedicine Practice Guidelines*, 25 March 2020, especially sections 3.2, 3.4, 3.7, 4.5, and 5: <https://esanjeevani.mohfw.gov.in/assets/guidelines/Telemedicine_Practice_Guidelines.pdf>

### LiveKit

- [S6] LiveKit, *HIPAA*: <https://docs.livekit.io/deploy/admin/hipaa>
- [S7] LiveKit, *HIPAA Eligible Products and Services*: <https://livekit.com/legal/hipaa>
- [S8] LiveKit, *Data Processing Addendum*, especially sections 2.5, 2.6, 9, 10.3, and Schedule 1: <https://livekit.com/legal/data-processing-addendum>
- [S9] LiveKit, *Sub-processors*: <https://livekit.com/legal/sub-processors>
- [S10] LiveKit, *Region pinning*: <https://docs.livekit.io/deploy/admin/regions/region-pinning/>
- [S11] LiveKit, *Regions, regional endpoints, and static IPs*: <https://docs.livekit.io/deploy/admin/regions/endpoints/>
- [S12] LiveKit, *Data residency*: <https://docs.livekit.io/deploy/admin/regions/data-residency/>
- [S13] LiveKit, *Secure trunking*: <https://docs.livekit.io/telephony/features/secure-trunking/>
- [S14] LiveKit, *Egress output and streaming options*: <https://docs.livekit.io/transport/media/ingress-egress/egress/outputs/>
- [S20] LiveKit, *Agent-assisted warm transfer*: <https://docs.livekit.io/telephony/features/transfers/warm/>
- [S21] LiveKit, *Call forwarding / cold transfer*: <https://docs.livekit.io/telephony/features/transfers/cold/>
- [S22] LiveKit, *DTMF*: <https://docs.livekit.io/telephony/features/dtmf/>
- [S23] LiveKit, *SIP dispatch rule*: <https://docs.livekit.io/telephony/accepting-calls/dispatch-rule/>

### US HIPAA

- [S15] HHS Office for Civil Rights, *Privacy Rule: Business Associates*: <https://www.hhs.gov/hipaa/for-professionals/privacy/guidance/business-associates/index.html>
- [S16] HHS Office for Civil Rights, *Guidance on How the HIPAA Rules Permit Covered Health Care Providers and Health Plans to Use Remote Communication Technologies for Audio-Only Telehealth*: <https://www.hhs.gov/hipaa/for-professionals/privacy/guidance/hipaa-audio-telehealth/index.html>
- [S17] HHS Office for Civil Rights, *Breach Notification Rule*: <https://www.hhs.gov/hipaa/for-professionals/breach-notification/index.html>
- [S18] HHS Office for Civil Rights, *Summary of the HIPAA Security Rule*: <https://www.hhs.gov/hipaa/for-professionals/security/laws-regulations/index.html>
- [S19] HHS Office for Civil Rights, *Privacy Rule: Minimum Necessary*: <https://www.hhs.gov/hipaa/for-professionals/privacy/guidance/minimum-necessary-requirement/index.html>

### Repository references

- [R1] `packages/core/src/case/schemas.ts` (`ConsentKind`, `ConsentRecord`); `apps/web/src/consent/consent.ts`; `apps/web/src/consent/ConsentScreen.tsx`
- [R2] `apps/api/src/middleware/consent.ts`; `apps/api/src/store/case-store.ts`; `apps/api/src/store/sqlite-case-store.ts`; `apps/api/src/store/postgres-rls-store.ts`; `apps/api/test/guards.test.ts`; `apps/api/test/provider-routes.test.ts`; `apps/api/test/capabilities.test.ts`
- [R3] `infra/voice/agent/sancho_voice/session.py`; `infra/voice/agent/sancho_voice/egress.py`; `infra/voice/docker-compose.yml`
- [R4] `infra/voice/agent/sancho_voice/http_api.py`
- [R5] `apps/api/src/routes/voice.ts`; `apps/web/src/voice/VoiceIntake.tsx`; `apps/api/src/server.ts`
- [R6] `apps/api/src/store/postgres-rls-store.ts`; `apps/api/test/postgres-rls-store.test.ts`
- [R7] `apps/api/src/crypto/cmek-manager.ts`; `apps/api/src/app.ts`; `apps/api/src/server.ts`
- [R8] `apps/web/src/store/crypto.ts`; `apps/web/src/store/local.ts`; `apps/web/android/app/src/main/java/org/dirgha/sancho/SanchoRecordingService.kt`; `apps/web/android/app/src/main/java/org/dirgha/sancho/SanchoVaultPlugin.kt`
- [R9] `packages/governance/src/redact.ts`; `services/dirgha-crew/dirgha_crew/redact.py`; `services/dirgha-crew/dirgha_crew/tools.py`
- [R10] `packages/governance/src/receipt.ts`; `apps/api/src/governance/receipt-issuance.ts`; `apps/api/src/governance/approval-signature.ts`; `apps/api/src/routes/cases.ts`
- [R11] `apps/web/src/settings/SettingsScreen.tsx`; `README.md`; `docs/decisions/0002-voice-media-plane.md`
- [R12] `packages/core/src/voice/call.ts`; `packages/core/test/voice-call.test.ts`; `services/voice-agent/README.md`; `services/voice-agent/src/sancho_voice_agent/state.py`; `services/voice-agent/src/sancho_voice_agent/agent.py`; `services/voice-agent/src/sancho_voice_agent/config.py`
- [R13] `packages/core/src/observability.ts`; `apps/api/src/logger.ts`
- [R14] `apps/api/src/middleware/auth.ts`; `apps/api/src/middleware/tenant.ts`; `apps/api/src/routes/scim.ts`
- [R15] `packages/core/src/case/primitives.ts`; `packages/core/src/case/schemas.ts`; `packages/governance/src/policy.ts`; `apps/api/src/providers/gemini.ts`
- [R16] `packages/core/src/redflags/`; `infra/voice/agent/sancho_voice/gate.py`; `infra/voice/agent/sancho_voice/session.py`; `infra/voice/agent/tests/test_gate.py`
- [R17] `apps/api/src/routes/cases.ts`; `apps/web/src/store/local.ts`; `apps/web/src/settings/SettingsScreen.tsx`
