# 0002 — Voice media plane and telephony boundary

Status: accepted for implementation (does not enable production voice)

Date: 2026-12-08

## Context

Sancho has a browser voice screen and an API route that can issue LiveKit room
tokens, but the standalone API sets `livekit: null`. The source comment says the
voice lane remains unavailable until the red-flag pack and prompts qualify
clinical review. The browser therefore cannot complete a live call in the
current server configuration.

There is also local voice scaffolding under `infra/voice/`: a LiveKit server,
Egress, a speech service, a Python LiveKit agent, and a Pipecat-labelled service.
The Pipecat service is a disabled HTTP turn-gate scaffold, not an enabled SIP or
media worker. The existing Python ADK crew is an offline/batch governance
workflow; it is not a realtime media worker.

The architecture needs one call model for browser, Android, and PSTN callers,
while keeping tenant authorization, consent, clinical governance, and clinician
approval inside Sancho. LiveKit documents rooms, participants, tracks, SIP
trunks, dispatch rules, DTMF, cold and warm transfer, and region pinning as parts
of its realtime and telephony platform [L1]. Its Agents framework uses a worker
pool, assigns each job to one agent server, and runs each job in a separate
process [L4][L5].

Pipecat is an open-source Python framework for voice and multimodal pipelines
[P3]. It can join LiveKit rooms through `LiveKitTransport` [P1]. Its carrier
WebSocket telephony paths are documented for simple workflows and explicitly
lack advanced call-centre features such as transfers and reconnects [P2].
Pipecat also has SIP calling transports and a development runner [P4], but those
do not replace the LiveKit SIP trunk, dispatch, and room control plane selected
here.

## What exists today vs what this ADR proposes

| Area | What exists today | What this ADR proposes |
| --- | --- | --- |
| Browser client | `apps/web/src/voice/VoiceIntake.tsx` imports `livekit-client`, checks local microphone and cloud consent, requests `/v1/voice/session`, and consumes room data events. | Keep the LiveKit client. Connect it only after server-side admission, consent validation, explicit agent dispatch, and clinical readiness checks. |
| Token route | `apps/api/src/routes/voice.ts` checks tenant action, cloud consent, and microphone consent; creates `intake-<caseId>`; and issues a 600-second room token. It does not dispatch an agent. | Keep short-lived tokens, use opaque room and participant identifiers, and add idempotent explicit dispatch after admission. |
| Server enablement | `apps/api/src/server.ts` hardcodes `livekit: null`; the voice lane cannot be enabled by environment configuration. | Keep the lane disabled until the rollout gates in this ADR are met. Enablement becomes a reviewed deployment change, not merely a set of credentials. |
| Local media stack | `infra/voice/docker-compose.yml` defines development LiveKit, Egress, speech, agent, and Pipecat services. It is not evidence of a production deployment. | Use LiveKit Cloud for the India pilot unless a separate self-hosting and compliance decision is accepted. |
| Agent worker | `infra/voice/agent/` contains a Python `AgentServer` prototype named `sancho-intake`. It has no production admission, scoped Sancho service identity, region policy, or drain configuration. | Run a LiveKit Agents worker pool with one subprocess per job, explicit dispatch, scoped service credentials, warm processes, load thresholds, and graceful drain. |
| Pipecat | `infra/voice/pipecat/` contains an HTTP turn-gate scaffold. Compose places it behind the `telephony` profile and defaults `TELEPHONY_ENABLED` to `false`; no real SIP call path is enabled. | Defer Pipecat. It may later host an optional pipeline behind `LiveKitTransport`; it must not become a second media/SIP stack. |
| ADK crew | `services/dirgha-crew/` is an offline/batch governance and evaluation workflow. | Keep it out of the realtime media path. Reuse governed contracts and parity-tested rules, not the ADK process, as the call worker. |
| PSTN | No production DID, SIP trunk, dispatch rule, or India region policy is established by the current application code. | Add provider SIP trunks and dispatch rules only in the SIP sandbox phase. India uses a region-pinned LiveKit SIP endpoint. |
| Recording | The prototype `IntakeSession` previously started LiveKit Egress unconditionally. It now defaults recording off and requires both an explicit flag and a separate recording-consent identifier at the session boundary; API/consent-record wiring is still pending. | Recording stays off by default. Egress must not start before a validated recording-consent record and an explicit policy flag. |
| Call lifecycle | The browser handles `question`, `partial`, `transcript`, `escalation`, and `complete` data events, but there is no complete call state machine, warm-transfer workflow, or call audit trail. | Implement the state machine and audit events below. |
| Clinical readiness | The bundled red-flag pack is `machine_draft`; live voice is disabled pending clinical review. | Clinical review of prompts, red-flag behavior, emergency copy, and transfer scripts is a release gate. |
| Android | This ADR does not assert that a LiveKit voice path is already verified on Android. | Android joins the same room abstraction through a LiveKit client after the same API admission and consent checks. |

No row in the “exists today” column means that Sancho currently supports live
patient calls.

## Decision

1. **LiveKit is the media and SIP control plane.** It owns WebRTC rooms,
   participants, audio tracks, SIP trunks, inbound dispatch rules, DTMF, and call
   transfer primitives [L1].
2. **Sancho remains the policy and case control plane.** The Sancho API owns
   tenant resolution, consent, admission, case state, clinical rules, briefs,
   clinician approval, receipts, audit, and retention.
3. **Agents are dispatched explicitly.** Web sessions use the Agent Dispatch API;
   inbound SIP uses `room_config.agents` on a dispatch rule. Automatic dispatch
   is not the production path. LiveKit recommends explicit dispatch for most
   applications and for inbound SIP [L3][L12].
4. **Pipecat is deferred.** It is an optional pipeline runtime that can later join
   a LiveKit room. It is not a second telephony or media control plane.
5. **LiveKit Cloud is the default pilot deployment.** Self-hosting requires a
   separate operations and compliance decision. A LiveKit Cloud BAA does not
   cover self-hosted LiveKit [L2].
6. **This ADR does not enable voice.** The standalone API remains unavailable
   until the clinical, security, contractual, and rollout gates below are met.

## Scope

### Channels and room model

Browser, Android, and PSTN calls use the same primary room abstraction:

- One opaque `call_id` maps to one Sancho case and one primary LiveKit room.
- The patient is one participant: a standard participant for web/Android or a
  SIP participant for PSTN.
- The intake agent is one programmatic participant in the room.
- A clinician may join as a separately authorized participant.
- A warm transfer may create a short-lived consultation room. The primary room
  remains the caller's room; the clinician is moved into it only after the
  handoff is accepted.
- Room names and participant identities do not contain phone numbers, names, or
  case identifiers. LiveKit warns that individual SIP dispatch room names can
  contain caller phone numbers and that those names appear in logs and traces
  [L12].

Channel-specific work is limited to joining the room, presenting the notice,
capturing consent, and adapting input and output. Clinical state and governance
do not vary by channel.

### Call state machine

The durable state is held by Sancho. LiveKit room events are inputs to that state
machine, not the source of truth.

```text
ringing
  -> notice_consent
  -> intake
       -> emergency
       -> clinician_transfer
  -> brief
  -> approval_receipt
  -> closed
```

| State | Required behavior | Evidence written to Sancho |
| --- | --- | --- |
| `ringing` | Resolve the tenant from authenticated web context or the server-configured DID/trunk mapping. Check feature flags, clinical readiness, tenant concurrency, global capacity, and worker region. For web, refuse before token issuance if admission fails. For SIP, the first agent turn enforces admission before transcription, model use, or recording. | `call_id`, opaque `room_id`, channel, tenant, region, admission decision, policy and prompt-pack versions. |
| `notice_consent` | Present the approved call notice in the selected language. Web uses the existing consent records. PSTN receives a spoken notice and must give an affirmative response, preferably DTMF with a voice fallback. Placing a phone call is not consent. No recording starts here. | Notice version, language, channel, timestamp, consent method, consent record identifier, and whether consent was granted or declined. |
| `intake` | Explicitly dispatch `sancho-intake`. The agent loads call context from Sancho with a scoped service identity. Deterministic red-flag evaluation runs before any model call. Source spans are retained for each extracted answer. | Agent dispatch identifier, join time, transcript spans, rule results, model/provider metadata, and state transitions. |
| `emergency` | Stop normal intake. Speak approved emergency copy. Offer or perform the clinic-approved emergency transfer. Do not claim a clinician was notified unless Sancho confirms it. Do not diagnose. | Triggering rule and source span, copy version, transfer attempt and result, and final disposition. |
| `clinician_transfer` | Play an approved hold message. Dial the clinician into a consultation room, provide a source-linked summary, and move the clinician to the primary room only after acceptance. If unavailable, return to the caller with the approved fallback or callback path. | Queue entry and wait time, clinician target, consult-room identifier, acceptance or failure reason, and handoff result. |
| `brief` | Compile a draft brief from source-linked spans, apply redaction, and save it as a draft for clinician review. | Brief version, source-span references, redaction result, and authoring model/provider metadata. |
| `approval_receipt` | Use the existing clinician approval and pinned-key verification path from ADR 0001. The media plane cannot approve a case. Issue a receipt only after a valid approval. | Approval event, trusted key identifier, receipt identifier, and verification result. |
| `closed` | Disconnect agents, delete the room, stop any authorized Egress, release admission capacity, and apply retention timers. | End reason, duration, participant departure events, recording status, deletion job identifier, and final audit event. |

Additional non-happy-path states are `admission_queued`, `consent_declined`,
`transfer_failed`, `abandoned`, and `failed`. Each has a named reason. A failed
or abandoned call is never recorded as a completed intake.

Emergency instructions may be given before consent when needed to stop harm, but
no intake transcript, model processing, or recording may begin without consent
or another documented lawful basis approved for the deployment.

## Trust boundary and service identity

- The browser and Android client never receive the LiveKit API secret, SIP trunk
  credentials, or a tenant-admin credential.
- The Sancho API issues a short-lived room token only after tenant, consent, and
  admission checks. The token is limited to one room and the permissions needed
  by that participant. Reconnect uses the same opaque `call_id` and a fresh
  token; it does not create a second case.
- The agent receives a short-lived Sancho service identity with a fixed audience,
  `voice-agent` subject, server-issued `tenant_id`, `call_id`, `room`, and explicit
  scopes such as read-call, write-event, and request-transfer. The agent cannot
  choose or elevate those claims.
- LiveKit worker registration credentials are server-managed and are not exposed
  to patients. Project-level LiveKit credentials are not tenant authorization;
  access to Sancho remains scoped to the server-issued service identity.
- Tenant identity is never trusted from client audio, data-channel messages, SIP
  caller ID, room metadata, or dispatch metadata. Those inputs are validated
  against the server-side call record. Caller ID is treated as untrusted
  metadata.
- Dispatch metadata contains opaque identifiers and policy versions, not PHI.
  The agent fetches the minimum case context it needs from Sancho.
- Patient data-channel messages are untrusted input. The API validates schema,
  size, sender, current state, and idempotency key before accepting an event.
- SIP transfer and trunk operations are performed by a narrowly scoped Sancho
  control service or an explicitly authorized agent tool. The agent does not
  receive a general-purpose provider administrator credential.
- Audit records include token issuance without the token value, consent,
  admission, dispatch, joins and leaves, state transitions, transfer, brief,
  approval, receipt, access, export, and deletion. Raw audio and raw transcripts
  are not written to general application logs.

## Capacity, admission, and operations

### Admission

- Enforce per-tenant concurrent-call limits and a global concurrent-call limit.
- Reserve capacity for emergency and clinician-transfer paths.
- Configure maximum call duration, maximum queue time, and maximum intake turns.
- For web and Android, return a clear unavailable or queued response before a
  token is issued when admission fails.
- For PSTN, play an approved hold or overflow message. Offer a callback or clinic
  fallback when the wait exceeds policy. Do not leave the caller in silence.
- Admission is enforced before transcription, model use, or recording, even if a
  SIP room and SIP participant have already been created.

### Worker pool

- Use the LiveKit Agents worker-pool model. Each accepted job runs in its own
  subprocess [L4][L5].
- Keep a small warm pool for expected latency. Prewarm only assets that are slow
  to load and safe to share across jobs.
- Start capacity planning from LiveKit's guidance of 4 cores and 8 GB per agent
  server, with roughly 10–25 concurrent jobs depending on components such as
  noise cancellation and turn detection [L5]. This is a starting point, not a
  Sancho service-level commitment; load-test the selected stack.
- In custom deployments, use a load function that reflects both active jobs and
  resource pressure. LiveKit's default load function is average CPU utilization
  and its default load threshold is 0.7 [L6]. Scale up below that threshold, for
  example at 0.5, so capacity is added before workers stop accepting jobs [L5].
- LiveKit Cloud does not allow changing `load_fnc` and `load_threshold` [L6].
  When using Cloud agent hosting, enforce Sancho admission limits in the API and
  monitor agent availability and queue delay.
- Use health checks, active-job counts, time-to-agent-join, queue wait, transfer
  success, crash rate, and call completion as operational signals.

### Region and drain

- The India pilot uses India region pinning for SIP. Inbound trunks use the
  India endpoint form `<sip-subdomain>.india.sip.livekit.cloud`; outbound trunks
  set `destination_country` to `in` [L7].
- Region pinning restricts LiveKit SIP routing. It does not by itself place agent
  compute, STT, TTS, LLM, storage, or logs in India. Those components need their
  own region and contractual controls.
- If the project is pinned to India and that region is unavailable, calls fail
  rather than silently crossing to another region [L7]. Provider fallback must
  stay within approved regions.
- On deployment or shutdown, stop accepting new jobs, drain the admission queue,
  and let active calls finish. Configure a grace period longer than the maximum
  expected call; LiveKit notes that voice calls may need 10 minutes or more [L5].
- A crashed job must not create a duplicate intake. Reconnect or re-dispatch is
  keyed by `call_id` and resumes only after checking the durable Sancho state.
- Before connecting a dispatched SIP agent, confirm that the caller is still in
  the room. LiveKit documents that an agent joining after the caller leaves can
  otherwise recreate an empty room [L3].

## Provider matrix

| Provider or path | India pilot use | Inbound / outbound | Constraints |
| --- | --- | --- | --- |
| LiveKit Cloud media and SIP | Selected media/SIP control plane. | Both through SIP trunks; native numbers are inbound only. | Cloud project, region policy, eligible features, and contracts must be in place. |
| Exotel SIP | Candidate India trunk provider. | Inbound and outbound SIP. | LiveKit lists Exotel among tested SIP providers [L1]. Exotel documents India SIP trunking and TLS [E1]. Validate number availability, region pinning, and transfer behavior in the sandbox. |
| Plivo SIP | Candidate India trunk provider. | Inbound and outbound SIP. | LiveKit provides a Plivo trunk guide. Plivo India calls require LiveKit region pinning; calls fail without it [L13]. |
| Telnyx SIP | Candidate India trunk provider. | Inbound and outbound SIP. | LiveKit provides a Telnyx trunk guide, including region-based endpoints and outbound authentication details [L14]. Validate India numbering and transfer behavior in the sandbox. |
| LiveKit Phone Numbers | Not selected for India. | US inbound only. | LiveKit documents US-only numbers, inbound-only support, and no `TransferSIPParticipant` support for these numbers [L8]. |
| Pipecat carrier WebSockets | Not selected as the media plane. | Provider-specific inbound/outbound media streams. | Pipecat documents these paths for simple workflows and says they lack advanced transfers and reconnects [P2]. |
| Self-hosted LiveKit | Not the default. | Media plus separately deployed SIP service. | A LiveKit Cloud BAA does not cover self-hosted LiveKit [L2]. Requires a separate operations and compliance decision. |

Provider selection is a deployment choice behind Sancho's trunk interface. The
room, consent, state-machine, and audit contracts do not change when the provider
changes.

## Compliance and data handling

### India DPDP

For the India pilot, the clinic is expected to act as the Data Fiduciary because
it determines the purpose and means of clinical intake. Sancho is expected to act
as a Data Processor when it processes personal data on documented instructions
from the clinic. The final role allocation must be confirmed in the clinic
contract and privacy notice; the DPDP Act and 2025 Rules are the governing
references [I1][I2].

The implementation must provide:

- A call notice that identifies the clinic and Sancho, states the purpose,
  describes audio, transcript, call metadata, briefs, and recipients, names the
  relevant subprocessors, explains retention, and gives a route for withdrawal,
  rights requests, and grievances.
- Notice before intake. Web and Android show the notice before opening the
  microphone; PSTN hears it before intake questions. The notice version, language,
  timestamp, and consent result are recorded.
- Separate consent for recording. Consent to a call or to cloud processing is not
  consent to store the audio.
- Recording off by default. If a clinic enables recording, the patient must see
  or hear an active recording notice, the recording must be encrypted and
  access-controlled, and it must have a deletion date. Call audio is not used for
  model training or secondary product development under this ADR.
- A clinic-approved retention schedule for audio, transcripts, briefs, call
  metadata, and audit logs. The DPDP Rules include record and log obligations;
  exact periods must be set after legal review rather than inferred from this
  ADR [I2].
- Automated deletion or return at the end of the agreed period, with a documented
  legal-hold exception and an audit record of the deletion.
- Processor terms covering confidentiality, security, subprocessors, breach
  notification, audit assistance, and deletion or return.
- Region and cross-border review for every component that handles call data.
  LiveKit region pinning alone is not a complete DPDP or telecom compliance
  determination.

### HIPAA

HIPAA is in scope only for a US deployment that involves a covered entity or
business associate relationship and protected health information. HHS describes
BAAs as the written assurance required when a business associate handles PHI for
a covered entity [H1][H2].

If a US deployment handles PHI:

- Execute a BAA with Sancho. Sancho must put downstream BAAs or equivalent
  agreements in place with subprocessors that create, receive, maintain, or
  transmit PHI on its behalf.
- Use a LiveKit Cloud project on an eligible plan. LiveKit lists Scale,
  Enterprise, and the Startup program as eligible plans, subject to review and
  approval [L2].
- Send PHI only through projects listed in the effective BAA and only through
  eligible products and features.
- Do not treat self-hosted LiveKit as covered by a LiveKit Cloud BAA [L2].
- Do not treat STT, TTS, LLM, storage, analytics, or SIP provider services as
  covered by LiveKit's BAA. They require their own agreements [L2].

No PHI may be sent to a US voice deployment before the relevant BAAs are in
effect.

## Rollout

| Phase | Scope | Exit criteria |
| --- | --- | --- |
| 0. Contracts and skeleton now | Add the call, consent, admission, dispatch, state-machine, service-identity, audit, and retention contracts. Keep production voice disabled. | Schemas and tests exist; threat model and DPDP role allocation are reviewed; clinical owners accept the state machine and copy requirements; no production credentials or PHI are used. |
| 1. Synthetic room | Web and Android clients join a LiveKit room with synthetic audio. Explicit dispatch, consent refusal, reconnect, red-flag short-circuit, and close are exercised. Recording remains off. | Automated tests cover every state and failure branch; no real patient data; agent join and reconnect are idempotent; audit events are complete. |
| 2. SIP sandbox | Configure one India provider trunk, DID, dispatch rule, India region pinning, DTMF consent, hold message, and warm transfer using staff test calls. | Inbound and outbound test calls pass; transfer success and failure are recorded; caller ID is not used for authorization; provider-specific restrictions are documented. |
| 3. Limited clinic pilot | One clinic, bounded concurrency, reviewed red-flag and prompt packs, clinician transfer, retention jobs, incident runbook, and daily review. | Clinical sign-off, DPDP contract and notice approval, security review, load and drain tests, recording-off proof, transfer runbook, and rollback drill are complete. |
| 4. Scale | Autoscaling, capacity tuning, provider failover within approved regions, and operational alerts. | Load tests meet agreed admission and latency budgets; drain and crash recovery do not duplicate intakes; cost and incident reviews are accepted. |

A phase may not be skipped by setting an environment variable. Each phase has
its own evidence and approval record.

## Consequences and risks

### Consequences

- Sancho operates one room and call-state abstraction across web, Android, and
  PSTN instead of maintaining separate clinical workflows per channel.
- LiveKit owns media and SIP complexity; Sancho keeps policy, consent, clinical
  governance, and approval authority.
- SIP providers can be changed without changing the call state machine or brief
  and receipt contracts.
- Pipecat remains available for later pipeline experiments without duplicating
  the media plane.
- The pilot adds LiveKit, SIP provider, agent compute, model-provider, clinical
  review, and compliance costs.

### Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| The existing prototype records every session. | Recording defaults off; Egress requires separate consent and a policy flag; add a test that no Egress starts without both. |
| A LiveKit plan or feature is assumed to be HIPAA-covered. | Verify the effective BAA, project list, eligible services, and subprocessor BAAs before PHI. Self-hosted LiveKit is not covered by the Cloud BAA [L2]. |
| Provider transfer behavior differs. | Test DTMF, hold, warm transfer, failure, and caller ID behavior for each provider in the SIP sandbox. |
| India region pinning causes call failure during an outage. | Treat this as fail-closed behavior; configure only approved fallback routes and a clinic fallback message [L7]. |
| Caller ID or room metadata is used as tenant authorization. | Resolve tenant only from authenticated context or server-configured DID/trunk mapping; validate all metadata against the call record. |
| Queue or worker exhaustion silently drops calls. | Enforce admission before intake, play approved hold copy, record queue and failure reasons, and alert on wait time and abandonment. |
| A worker crash or reconnect creates a duplicate intake. | One subprocess per job, idempotent dispatch, durable Sancho state, and caller-presence checks before connecting [L3][L4]. |
| Unreviewed clinical copy reaches a patient. | Keep the feature flag off until clinical review; version prompts and red-flag packs; fail closed to `unclear` when a reviewed pack is absent. |
| Call data leaks through logs or room names. | Use opaque identifiers, keep PHI out of dispatch metadata and general logs, and audit access to transcripts and recordings. |
| Pipecat becomes a second stack. | Any future Pipecat work must use LiveKit as the media plane and pass a new decision review before adding telephony infrastructure. |

## Non-goals

- Diagnosing, triaging, prescribing, or replacing clinician judgement.
- Autonomous emergency-service dispatch. The system provides approved instructions
  and clinic-approved transfer paths.
- Video consultation, general conferencing, or a multi-tenant shared call room.
- Default call recording or secondary use of call audio.
- Model training on patient calls under this ADR.
- Replacing the existing pinned-key clinician approval and receipt verification.
- Building a SIP server, carrier interconnect, or PSTN network inside Sancho.
- Deploying Pipecat as a second media or telephony control plane.
- Enabling production voice through this ADR alone.

## References

### LiveKit

- [L1] Telephony introduction: <https://docs.livekit.io/telephony/>
- [L2] HIPAA and BAA coverage: <https://docs.livekit.io/deploy/admin/hipaa/>
- [L3] Agent dispatch: <https://docs.livekit.io/agents/server/agent-dispatch/>
- [L4] Agent job lifecycle: <https://docs.livekit.io/agents/server/job/>
- [L5] Self-hosted agent deployments, sizing, load balancing, and drain:
  <https://docs.livekit.io/deploy/custom/deployments/>
- [L6] Agent server options, load thresholds, and drain:
  <https://docs.livekit.io/agents/server/options/>
- [L7] SIP region pinning: <https://docs.livekit.io/telephony/features/region-pinning/>
- [L8] LiveKit Phone Numbers: <https://docs.livekit.io/telephony/start/phone-numbers/>
- [L9] DTMF: <https://docs.livekit.io/telephony/features/dtmf/>
- [L10] Agent-assisted warm transfer:
  <https://docs.livekit.io/telephony/features/transfers/warm/>
- [L11] Cold transfer with SIP REFER:
  <https://docs.livekit.io/telephony/features/transfers/cold/>
- [L12] SIP dispatch rules: <https://docs.livekit.io/telephony/accepting-calls/dispatch-rule/>
- [L13] Plivo SIP trunk guide:
  <https://docs.livekit.io/telephony/start/providers/plivo/>
- [L14] Telnyx SIP trunk guide:
  <https://docs.livekit.io/telephony/start/providers/telnyx/>

### Pipecat

- [P1] LiveKit transport:
  <https://docs.pipecat.ai/api-reference/server/services/transport/livekit>
- [P2] Telephony overview and WebSocket limitations:
  <https://docs.pipecat.ai/pipecat/telephony/overview>
- [P3] Pipecat framework introduction:
  <https://docs.pipecat.ai/pipecat/get-started/introduction>
- [P4] Development runner and transports:
  <https://docs.pipecat.ai/api-reference/server/utilities/runner/guide>

### Providers

- [E1] Exotel SIP trunking over TLS in India:
  <https://docs.exotel.com/dynamic-sip-trunking/exotel-sip-trunking-tls-india>

### India DPDP and HIPAA

- [I1] Digital Personal Data Protection Act, 2023, official MeitY PDF:
  <https://www.meity.gov.in/static/uploads/2024/06/2bf1f0e9f04e6fb4f8fef35e82c42aa5.pdf>
- [I2] Digital Personal Data Protection Rules, 2025, official MeitY PDF:
  <https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf>
- [H1] HHS, Privacy Rule: Business Associates:
  <https://www.hhs.gov/hipaa/for-professionals/privacy/guidance/business-associates/index.html>
- [H2] HHS, Business Associate Contracts:
  <https://www.hhs.gov/hipaa/for-professionals/covered-entities/sample-business-associate-agreement-provisions/index.html>
