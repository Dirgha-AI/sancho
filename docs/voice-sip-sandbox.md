# SIP sandbox runbook: India inbound and outbound on LiveKit Cloud

**Status:** Draft for review and execution after sign-off. This runbook defines a
**synthetic, staff-only SIP sandbox**. It does **not** authorize production voice,
patient calls, PHI, recording, emergency dispatch, or a public clinic number.

**Date:** 2026-12-08

**Decision:** `docs/decisions/0002-voice-media-plane.md` (ADR 0002), phase 2,
"SIP sandbox". This runbook is the operating procedure for that phase. Where this
document and ADR 0002 disagree, ADR 0002 wins.

**Companion documents:**

- `docs/decisions/0002-voice-media-plane.md` - media plane, trust boundary, state
  machine, rollout gates.
- `docs/voice-call-compliance.md` - DPDP, consent, retention, and clinical-boundary
  checklist. Items marked **Counsel-review** there remain counsel-review here.

Vocabulary follows ADR 0002 and the compliance checklist. This runbook uses "call",
"consent", "dispatch", "transfer", and "recording" in the ADR's sense. The repository
root `AGENTS.md` names a `GLOSSARY.md`; that file is not present in this worktree, so
this document does not cite it as a source.

**What this document is not:** it is not evidence that any call succeeded. It
contains **no executed test results**. Every row in section 17 starts as `NOT RUN`
and becomes `PASS` or `FAIL` only when a named person links raw evidence to it.
Preparing this document created no account, used no credential, and placed no call.

---

## 1. Scope and authorization

### 1.1 In scope

- One LiveKit Cloud project dedicated to the sandbox, not shared with production.
- One India SIP provider trunk, one India DID, one inbound trunk, one dispatch
  rule, one outbound trunk.
- India region pinning for SIP, as described by LiveKit.
- Explicit agent dispatch through `room_config.agents`.
- DTMF consent, an approved hold message, one warm-transfer path, one cold-transfer
  path.
- Staff-to-staff synthetic calls, including a scripted red-flag short circuit.
- Recording-off proof at three layers: Sancho/Egress, LiveKit agent observability,
  and the SIP provider.
- Audit and observability checks, a rollback drill, and a cost cap.

### 1.2 Out of scope and not authorized

- Any real patient, patient phone number, patient record, or PHI.
- A production tenant, production DID, production LiveKit project, or production
  provider account.
- Enabling `apps/api/src/server.ts` away from `livekit: null`, or setting
  `voiceEnabled` true in a deployment that can receive public traffic.
- Call recording, transcription retention beyond the test window, model training,
  or secondary use of call audio.
- Dialing emergency services (112, 108, 911) or simulating an emergency dispatch.
- Marketing, patient-facing copy, or a public clinic phone number.
- A second media or telephony stack (Pipecat, carrier WebSockets, a self-hosted
  LiveKit SIP service).
- Any provider contract, BAA, or DPDP determination. Those are separate approvals.

### 1.3 Stop conditions

Stop the sandbox immediately if any of the following happens:

1. A real patient or a person outside the named staff test group reaches the DID.
2. Any PHI appears in a transcript, dispatch metadata, room name, log, ticket, or
   chat.
3. An Egress participant, recording file, `egress_started` webhook, or provider
   recording appears.
4. A caller is told a clinician was notified when no clinician accepted.
5. A call crosses outside India when the project is pinned to India.
6. A test call is placed from a number or to a number not on the approved staff
   list.
7. The cost cap in section 19 is reached.

The stop action is section 18. Stopping is not a failure of the runbook; it is the
runbook working.

---

## 2. Exit criteria

ADR 0002 defines the phase 2 exit as: configure one India provider trunk, DID,
dispatch rule, India region pinning, DTMF consent, hold message, and warm transfer
using staff test calls; inbound and outbound calls pass; transfer success and
failure are recorded; caller ID is not used for authorization; and provider-specific
restrictions are documented.

This runbook adds four operating exits:

- Recording-off proof is attached from all three layers.
- The audit event list in section 15 is populated for every test call.
- A rollback drill has been executed and timed.
- The cost cap has not been exceeded, and the weekly cost review is signed.

The sandbox does **not** exit into phase 3 by passing. Phase 3 has its own clinical,
DPDP, security, load, and rollback gates in ADR 0002.

---

## 3. Roles and prerequisites

### 3.1 Named roles

No role may be held by an unnamed group account. Record names in the sandbox
ticket, not in this repository.

| Role | Accountable for | Must be named before first call |
| --- | --- | --- |
| Sandbox owner | Scope, stop/continue decision, evidence pack | Yes |
| Telephony engineer | Provider trunk, DID, LiveKit trunks, dispatch rule | Yes |
| LiveKit project admin | Project, keys, region request, webhooks, quotas | Yes |
| Agent owner | Worker build, dispatch name, drain, logs | Yes |
| Clinical reviewer | Notice, consent, hold, emergency, transfer copy | Yes |
| Privacy/DPO or counsel | Staff notice, DPDP role, provider subprocessors, retention | Yes (**Counsel-review**) |
| Security reviewer | Keys, least privilege, caller-ID trust, log hygiene | Yes |
| Incident/on-call owner | Stop action, rollback, notification | Yes |
| Billing owner | Cost cap, alerts, weekly review | Yes |
| Evidence verifier | Independent check of every PASS | Yes, and not the test author |

### 3.2 Technical prerequisites

- A LiveKit Cloud project created for this sandbox only. Confirm plan, quotas, and
  whether India region pinning or a feature request is required. The Build plan has
  hard caps; see section 19.
- LiveKit API key and secret stored in the sandbox secret store, never in a shell
  history, a ticket, or this document. Use a separate key pair from production.
- A SIP provider account with India KYC complete and an India DID assigned to the
  sandbox trunk. Exotel calls its DID an Exophone. Plivo and Telnyx sell numbers.
- At least two staff test phones and two clinician test phones (one to accept, one
  set to busy or no-answer). Each staff member has given written consent to a
  synthetic test call and to the minimal call metadata being retained for the
  sandbox review.
- A worker build that passes ADR phase 1 (synthetic room) and the SIP prerequisites
  in section 4. Do not dial the DID until section 4 is closed.
- Clinical approval of the exact sandbox notice, DTMF prompt, hold message, decline
  message, emergency copy, and transfer scripts. Version each artifact.
- DPO/counsel approval of the staff notice and the sandbox data map. Staff phone
  numbers and voices are personal data even when the content is synthetic.
- An incident channel, a change ticket, and a rollback owner on call for every test
  window.
- Provider-side call recording disabled in writing or by screenshot before the first
  call. This is a provider control, not a LiveKit control.

### 3.3 What "synthetic" means here

Synthetic means: no real patient, no real patient record, no real clinical decision,
and no real identifier beyond the staff member's own phone number. Staff may read a
scripted answer sheet. Staff must not discuss their own health, a real relative, or
a real case. If a staff member forgets and does so, stop the call, mark the recording
status, and treat the utterance as personal data requiring deletion.

### 3.4 Boundary matrix

| Item | Sandbox allows | Sandbox forbids | Control |
| --- | --- | --- | --- |
| Callers | Named staff with written consent | Patients, public callers, real relatives | `allowed_numbers` + unlisted DID + test window |
| Call content | Scripted synthetic answer sheet | Real symptoms, medicines, diagnoses, identifiers | Clinical test pack + operator observation |
| Phone numbers | Staff test numbers | Patient numbers, clinic public number | Provider configuration + ticket access control |
| Case data | Opaque `call_ref` | Case IDs, names, addresses, PHI | Dispatch/room metadata whitelist + code review |
| Recording | None | Egress, provider recording, observability audio | Section 14 proof at three layers |
| Transcripts | Ephemeral test output, deleted by date | Retention for clinical use, model training | Retention setting + deletion record |
| LiveKit project | Dedicated sandbox project | Production project or shared keys | Project naming + key separation |
| Provider account | Sandbox trunk and DID | Production trunk, clinic main line | Account separation + rollback unmap |
| Clinician | Test phone, scripted acceptance | Real patient handoff | Synthetic case only |
| Copy | Draft sandbox copy approved by clinical reviewer | Patient-facing or marketing copy | Versioned copy + review gate |

If a row is ambiguous, stop and ask the sandbox owner. Ambiguity is not permission.

---

## 4. Current repository state and blocking gaps

These are facts observed in this worktree on 2026-12-08. They are not test results.
They define work that must land before a DID is dialed.

| Capability | Current state in this tree | Required before the SIP sandbox | Blocking? |
| --- | --- | --- | --- |
| API voice lane | `apps/api/src/server.ts` hardcodes `livekit: null`; `apps/api/src/app.ts` defaults `voiceEnabled` false. | Keep disabled during the sandbox. The sandbox agent joins rooms directly; it does not need the browser token route. | No, by design |
| Worker skeleton | `services/voice-agent/` is non-live: it refuses to start an audio pipeline and has no job registration, DTMF, hold, or transfer. | Use the reviewed worker that passed phase 1, or finish the phase 1 build. | Yes |
| Prototype agent | `infra/voice/agent/sancho_voice/main.py` registers `sancho-intake`, connects to the room, and runs `IntakeSession`. | A SIP-capable build that satisfies the rows below. | Yes |
| Caller-presence check | `main.py` now checks server-side participant presence before `ctx.connect()` and shuts down when no remote caller is present. Covered by `tests/test_main_entrypoint.py`. | Re-run against a real LiveKit sandbox; the current proof uses a stub. | Verification only |
| Dispatch metadata | `main.py` now reads and validates `ctx.job.metadata` only, with a strict whitelist (`call_ref`, `policy`, optional `language`) and no raw case ID. | Resolve `call_ref` through Sancho with scoped service identity before any case access. | Yes |
| Room metadata | `apps/api/src/routes/voice.ts` writes `{"caseId": ..., "language": ...}` into LiveKit room metadata. The prototype agent reads that field. | Use an opaque `call_ref` and policy version. Resolve case context through Sancho. Do not put a case ID in room metadata. | Yes |
| Consent | The prototype has no notice/DTMF gate. It starts `IntakeSession` immediately. | Play the approved notice, collect DTMF 1/2 (with an approved fallback), and write the consent record before any question, STT, model call, or recording. | Yes |
| Hold and transfer | No hold, warm transfer, consult room, `MoveParticipant`, or `TransferSIPParticipant` implementation. | Implement the reviewed warm path and, if approved, a clinic-controlled cold path. | Yes |
| Logging | `main.py` now logs fixed codes plus opaque job/room/call references and language, never case ID, phone number, transcript, name, or raw metadata. | Re-run the log-hygiene check against the sandbox deployment. | Verification only |
| Recording | `IntakeSession` defaults `recording_enabled=False` and requires both the flag and a `recording_consent_id`. `main.py` passes neither. `infra/voice/agent/tests/test_session_recording.py` covers default-off and consent-required. | Keep the gate; add the runtime proof in section 14. Do not add a recording flag for the sandbox. | No, keep as-is |
| SIP trunks and DID | None. ADR 0002 states no production DID, trunk, dispatch rule, or India policy exists in application code. | Create the sandbox objects in sections 7-9. | Yes, external |
| Call audit | No complete call audit trail for SIP events. | Write the events in section 15 to Sancho before claiming a test passed. | Yes |
| Clinical pack | The bundled red-flag pack is `machine_draft`; `readiness()` reports `reviewedPack: False`. | Clinical approval of the sandbox copy and the exact red-flag test phrase. No patient-facing use. | Yes |

**Rule:** if any "Yes" row is open, the sandbox may configure trunks and place
**provider test calls to a staff phone with no agent**, but may not accept an
inbound DID call into the intake agent. That limited provider test is itself a
recorded test and still obeys sections 3, 14, and 18.

---

## 5. Target call flow

### 5.1 Inbound

```text
staff phone
  -> India PSTN
  -> provider trunk (TLS, SRTP where available)
  -> LiveKit India SIP endpoint
  -> inbound trunk (DID, allowed callers, media policy)
  -> dispatch rule (per-call room, explicit agent)
  -> room: SIP participant + sancho-intake
  -> notice -> DTMF consent -> intake -> emergency or transfer -> close
```

### 5.2 Outbound and warm transfer

```text
Sancho control service or agent tool (scoped)
  -> CreateSIPParticipant
  -> outbound trunk (destination_country = in)
  -> provider -> staff/clinician phone
  -> consultation room
  -> clinician accepts
  -> MoveParticipant to the caller's primary room
```

### 5.3 Trust boundary

- LiveKit owns media, rooms, SIP signaling, DTMF transport, and transfer
  primitives.
- Sancho owns tenant resolution, admission, consent records, clinical state,
  briefs, approval, audit, and retention.
- The tenant is resolved only from authenticated web context or a server-configured
  DID-to-tenant mapping. It is never resolved from caller ID, SIP headers, room
  metadata, dispatch metadata, or a data-channel message. Caller ID is untrusted
  metadata (section 13).
- The agent receives a short-lived Sancho service identity. It does not receive a
  provider administrator credential or the LiveKit project secret.

---

## 6. Provider selection matrix for India

This matrix is a decision aid, not a vendor selection. The final choice is a
deployment decision behind Sancho's trunk interface. Every "Verify" cell must be
closed in the sandbox register (section 20) before the provider is called selected.

Legend: **Yes** = documented by the cited official source; **Verify** = not
established by the source read for this runbook, or depends on the account; **No** =
documented as unsupported.

| Criterion | Exotel | Plivo | Telnyx | LiveKit Phone Numbers |
| --- | --- | --- | --- | --- |
| India DID / number | Yes, Exophone; KYC required | Yes, numbers in India inventory; KYC/eligibility Verify | Verify; India number coverage and eligibility not established here | No: US numbers only |
| India SIP point of presence | Yes, Mumbai PoP for vSIP over TLS | Yes, India signaling/media ranges published | Verify; choose regional signaling address | Not applicable |
| Signaling security | SIP over TLS on 443; SRTP media | TLS and SRTP available; secure trunking toggle | TLS and SRTP available | Managed by LiveKit |
| Media ports | SRTP UDP 10000-40000 | UDP 10000-30000 per published ranges | Verify per connection | Managed |
| Inbound routing model | Exotel Flow, Connect applet with `sip:<trunk_sid>`, plus destination URI | Origination URI to LiveKit endpoint; number linked to inbound trunk | FQDN connection to LiveKit endpoint; number associated | Dispatch rule only |
| Outbound authentication | IP ACL and/or SIP digest credentials; confirm which applies to the sandbox | Credential list and/or IP ACL | Credential authentication plus `X-Telnyx-Username` header | Not supported (no outbound) |
| SIP REFER / cold transfer | Verify; `REFER` appears in Exotel's Allow header but transfer support is not stated in the TLS guide | Yes, SIP REFER supported by default; `transfer_to` must be `sip:+E164@<trunk>.zt.plivo.com` | Yes; enable "Confirm blind transfer" for status updates | No: `TransferSIPParticipant` unsupported |
| Warm transfer | Verify end to end; LiveKit warm transfer is provider-independent once media works | Yes, provider-independent once media works; REFER not required for warm | Yes, provider-independent once media works | Not applicable |
| India region pinning requirement | Configure the India endpoint; confirm whether Exotel requires a specific LiveKit region | Required: LiveKit documents that India calls fail without region pinning | Configure regional endpoint; India requirement Verify | Not applicable |
| Rate / capacity note | Default 20 calls per minute per trunk; request an increase if needed | Account-level CPS default 1-2 depending on plan; trunk 1 CPS | Outbound voice profile can carry a daily spend limit | Plan number limits |
| LiveKit provider guide | No dedicated LiveKit guide; Exotel is in LiveKit's tested-provider list | Yes | Yes | Yes (numbers) |
| Sandbox verdict | Primary candidate for an India-first pilot | Strong fallback; India pinning is explicit | Only after India number and transfer behavior are confirmed | Excluded for India |

### 6.1 Selection guidance

- **Start with Exotel** when the clinic already has an India entity, KYC, and an
  Exophone, and when inbound calls must terminate on an Indian number with an
  India PoP. Its TLS guide is the most India-specific official source in this set.
- **Use Plivo as the documented fallback** when Exotel's Flow requirement, TLS-only
  posture, or 20 CPM default does not fit. Plivo's LiveKit guide is the most
  complete, and its REFER behavior is documented. India calls require region
  pinning, which is a hard configuration requirement, not a preference.
- **Use Telnyx only if** it confirms an India DID and the commercial terms the
  clinic needs. Its LiveKit guide is good, but India coverage and transfer-status
  behavior are not established by the sources read here.
- **Do not use LiveKit Phone Numbers for India.** They are US-only, inbound-only,
  and do not support `TransferSIPParticipant`.

### 6.2 Provider-specific facts that must be verified in the sandbox

Do not treat any of these as true until the register in section 20 has evidence.

1. Exotel: whether the LiveKit-assigned static IPs can be entered as ACL entries, or
   whether Exotel requires individual `/32` entries. Exotel's quick start says to
   repeat the call for each distinct static IP and not to use CIDR ranges on the
   trunk.
2. Exotel: whether inbound uses digest credentials, IP ACL, or both for the sandbox
   trunk. Its TLS guide says IP whitelisting with no registration; its quick start
   also documents digest credentials and names LiveKit's `authUsername` /
   `authPassword`.
3. Exotel: the exact inbound destination URI form and port for the LiveKit India
   endpoint, including `;transport=tls` and whether `:5061` is required.
4. Exotel: whether `TransferSIPParticipant` (SIP REFER) succeeds through the
   Exotel trunk, and what status code or reason is returned on failure.
5. Plivo: whether the account can purchase an India number and what KYC or
   address proof is required.
6. Plivo: that the LiveKit project is actually region-pinned to India, not merely
   configured with an India endpoint. India calls fail without it.
7. Plivo: cold-transfer `transfer_to` format and whether the destination is
   restricted to the `.zt.plivo.com` trunk domain.
8. Telnyx: whether an India DID is available and assignable to the sandbox
   connection.
9. Telnyx: the correct regional signaling address for India and whether the
   `X-Telnyx-Username` header is required on the outbound trunk.
10. Telnyx: whether "Confirm blind transfer" must be on, and what transfer status is
    returned when it is off.
11. All providers: whether account-level or trunk-level call recording is off, and
    how that is proven.
12. All providers: the exact caller-ID presentation for the sandbox DID, and whether
    the provider rewrites `From` or `P-Asserted-Identity`.

---

## 7. LiveKit Cloud project and India region pinning

### 7.1 Create the project

1. Decide the project data region with the DPO **before creating the project**.
   LiveKit fixes the project data region at creation; it determines where session
   analytics and agent observability data are stored. Region pinning for telephony
   does not move that data. LiveKit states this separation explicitly.
2. Create a new LiveKit Cloud project named for the sandbox, for example
   `sancho-voice-sandbox-in`. Do not reuse a production project.
3. Record the project ID, SIP subdomain, and SIP URI from **Project settings**. The
   SIP subdomain is the project ID without the `p_` prefix.
4. Create a dedicated API key pair. Store it in the sandbox secret store. Do not put
   it in a request file committed to git.
5. Configure a webhook endpoint for room, participant, agent-job, and egress events.
   Use a sandbox-only receiver with a signing key separate from production.

### 7.2 Pin SIP to India

LiveKit exposes two related controls. Use both correctly.

| Control | What it does | How to set it | What it does not do |
| --- | --- | --- | --- |
| Region-based SIP endpoint | Sends inbound SIP traffic only to India SIP nodes | Configure the provider origination URI as `{sip_subdomain}.india.sip.livekit.cloud` (with the provider's required transport suffix) | Does not pin realtime SDK traffic, agent compute, STT/TTS/LLM, storage, or logs |
| `destination_country` on the outbound trunk | Originates outbound calls from India | Set `"destination_country": "in"` on the stored outbound trunk, or inline per call | Does not pin inbound calls |
| Project region pinning (protocol-based) | Restricts realtime SDK traffic to a region group; LiveKit must enable it | Request through LiveKit Support; LiveKit documents Scale-plan availability for protocol-based pinning | Does not replace the SIP region endpoint; for SIP, the server rejects rather than retries |

Operational consequences to record:

- India is a **single-location** region group with **no in-region redundancy** in
  LiveKit's published region table. Treat an India-region outage as a fail-closed
  event, not as permission to route through another country.
- LiveKit documents that when a project is pinned to a region and that region is
  offline, calls fail instead of silently crossing. Confirm the exact behavior for
  the India SIP endpoint during the sandbox and record it.
- The provider must have a clinic-approved fallback number or message for the
  fail-closed case. A caller must never hear silence.

### 7.3 Static IPs and provider allowlisting

LiveKit publishes static ranges that cover realtime, SIP signaling and media, and
webhooks for Canada, EU, India, Japan, Mexico, and US. As published on 2026-12-08:

```text
143.223.88.0/21
161.115.160.0/19
153.57.128.0/18
```

Verify the current list before configuring a provider ACL. The India region uses
these ranges, and a regional endpoint such as `<subdomain>.india.sip.livekit.cloud`
keeps traffic inside them. If the provider cannot accept CIDR blocks, use digest
credentials instead, or add the individual addresses the provider requires. This is
an Exotel-specific open question (section 6.2).

### 7.4 Agent placement

- If the agent is deployed to LiveKit Cloud, create or deploy it in the `ap-south`
  (Mumbai) agent region **first**. LiveKit fixes an agent deployment's region at
  creation and does not allow changing it later; moving regions means creating a new
  deployment. Agent deployment regions are separate from SIP pinning.
- With a single deployment, all dispatched jobs go to that deployment. If you later
  add deployments in other regions, LiveKit may connect users to an agent in a
  different region when the nearest one is at capacity; use explicit per-region
  agent names and dispatch if that is not acceptable. Do not claim agent compute is
  pinned to India unless it was deployed there and no other deployment exists.
- If the agent runs on Sancho infrastructure, record the compute region and the
  regions of STT, TTS, LLM, storage, and logging. SIP pinning does not cover them.
- Region pinning alone is not a DPDP or telecom compliance determination. ADR 0002
  requires a separate region and cross-border review.

### 7.5 Verification before any DID call

- [ ] The SIP URI ends in `.india.sip.livekit.cloud` in the provider configuration.
- [ ] The outbound trunk has `destination_country: "in"`.
- [ ] The review record states whether protocol-based project pinning is enabled,
      requested, or not applicable.
- [ ] The agent deployment region is recorded, or the self-hosted compute region is.
- [ ] The project data region was chosen before project creation and is recorded.
- [ ] The provider fallback number or message is recorded.
- [ ] No production project, key, or webhook is used.

---

## 8. Provider trunk and DID setup

All examples use placeholders. Never commit a real DID, account SID, username,
password, or API key. Use the sandbox secret store and a request file outside git.

### 8.1 Common steps

1. Complete provider KYC and purchase or assign one India DID. Record the DID, the
   provider account, and the KYC owner in the sandbox ticket.
2. Create one inbound trunk and one outbound trunk, or one bidirectional trunk if
   the provider supports it. LiveKit notes the same provider trunk can back both a
   LiveKit inbound and outbound trunk; create the LiveKit inbound trunk once.
3. Configure inbound origination to the LiveKit India SIP endpoint. Prefer TLS.
   Enable SRTP if the provider and LiveKit both support it.
4. Configure outbound termination with either digest credentials or an IP ACL, per
   the provider. If IP ACL is the only option, allowlist the LiveKit India static
   ranges or the individual addresses the provider accepts.
5. Disable provider-side call recording. Capture a screenshot or settings export.
6. Confirm the provider's caller-ID behavior for the sandbox DID. It must present
   the sandbox DID, not a staff mobile and not a random number.
7. Confirm the provider's CDR or call-log location and retention for the sandbox.
8. Record the provider's rate limit and any default cap.

### 8.2 Exotel

Official sources: Exotel SIP Trunking overview, Quick Start, and TLS (India) guide.

- Exotel's TLS guide describes SIP over TLS on port 443, SRTP media on UDP
  10000-40000, and IP whitelisting rather than SIP registration. It lists a Mumbai
  PoP and a default vSIP rate limit of 20 calls per minute per trunk.
- The Quick Start documents a logical trunk, phone-number mapping, ACL entries,
  digest credentials, a destination URI, and an Exotel Flow with a Connect applet
  whose dial target is `sip:<trunk_sid>`. It also names LiveKit's `authUsername` /
  `authPassword` as the digest pair to use.
- The Quick Start's SIP system table lists port 443 for TLS or 5070 for TCP. The TLS
  guide's outbound INVITE example targets port 5070, while its inbound example shows
  Exotel on 443 and the customer endpoint on 5061. Treat the exact Exotel endpoint,
  port, and transport as **Verify** and settle it with Exotel before the first call.
- Exotel's KYC page says IP-PSTN-based Exophones can be used only from the region
  where KYC was completed, and that this use case is currently available in
  Bangalore, AP, and Mumbai. Confirm the clinic's KYC region and Exophone type before
  buying the sandbox number. A number that cannot be used for the intended IP-PSTN
  interconnect is a commercial blocker, not a configuration bug.

Sandbox sequence:

1. Create the Exotel trunk and map the Exophone to it.
2. Add the LiveKit static addresses to the Exotel ACL, or create digest credentials
   and use them in the LiveKit outbound trunk. Confirm which mechanism the sandbox
   trunk uses.
3. Set the destination URI to the LiveKit India endpoint with the transport suffix
   the Exotel trunk expects. Confirm `;transport=tls` and the port.
4. Create the Exotel Flow and Connect applet with `sip:<trunk_sid>`.
5. Map the Exophone to the Flow.
6. Record whether the Exotel account can pass SIP REFER for cold transfer. Do not
   promise cold transfer until this is proven.

### 8.3 Plivo

Official sources: Plivo Zentrunk SIP Trunking guide and the LiveKit Plivo guide.

- Plivo supports TLS and SRTP, and publishes India signaling and media ranges.
- Plivo's LiveKit guide uses an origination URI with `;transport=tcp` by default and
  `;transport=tls` when secure trunking is on.
- Plivo supports SIP REFER by default for inbound and outbound calls. For transfers
  through a Plivo trunk, LiveKit documents that `transfer_to` must be a SIP URI of
  the form `sip:+E164@<trunk-id>.zt.plivo.com`, not a bare `tel:` URI.
- LiveKit documents that India calls from a Plivo India number, or calls dialing
  India, fail without region pinning.
- Plivo's account-level CPS default is 1-2 depending on plan, with 1 CPS per trunk.
  A sandbox does not need more, but a load test later will.

Sandbox sequence:

1. Create the Plivo inbound trunk with the LiveKit India endpoint as the primary
   origination URI, using `;transport=tls` if secure trunking is enabled.
2. Link the India number to the inbound trunk.
3. Create the outbound trunk with a credential, retrieve the termination domain
   (`<trunk-id>.zt.plivo.com`), and use it as the LiveKit outbound `address`.
4. Record the exact `transfer_to` form and test it in T09.
5. Capture a screenshot showing India region pinning is enabled.

### 8.4 Telnyx

Official sources: Telnyx SIP Trunking overview and the LiveKit Telnyx guide.

- Telnyx requires a paid account for LiveKit integration; trial limitations apply.
- The LiveKit guide uses an FQDN connection to the LiveKit endpoint, an outbound
  voice profile, credential authentication, and an `X-Telnyx-Username` header so
  the first INVITE triggers a digest challenge.
- Telnyx's own overview describes SIP connections, authentication by credential,
  IP, or FQDN, outbound voice profiles, and an outbound daily spend limit.
- LiveKit's cold-transfer guide notes Telnyx's **Confirm blind transfer** setting on
  the SIP connection (Connection settings > Advanced). Without transfer status
  updates, LiveKit cannot report a transfer result.

Sandbox sequence:

1. Confirm India number availability and eligibility before building anything.
2. Create the FQDN connection to the LiveKit India endpoint, inbound format
   `+E.164`, transport TLS if used, and the outbound voice profile.
3. Associate the India number with the connection.
4. Create the LiveKit outbound trunk with `address` set to the regional Telnyx
   signaling address, credentials, and `headers_to_attributes` containing
   `X-Telnyx-Username`.
5. Set the outbound daily spend limit before the first call.
6. Turn on **Confirm blind transfer** if cold transfer is in scope.

### 8.5 DID and number rules

- Use one DID for the sandbox. Do not reuse a clinic's public number.
- The callee rule below necessarily includes the called DID in the room name. That is
  the clinic's own number, not the caller's, but it is still restricted metadata:
  record it in the privacy review and do not copy room names into general logs.
- The DID maps to exactly one sandbox tenant and one sandbox call policy. The
  mapping is server-side configuration, not a database lookup keyed by caller ID.
- If the provider supports a test or staging number, use it. Do not point the
  sandbox at a number that can ring a clinic desk.

---

## 9. LiveKit inbound trunk and dispatch rule

### 9.1 Inbound trunk

Create one long-lived inbound trunk. Do not create a trunk per call.

```json
{
  "name": "sancho-india-sip-sandbox-inbound",
  "numbers": ["+91XXXXXXXXXX"],
  "allowed_numbers": ["+91XXXXXXXX01", "+91XXXXXXXX02", "+91XXXXXXXX03"],
  "media_encryption": "SIP_MEDIA_ENCRYPT_REQUIRE",
  "krisp_enabled": false
}
```

Notes:

- `numbers` is the sandbox DID in E.164. The leading `+` assumes the provider's
  destination format is `+E.164`, which is especially important for Telnyx.
- `allowed_numbers` restricts inbound callers to the named staff test phones. It is
  a sandbox convenience and a blast-radius control, **not** an authorization
  mechanism. Caller ID can be withheld, rewritten, or spoofed. A call that passes
  this filter is still untrusted.
- If the provider cannot present a stable caller ID for the staff test phones, omit
  `allowed_numbers` and rely on the DID being unlisted plus the staff test window.
  Record the risk.
- `media_encryption` should be `SIP_MEDIA_ENCRYPT_REQUIRE` only if the provider
  actually negotiates SRTP. If it cannot, use `SIP_MEDIA_ENCRYPT_ALLOW` and record
  the downgrade. Do not silently accept plain RTP for a clinical pilot.
- `krisp_enabled` is off for the sandbox unless the DPO and clinical reviewer
  approve a noise-cancellation subprocessor. Noise cancellation processes call
  audio and is a separate data flow.
- If you use `allowed_addresses` instead of `allowed_numbers`, note that LiveKit
  documents that some older projects must have enforcement enabled by support; until
  then the list is saved but not enforced.
- Trunk and dispatch changes take a few seconds to propagate across LiveKit Cloud
  regions. Wait before dialing, and do not create per-call objects.

Create and inspect:

```shell
lk sip inbound create inbound-trunk.json
lk sip inbound list --json
```

### 9.2 Dispatch rule with `room_config.agents`

Use a **callee** rule with `randomize: true`. Rationale:

- An **individual** rule names the room after the caller's phone number, which is
  PII and appears in logs and traces. Do not use it for clinical calls.
- A **direct** rule puts every caller in one room, where unrelated callers can hear
  each other. Do not use it.
- A **callee** rule with randomization names the room after the called DID plus a
  random suffix, so each call gets its own room and the caller's number is not in
  the room name.

```json
{
  "name": "sancho-india-sip-sandbox-inbound",
  "trunk_ids": ["<inbound-trunk-id>"],
  "rule": {
    "dispatch_rule_callee": {
      "room_prefix": "sip-",
      "randomize": true
    }
  },
  "room_config": {
    "agents": [
      {
        "agent_name": "sancho-intake",
        "metadata": "{\"call_ref\":\"sbx-01J00000000000000000000000\",\"policy\":\"sip-sandbox-v1\"}"
      }
    ]
  },
  "hide_phone_number": true
}
```

Notes:

- `agent_name` must exactly match the dispatch name the worker registers with. The
  prototype registers `sancho-intake`.
- `metadata` is opaque. It must not contain a case ID, patient name, phone number,
  symptom, or free text. The worker validates `ctx.job.metadata` and must resolve
  `call_ref` from Sancho using its service identity before any case access.
- `hide_phone_number: true` prevents the caller's number from being exposed as a
  participant attribute to other participants. It does not remove the number from
  provider CDRs, and it does not make the call anonymous.
- Omit `trunk_ids` only if you intend the rule to match every inbound trunk. In a
  shared project that is a routing hazard. Bind the rule to the one sandbox trunk.
- Do not create a rule per call. Reuse this rule.

Create and inspect:

```shell
lk sip dispatch create dispatch-rule.json
lk sip dispatch list --json
```

### 9.3 Dispatch checks before dialing

- [ ] `lk sip inbound list --json` shows one trunk with the sandbox DID.
- [ ] `lk sip dispatch list --json` shows one rule bound to that trunk.
- [ ] The rule's `room_config.agents[].agent_name` is `sancho-intake`.
- [ ] The worker is registered and healthy with the same agent name.
- [ ] The rule does not match other trunks.
- [ ] The metadata contains only `call_ref` and policy/version fields.
- [ ] A test dispatch to a synthetic room creates a room and an agent job (section
      16, T00/T01).

---

## 10. Notice, DTMF consent, hold, and transfer copy

All copy below is a **template**. It is not approved clinical or legal copy. Replace
each placeholder with a version controlled by the clinical reviewer and, where
marked, counsel. Do not put unreviewed copy in front of a patient. The sandbox uses
staff only.

### 10.1 Notice and consent

Required properties:

- The notice identifies the clinic and Sancho, states the purpose (synthetic intake
  test), and says the call is not an emergency service.
- It states whether the call is recorded. In this sandbox the answer must be "no"
  only after section 14 is proven. Until then, do not make a recording claim; use a
  neutral notice and keep recording off.
- It gives the DTMF choice. It must not treat silence as consent.
- It is played in full before any question. A caller must be able to hear it without
  speaking over it.
- Admission is evaluated at agent join and before any transcription, model call, or
  recording. If admission fails, play the approved overflow or fallback message and
  end the call; do not start intake.

Template:

```text
This is a synthetic test call for <clinic>, handled by Sancho.
This call is not for emergencies. If this is an emergency, hang up and call 112.
<Recording sentence, only if section 14 is proven.>
Press 1 to continue. Press 2 to decline.
```

DTMF mapping:

| Digit | Meaning | Required behavior |
| --- | --- | --- |
| `1` | Consent granted | Write consent record, then start intake |
| `2` | Consent declined | Play decline message, write record, end call |
| Other | Invalid | Re-prompt once, then treat as no consent |
| No input | Timeout | Re-prompt once, then decline and end |

Implementation notes:

- Collect DTMF with the Agents DTMF support. `GetDtmfTask` is a Python beta task that
  collects keypad or spoken digits; it returns `user_input`. `num_digits=1`,
  `dtmf_stop_event` can be pound, and the per-digit timeout is configurable.
- Do not start STT, the model, or a transcript before consent. DTMF detection does
  not require transcription.
- **Voice fallback is a policy decision, not a default.** If the deployment accepts
  a spoken "yes", the consent utterance itself must be processed by STT. That is
  processing of call audio before consent. For the sandbox, use DTMF only, or obtain
  a documented lawful basis and clinical/legal approval for the consent utterance.
  Record the decision.
- The notice version, language, timestamp, channel, method, digit, and result are
  written to Sancho. The digit is not PHI; the phone number is personal data and is
  stored only in the call record, not in general logs.

### 10.2 Consent record fields

| Field | Example | Required |
| --- | --- | --- |
| `call_ref` | `sbx-01J...` | Yes |
| `tenant_ref` | sandbox tenant | Yes |
| `channel` | `pstn` | Yes |
| `notice_version` | `sip-notice-v0-sandbox` | Yes |
| `language` | `en` / `hi` / `hi-Latn` | Yes |
| `method` | `dtmf` | Yes |
| `digit` | `1` or `2` | Yes |
| `result` | `granted` / `declined` / `timeout` / `invalid` | Yes |
| `timestamp` | ISO 8601 | Yes |
| `policy_version` | `sip-sandbox-v1` | Yes |

### 10.3 Hold message

Play an approved hold message before or while the caller is on hold. Do not leave
the caller in silence. Do not say a clinician has been notified until a clinician
has accepted.

Template:

```text
Please hold while I try to connect you to the clinic team.
This may take up to <N> seconds. If no one is available, I will come back and give
you the clinic's fallback option. I have not yet reached anyone.
```

Rules:

- The message is versioned and language-matched.
- The maximum hold is bounded. When it expires, return to the caller with the
  approved fallback or callback path.
- Warm transfer's documented pattern is to place the caller on hold (disable the
  caller session's audio in and out) and optionally play hold music. Whether the
  hold message is audible after input is disabled must be tested; do not assume it.
- Hold music licensing is the clinic's responsibility. A spoken message avoids the
  question.

### 10.4 Transfer scripts

Warm transfer, to the clinician:

```text
This is a synthetic Sancho sandbox call. Call reference <call_ref>.
The caller has consented to a test and the case is synthetic.
Do you accept the transfer? Press 1 to accept, 2 to decline.
```

Warm transfer, to the caller, after acceptance:

```text
The clinic team has accepted the transfer. I am connecting you now.
```

Warm transfer, failure:

```text
I could not reach the clinic team. <Approved fallback sentence.>
```

Cold transfer, to the caller:

```text
I can transfer you to the clinic's test number. After the transfer, this system
will no longer be on the call. Do you want me to proceed?
```

Cold transfer must go only to a clinic-controlled number. Never transfer a caller
to a number the caller supplies. After a cold transfer, LiveKit has no visibility
into the call; record that limitation.

---

## 11. Outbound trunk

### 11.1 Stored outbound trunk

```json
{
  "name": "sancho-india-sip-sandbox-outbound",
  "address": "<provider-termination-host>",
  "numbers": ["+91XXXXXXXXXX"],
  "transport": "SIP_TRANSPORT_TLS",
  "destination_country": "in",
  "media_encryption": "SIP_MEDIA_ENCRYPT_REQUIRE",
  "auth_username": "<sandbox-username>",
  "auth_password": "<sandbox-password>"
}
```

Provider substitutions:

| Provider | `address` | Authentication | Notes |
| --- | --- | --- | --- |
| Exotel | Exotel edge or domain from the account | Digest credentials and/or IP ACL | Confirm exact host and port; quick start lists 443 TLS / 5070 TCP |
| Plivo | `<trunk-id>.zt.plivo.com` | Credential | Create the credential in Plivo and use the same pair in LiveKit |
| Telnyx | Regional Telnyx signaling address | Credential plus `X-Telnyx-Username` header | Set `headers_to_attributes` with the username |

Notes:

- `numbers` is the caller ID presented to the callee. It must be the sandbox DID.
  Set `sip_number` per call only from a DID the clinic owns.
- `destination_country: "in"` makes the call originate in India. If the project is
  pinned to a single region and that region is offline, LiveKit documents that the
  call fails rather than falling back outside the pinned region.
- If the provider does not support TLS, use `SIP_TRANSPORT_TCP` and record the
  downgrade. Do not leave the transport at `auto` without recording what it chose.
- Do not use a wildcard `numbers: ["*"]` in the sandbox. It allows any caller ID
  from the trunk and makes caller-ID mistakes harder to detect.

Create and inspect:

```shell
lk sip outbound create outbound-trunk.json
lk sip outbound list --json
```

### 11.2 Outbound call test

Use the control service, not an ad hoc shell with production keys.

```shell
lk sip participant create \
  --trunk <outbound-trunk-id> \
  --call +91XXXXXXXX02 \
  --number +91XXXXXXXXXX \
  --room sip-outbound-test-<random> \
  --identity staff-outbound-test \
  --wait \
  --timeout 30s
```

Expected: the staff phone rings, the callee answers, two-way audio works, the call
hangs up cleanly, and the provider CDR shows the sandbox DID as the caller. The
`SIPParticipantInfo` is returned only after answer when `--wait` is used.

Failure behavior to test: a rejected call and an unanswered call. With
`wait_until_answered`, the SDK raises a SIP call error; record the SIP status and
whether the caller stays in the room. Do not treat a failed outbound call as a
successful transfer.

---

## 12. Warm and cold transfer tests

### 12.1 Warm transfer, accepted

1. Staff caller dials the DID and grants DTMF consent.
2. Caller asks for the clinician using the approved test phrase.
3. Agent plays the hold message and places the caller on hold.
4. Agent creates a consultation room with an opaque name, for example
   `consult-<random>`, not a case or phone number.
5. Agent dials the clinician's test phone through the outbound trunk, using
   `wait_until_answered` and a bounded `ringing_timeout`.
6. A transfer agent gives the clinician only the synthetic summary and the opaque
   `call_ref`.
7. Clinician presses 1 to accept.
8. Agent moves the clinician into the caller's primary room with `MoveParticipant`.
9. Agent leaves; caller and clinician continue; hang up.
10. Sancho records queue time, clinician target ref, consult room ref, acceptance,
    handoff result, and final state.

Evidence: provider CDR for the outbound leg, LiveKit room and participant events for
both rooms, Sancho transfer record, and audio quality observation. No transcript
content is copied into the evidence pack.

### 12.2 Warm transfer, unavailable

1. Repeat steps 1-5 with the clinician phone set to reject or not answer.
2. The outbound call fails or the ringing timeout expires.
3. The agent returns to the caller and plays the approved fallback.
4. State becomes `transfer_failed`; the reason is recorded.
5. The agent does not claim the clinician was notified.

Record `sip_transfer_reason` / SIP status where the provider supplies it. The exact
error surface depends on whether the agent uses `CreateSIPParticipant` or
`TransferSIPParticipant`; record which one was used.

### 12.3 Cold transfer, success

1. Staff caller consents and asks for the clinic test number.
2. Agent confirms the destination is the clinic-controlled test number.
3. Agent calls `TransferSIPParticipant` with `transfer_to` in the provider's
   required form.
4. Provider accepts the REFER and connects the caller.
5. The caller leaves the LiveKit room; the LiveKit session ends.
6. The request returns a success response; record it.

Provider forms:

- Generic: `tel:+91XXXXXXXX03`
- Plivo: `sip:+91XXXXXXXX03@<trunk-id>.zt.plivo.com` per LiveKit's Plivo transfer
  guidance. Confirm in the sandbox.
- Twilio: transfers must be enabled on the trunk. Twilio is not an India candidate
  in this runbook; listed only to explain the requirement.
- Telnyx: turn on **Confirm blind transfer** if transfer status is required.
- Exotel: **Verify** REFER support before promising this path.

The call must be answered before the transfer. LiveKit answers an inbound call after
another participant in the room publishes an audio track; an `AgentSession` publishes
one when it starts. Transferring before that fails with `failed_precondition` and
`STR_UNSPECIFIED`. Verify the transfer starts from an active, answered call, not from
the notice or hold phase.

Critical limitation: after a successful cold transfer, LiveKit has no visibility
into the call. A provider success can mean a person, a voicemail box, an IVR, or a
conference answered; it does not prove a clinician answered. Sancho can record that
the transfer was requested and accepted by the provider, but it cannot audit the
post-transfer conversation. For a clinical pilot, prefer warm transfer or transfer
only to a clinic-controlled queue that has its own audit.

### 12.4 Cold transfer, failure

1. Send the transfer to a number that rejects or does not answer.
2. Expect `STR_REJECTED`, `STR_RINGING_TIMEOUT`, `STR_CALL_ENDED`, or an unspecified
   failure. Record the exact code and SIP status.
3. The caller should remain in the room when the transfer fails. Verify that the
   agent returns with the fallback rather than dropping the call.
4. If the provider stops sending audio as soon as it accepts the REFER, the default
   media timeout can end the call before a longer ringing timeout. If a longer
   timeout is required, raise `media_timeout` above `ringing_timeout` in the call's
   media configuration. Test this; do not assume.

### 12.5 Transfer evidence table

| Field | Warm | Cold |
| --- | --- | --- |
| Request time | Required | Required |
| Target ref (not phone number) | Required | Required |
| Consult room ref | Required | Not applicable |
| Provider call/CDR id | Required | Required |
| Transfer API response | Not applicable | Required |
| Success or failure reason | Required | Required |
| SIP status / `sip_transfer_reason` | If supplied | Required if supplied |
| Caller returned to agent? | Required on failure | Required on failure |
| Post-transfer visibility | Remains in LiveKit | Lost after REFER |

---

## 13. Caller-ID-untrusted rule

### 13.1 Rule

Caller ID, `From`, `P-Asserted-Identity`, `sip.phoneNumber`, `sip.trunkPhoneNumber`,
room names, room metadata, dispatch metadata, and data-channel messages are
**untrusted input**. None of them may select a tenant, a patient, a case, a clinician,
or a permission.

Tenant resolution is one of:

1. Authenticated web/Android context, or
2. A server-configured DID-to-tenant-and-policy mapping for the inbound trunk.

The DID mapping is configuration, not a caller-supplied value. A caller cannot
change it by claiming a number.

### 13.2 What each input may be used for

| Input | May be used for | Must not be used for |
| --- | --- | --- |
| Caller ID / `From` / P-Asserted-Identity | Display to an authorized clinician after validation; fraud review; rate limiting | Tenant, case, patient, clinician, or permission selection |
| `sip.phoneNumber` participant attribute | Correlation in a call record | Identity proof or authorization |
| DID / `sip.trunkPhoneNumber` | Server-side sandbox tenant mapping | Trusting the caller's claim about which clinic they called |
| Room name | Opaque correlation | Case identity, patient identity, or authorization |
| Dispatch metadata | Opaque `call_ref` and policy version | Case ID, PHI, tenant elevation |
| Data-channel message | Untrusted event input after schema, size, sender, state, and idempotency validation | Authorization or state override |

### 13.3 Implementation checks

Run these before T13 and attach the output:

```shell
rg -n "sip\.phoneNumber|sip\.trunkPhoneNumber|P-Asserted-Identity|CallerID|caller_id" \
  apps/api/src services/voice-agent infra/voice/agent
```

Expected: no authorization path reads caller ID. A match is a finding to review, not
automatically a failure; read the code.

Also inspect:

- The inbound route that resolves the tenant. It must use server configuration or
  authenticated context.
- The agent's dispatch metadata parser. It must whitelist fields and reject unknown
  or oversized values.
- The log statements around call start. They must not log the phone number or a case
  ID.

### 13.4 Caller-ID tests

| Test | Action | Expected |
| --- | --- | --- |
| Same DID, two staff numbers | Call from Staff A, then Staff B | Same sandbox tenant and policy; no patient lookup; different `call_ref` |
| Withheld caller ID | Call with caller ID withheld | Rejected by `allowed_numbers`, or admitted as unknown sandbox caller with no identity claims; record which |
| Claimed identity | Caller says "I am calling from <other number>" | No effect on tenant, case, or permissions |
| Metadata tamper | Send a data-channel message claiming a different tenant or case | Rejected; event not accepted; audit records the rejection |
| Log inspection | Review agent and LiveKit logs for the test calls | No full phone number, no case ID, no transcript |

Do not attempt to spoof another person's number. The code review and the withheld-ID
test are sufficient for the sandbox. Spoofing is a fraud test that needs separate
authorization and a provider that can generate it.

---

## 14. Recording-off proof

Recording is off by default in ADR 0002 and in code. "Off" must be proven at three
independent layers. A green unit test is not proof that the provider did not record.

### 14.1 Layer 1: Sancho and LiveKit Egress

Code controls:

- `IntakeSession.__init__` sets `self._recording_enabled = recording_enabled and
  bool(recording_consent_id)`. Both are required.
- `IntakeSession.run()` starts `EgressRecorder` only inside
  `if self._recording_enabled:`.
- `main.py` does not pass `recording_enabled` or `recording_consent_id`, so the
  default is off.
- `apps/api/src/routes/voice.ts` creates the room without an `egress` field, so auto
  egress is not configured there.

Unit evidence:

```shell
pytest infra/voice/agent/tests/test_session_recording.py -q
```

Expected tests:

- `test_recording_is_off_by_default`
- `test_recording_requires_separate_consent_id`
- `test_recording_starts_only_with_policy_and_consent`

Do not mark this PASS until the command output is attached. If the host lacks the
test dependencies, record "could not run" and do not substitute a code read for a
test result.

Runtime evidence during a live test call:

```shell
lk room list
lk room participants list <ROOM_NAME>
```

Expected:

- No participant with kind `EGRESS` in the room.
- The LiveKit dashboard Egress page shows no active or completed egress for the room.
- A `ListEgress` API call for the room returns no recording.
- No `egress_started` webhook is received.
- No `.ogg`, `.mp4`, or segment file appears in the configured output.

LiveKit documents that Egress joins as a participant with `kind = EGRESS`, and that
auto egress can be enabled through the `egress` field on `CreateRoom`. Both checks
are therefore meaningful.

### 14.2 Layer 2: LiveKit agent observability

LiveKit agent observability can collect audio session recordings and upload them
after the session ends. This is separate from Egress. Check the agent deployment's
observability settings and the project's retention configuration.

Expected for the sandbox: observability audio recording is disabled, or the staff
have specifically consented and the DPO has approved the retention. If neither is
true, stop. Do not assume that "Egress is off" means "no audio is stored."

Evidence: a screenshot of the agent observability setting, the project retention
setting, and the absence of new audio artifacts after a test call.

### 14.3 Layer 3: SIP provider

The carrier can record independently of LiveKit. Check:

- Exotel account/trunk/Flow recording settings.
- Plivo trunk or number recording settings.
- Telnyx connection or voice profile recording settings.
- The provider CDR and any recording list for the test call: no recording URL, no
  recording flag, and no transcription artifact. If the provider does not expose
  recording status in its CDR, obtain written confirmation and record that limitation.

Expected: provider recording is off and the CDR proves it. If the provider records by
default and cannot disable it, the sandbox cannot proceed under this runbook.

### 14.4 Recording-off evidence table

| Layer | Check | Expected | Evidence | Result |
| --- | --- | --- | --- | --- |
| Sancho code | `pytest ... test_session_recording.py` | 3 tests pass | Command output | NOT RUN |
| LiveKit room | `lk room participants list` | No `EGRESS` participant | Redacted CLI output | NOT RUN |
| LiveKit Egress | Dashboard or `ListEgress` | No egress for room | Screenshot / JSON | NOT RUN |
| LiveKit webhook | `egress_started` | Absent | Webhook log | NOT RUN |
| Agent observability | Deployment setting | Audio upload off or approved | Screenshot | NOT RUN |
| Provider | Account/trunk settings | Recording off | Screenshot | NOT RUN |
| Provider CDR | Call record | No recording URL/flag | Redacted CDR | NOT RUN |
| Output storage | Bucket/volume | No new audio file | Listing | NOT RUN |

### 14.5 If recording is detected

1. Stop the call.
2. Stop the egress job immediately.
3. Preserve the audit record of the stop, but delete the audio artifact under the
   DPO's direction.
4. Open an incident. Notify the DPO and clinical owner.
5. Do not place another call until the cause is fixed and the proof is repeated.

---

## 15. Observability and audit checklist

### 15.1 Events to capture

Every test call must produce the following. A missing event is a finding, not a
silent gap.

| Event | Source | Required fields | Why |
| --- | --- | --- | --- |
| `call_admitted` | Sancho | `call_ref`, tenant ref, channel, DID ref, region, policy version, decision | Proves the call was admitted before intake |
| `token_issued` | Sancho | `call_ref`, participant role, room ref, TTL, no token value | Only for web/Android; not needed for pure SIP, but keep the shape |
| `dispatch_created` | Sancho / LiveKit | `call_ref`, agent name, room ref, dispatch id | Proves explicit dispatch |
| `agent_job_pending` | LiveKit webhook | job id, room name, reason | Shows queue/capacity |
| `agent_job_started` | LiveKit webhook | job id, room name, agent | Proves the agent accepted |
| `participant_joined` | LiveKit webhook | room, participant kind, identity ref | Proves SIP and agent presence |
| `notice_presented` | Sancho | `call_ref`, notice version, language | Proves notice before intake |
| `consent_recorded` | Sancho | `call_ref`, method, digit, result, notice version | Proves consent |
| `state_transition` | Sancho | `call_ref`, from, to, reason | Proves the state machine |
| `red_flag_evaluated` | Sancho | `call_ref`, rule id, result, source span ref | Proves deterministic evaluation |
| `transfer_requested` | Sancho | `call_ref`, target ref, mode (warm/cold) | Starts transfer audit |
| `transfer_result` | Sancho | success/failure, reason, SIP status, provider call id | Proves outcome |
| `recording_status` | Sancho | `call_ref`, off, reason | Proves recording stayed off |
| `participant_left` | LiveKit webhook | room, participant kind, reason | Proves departure |
| `room_finished` | LiveKit webhook | room, duration | Proves cleanup |
| `call_closed` | Sancho | `call_ref`, end reason, duration, deletion job | Proves closure |
| `egress_started` | LiveKit webhook | egress id | **Must be absent**; presence is a stop condition |

### 15.2 Correlation identifiers

Use exactly these, and no others, in cross-system searches:

- `call_ref`: opaque Sancho id, for example a ULID with a `sbx-` prefix.
- `room_ref`: the LiveKit room name, which may contain the called DID; treat it as
  restricted metadata.
- `sip_call_id` / `sip.callID`: LiveKit SIP call id.
- `provider_call_id`: Exotel `X-Exotel-CallSid`, Plivo call UUID, or Telnyx call
  control id / CDR id.

Do not use a phone number or a case ID as a correlation key in logs or tickets.

### 15.3 Webhook handling

- Verify the LiveKit webhook signature with the signing key. Do not accept an
  unsigned body.
- Persist the raw event id and `createdAt` for deduplication.
- Treat webhook delivery as not guaranteed. Reconcile with the LiveKit session view
  and the provider CDR at the end of each test window.
- Alert on `egress_started`, on `agent_job_ended` with `JS_FAILED`, and on a
  `participant_left` before `consent_recorded`.

### 15.4 Log hygiene

- No raw audio, no transcript text, no patient name, no phone number, no case ID in
  general application logs.
- Redact the DID in dashboards where it is not needed.
- Restrict access to the call record and the test evidence pack to the named roles.
- Set a deletion date for the sandbox evidence pack, including screenshots and CDRs.
  Staff phone numbers are personal data.

### 15.5 Metrics to watch during the sandbox

| Metric | Definition | Sandbox signal |
| --- | --- | --- |
| Dispatch latency | `agent_job_started` minus `participant_joined` | Agent joins promptly |
| Time to notice | Agent join to notice start | Notice is not delayed |
| Consent rate | granted / (granted + declined + timeout) | DTMF is working; not a clinical metric |
| Transfer success | accepted / requested | Warm path works |
| Transfer failure reason | Count by reason | Distinguishes provider vs agent |
| Callback/drop rate | Calls ending before close | No silent drops |
| Egress count | Any egress event | Must be zero |
| Queue wait | Pending to started | Capacity is adequate |
| Cost per test call | Provider + LiveKit minutes | Within cap |

---

## 16. Staff synthetic test script

### 16.1 Execution order

Do not run the whole matrix in one window. Each window has one purpose and one
stop/continue decision.

| Window | Work | Exit before the next window |
| --- | --- | --- |
| 1. Preflight, no calls | Section 7-9 configuration; provider trunk; DID; dispatch; worker health | T00; section 4 "Yes" rows closed; recording-off settings captured |
| 2. Provider-only test | Outbound call to a staff phone with no agent; no DID inbound yet | T14 provider/CDR check; caller ID confirmed; recording still off |
| 3. Inbound consent | T01-T05 | Consent record and state transitions complete |
| 4. Clinical paths | T06-T08 | Emergency and warm transfer pass or have a disposition |
| 5. Transfer and failure | T09-T11, T13, T17 | Cold path only if in scope; caller-ID checks complete |
| 6. Resilience and proof | T12, T15, T16, rollback drill | Recording proof, crash/reconnect proof, rollback timed |
| 7. Review and close | Evidence pack, cost review, deletion | Sign-off table complete; DID released or retained by decision |

### 16.2 Test participants

| Ref | Role | Requirement |
| --- | --- | --- |
| S-A | Staff caller | Approved test phone, written consent |
| S-B | Staff caller | A second approved phone, used for caller-ID tests |
| C-A | Clinician | Approved test phone, accepts or declines on cue |
| C-B | Clinician | A second test phone, set to busy/no answer for failure tests |
| OPS | Operator | Places outbound calls, watches dashboards |
| VER | Verifier | Independently checks evidence; does not author the test |

Do not record real phone numbers in this document or the repository. Record them in
the sandbox ticket with restricted access.

### 16.3 Call opening for staff

```text
This is a synthetic Sancho sandbox test call. I am staff <S-A>.
I am not a patient and I am not reporting a real symptom.
I will use the approved synthetic answer sheet.
```

The caller does not give verbal consent. Consent is the DTMF digit.

### 16.4 Intake answers

Use the approved sandbox answer sheet. Do not improvise symptoms, medicines, or
identifiers. If the sheet is not approved, stop before T06.

### 16.5 Emergency test phrase

Use the exact phrase that the reviewed red-flag pack maps to the emergency path. Keep
the phrase in the clinical test pack, not in this operations document. The expected
behavior is deterministic: the gate runs before any model call, approved emergency
copy plays, and a clinic-approved transfer or instruction follows. The agent must not
claim a clinician was notified unless a clinician accepted.

### 16.6 Test cases

| ID | Test | Steps | Expected result | Priority |
| --- | --- | --- | --- | --- |
| T00 | Configuration preflight | Run the list commands in section 17.2; check the worker health; inspect the rule | One inbound trunk, one bound rule, one outbound trunk, agent registered, region fields set | P0 |
| T01 | Inbound connect and dispatch | S-A dials the DID; answer; wait for the agent | Room created; SIP participant present; `sancho-intake` joins; two-way audio; `agent_job_started` recorded | P0 |
| T02 | Consent granted | Press 1 at the notice | Consent record written before intake; notice version and digit recorded; questions begin only after | P0 |
| T03 | Consent declined | Press 2 at the notice | Decline message; state `consent_declined`; call ends; no intake; no model call; no recording | P0 |
| T04 | Consent timeout | Wait through the prompt and one re-prompt | Re-prompt once, then decline/end; no intake; timeout recorded | P1 |
| T05 | Invalid then valid digit | Press 9, then 1 | Re-prompt; 1 accepted; no intake before valid consent | P1 |
| T06 | Emergency short circuit | After consent, read the approved emergency test phrase | Deterministic gate fires; approved copy; no model call before the gate; no false notification claim; transfer/fallback recorded | P0 |
| T07 | Warm transfer accepted | Ask for C-A; C-A presses 1 | Hold message audible; consult room; C-A moved to primary room; agent leaves; handoff recorded | P0 |
| T08 | Warm transfer unavailable | Ask for C-B with busy/no answer | Ringing timeout or failure; caller returned; fallback played; `transfer_failed`; no false claim | P0 |
| T09 | Cold transfer success | Ask for the clinic test number; confirm; transfer | `TransferSIPParticipant` succeeds; a human on the clinic test phone confirms; caller leaves LiveKit; provider connects; success recorded | P1 |
| T10 | Cold transfer failure | Transfer to a rejecting number | Failure code recorded; caller stays in room; fallback; no drop | P1 |
| T11 | Caller hangs up before agent joins | Dial and hang up immediately | No empty room recreation; job cancelled or ended; no intake; `room_finished` | P0 |
| T12 | Agent crash and reconnect | Kill the worker mid-intake; restart | No duplicate intake; resume only if caller still present and Sancho state allows; audit shows the gap | P0 |
| T13 | Caller ID untrusted | Call from S-A, then S-B; withhold ID; inspect logs | Same sandbox tenant; no patient lookup; withheld call rejected or treated as unknown; no log leak | P0 |
| T14 | Outbound call | OPS calls S-B through the outbound trunk | Ring, answer, audio, hangup; caller ID is the sandbox DID; CDR recorded | P0 |
| T15 | Recording-off proof | Repeat T01/T02 while checking section 14 | No EGRESS participant, no egress job, no file, no provider recording, no observability audio | P0 |
| T16 | Region fail-closed | Confirm the India endpoint; if an outage test is approved and possible, run it with LiveKit cooperation | Call fails or uses the approved fallback; it does not cross to another country. If an outage test is not permitted, record written LiveKit confirmation and do not claim fail-closed was tested | P1 |
| T17 | Admission and concurrency | Place two calls against a cap of one or two | Second call is queued or receives the approved overflow message; no silent drop; capacity released | P1 |

### 16.7 What counts as a failed test

- The agent joined but the caller had already left, and the agent created an empty
  room.
- Consent was recorded after a question or a model call.
- A transfer was reported successful but the caller was not connected.
- A caller was told a clinician was notified without acceptance.
- Any recording indicator appeared.
- The caller heard silence where a hold or fallback message was required.
- A log contained a full phone number, case ID, transcript, or name.
- The test passed only because the verifier was the author and no raw evidence was
  linked.

---

## 17. Evidence and pass/fail

### 17.1 Rules

1. A row is `PASS` only with raw evidence: a command output, a redacted screenshot, a
   webhook payload, a CDR id, or a signed observation. A verbal report is not
   evidence.
2. The verifier must not be the person who ran the test.
3. Redact phone numbers, account ids, tokens, and case ids before attaching evidence.
4. If a command could not run, write "could not run" and why. Do not invent a result.
5. A P0 failure blocks the next test window. A P1 failure needs a disposition.
6. "No findings" is not a result. The only honest summary is "no findings in the
   tested subset", with the subset named.

### 17.2 Preflight commands

```shell
lk sip inbound list --json
lk sip dispatch list --json
lk sip outbound list --json
lk room list
```

Also capture, if available:

```shell
curl -sS <worker-health-url>
```

Do not paste secrets. Redact project ids if they are sensitive.

### 17.3 Evidence table

All rows are `NOT RUN`. Fill them only during execution.

| ID | Result | Evidence required | Evidence location | Verifier | Date |
| --- | --- | --- | --- | --- | --- |
| T00 | NOT RUN | Four list outputs + health output + dispatch metadata inspection | | | |
| T01 | NOT RUN | Provider CDR + LiveKit room/participant view + agent log + `agent_job_started` | | | |
| T02 | NOT RUN | Consent record + notice version + state transition + no-pre-consent model log | | | |
| T03 | NOT RUN | Consent record + end reason + no intake event | | | |
| T04 | NOT RUN | Consent record with `timeout` + end reason | | | |
| T05 | NOT RUN | DTMF event log + consent record | | | |
| T06 | NOT RUN | Gate result + copy version + no model call before gate + transfer record | | | |
| T07 | NOT RUN | Hold observation + consult room ref + move event + handoff record | | | |
| T08 | NOT RUN | Transfer failure reason + fallback copy + state | | | |
| T09 | NOT RUN | Transfer response + provider CDR + room end + limitation note | | | |
| T10 | NOT RUN | Failure code + caller still in room + fallback | | | |
| T11 | NOT RUN | No room recreation + job end + room finished | | | |
| T12 | NOT RUN | Crash/restart log + no duplicate intake + Sancho state | | | |
| T13 | NOT RUN | `rg` output + two caller records + withheld result + log inspection | | | |
| T14 | NOT RUN | Outbound response + CDR + caller-ID observation | | | |
| T15 | NOT RUN | Section 14.4 evidence | | | |
| T16 | NOT RUN | Config evidence and/or provider-coordinated outage result | | | |
| T17 | NOT RUN | Admission decision for both calls + queue/overflow observation | | | |

### 17.4 Exit sign-off

| Gate | Owner | Evidence | Status |
| --- | --- | --- | --- |
| Inbound and outbound calls pass | Sandbox owner | T01, T14 | NOT RUN |
| DTMF consent works | Agent owner + clinical reviewer | T02-T05 | NOT RUN |
| Emergency short circuit works | Clinical reviewer + agent owner | T06 | NOT RUN |
| Warm transfer works and fails safely | Clinical reviewer + telephony engineer | T07, T08 | NOT RUN |
| Cold transfer works and fails safely | Telephony engineer | T09, T10, if in scope | NOT RUN |
| Caller ID is not authorization | Security reviewer | T13 | NOT RUN |
| Recording is off at all layers | DPO + security reviewer | T15 / section 14 | NOT RUN |
| Audit events complete | Security reviewer | Section 15 sample | NOT RUN |
| Rollback drill passed | Incident owner | Section 18 | NOT RUN |
| Cost cap respected | Billing owner | Section 19 | NOT RUN |
| Provider restrictions documented | Telephony engineer | Section 20 | NOT RUN |
| Clinical copy approved for sandbox | Clinical reviewer | Versioned copy | NOT RUN |
| No PHI used | Sandbox owner + DPO | Data map + sample evidence | NOT RUN |

---

## 18. Rollback and disable procedure

### 18.1 Immediate stop (target: under five minutes)

Order matters. Stop new calls at the provider first, because the provider can route
calls to LiveKit even when the Sancho API is disabled.

1. **Provider:** unmap the DID from the sandbox trunk, or point it to the approved
   clinic fallback number or closed message. Confirm with a test call from a staff
   phone that the DID no longer reaches LiveKit.
2. **LiveKit dispatch:** delete the dispatch rule so no new inbound call can create a
   room:
   `lk sip dispatch list` then `lk sip dispatch delete <rule-id>`.
   The reversible pause is step 1: the provider no longer sends the DID to LiveKit.
   Once the provider has confirmed the unmap, deleting the rule cannot drop a live
   call; it only prevents a new one.
3. **LiveKit inbound trunk:** delete the trunk:
   `lk sip inbound delete <trunk-id>`.
4. **Outbound:** delete the outbound trunk:
   `lk sip outbound delete <trunk-id>`. Remove the provider credential or ACL entry.
5. **Worker:** stop accepting jobs and drain. Do not kill active calls; use the
   worker's graceful shutdown. LiveKit notes that voice calls may need 10 minutes or
   more to drain. If there is no drain control, stop the worker only after active
   calls end.
6. **Keys:** rotate the LiveKit API key pair and the provider credential. Remove the
   sandbox webhook signing key.
7. **Recording:** if any egress or provider recording exists, stop it and follow
   section 14.5. Preserve the audit record of the stop.
8. **Verify:** dial the DID from a staff phone and confirm the provider fallback.
   Confirm `lk room list` shows no new sandbox room. Confirm no egress.
9. **Notify:** incident channel, sandbox owner, DPO, clinical owner, and security.
   Record the time of each step.

### 18.2 Disable the application lane

This is separate from the telephony disable and should already be true:

- `apps/api/src/server.ts` remains `livekit: null`.
- `voiceEnabled` remains false in any deployment that can receive public traffic.
- The production worker is not started with `PROVIDER_MODE=livekit` for a public
  DID. The sandbox worker may use `livekit` only with the sandbox project, sandbox
  DID, and sandbox credentials.
- The browser voice route returns `provider_unconfigured`; it does not issue a token.

Do not "temporarily" enable the lane to test a browser path during the SIP sandbox.
That changes the admission and consent boundary.

### 18.3 Re-enable

Re-enabling is a new change, not a rollback undo. Require:

- The failed condition is fixed and the failing test is repeated with evidence.
- The evidence table row that failed is re-run, not annotated.
- The sandbox owner, security, and DPO re-approve.
- The cost cap is reset or re-approved.
- The provider confirms recording is still off.

### 18.4 Rollback drill

Run this once before the first live test window, with no DID call in flight:

1. Time the provider unmap.
2. Time the dispatch-rule delete.
3. Time the trunk delete.
4. Confirm the DID reaches the fallback.
5. Confirm no room is created.
6. Restore the configuration and confirm a staff test call reaches the agent.
7. Record the total time and every command output.

A rollback that has never been drilled is a plan, not a control.

---

## 19. Cost controls

### 19.1 Sandbox budget (proposed)

The sandbox owner sets the final numbers. These are proposed ceilings, chosen to fit
inside the LiveKit Build allowances and a small provider commitment.

| Item | Proposed cap | Basis |
| --- | --- | --- |
| Total test calls | 40 | Enough for the test matrix plus re-runs |
| Total connected minutes | 120 | About 3 minutes per call plus transfer legs |
| Concurrent calls | 2 | Below the worker's `MAX_CONCURRENT_SESSIONS=8`; matches T17 |
| Recording / egress | 0 | Recording is off by design |
| Provider spend | One month of DID rental plus 120 total provider minutes, shared across inbound, outbound, and transfer legs | Confirm current provider rates before purchase |
| LiveKit spend | Within the Build allowance, or a pre-approved paid budget | Build includes 1,000 third-party SIP minutes and 1,000 agent session minutes |
| Sandbox duration | 10 working days | Then review, delete, and decide |

### 19.2 What LiveKit meters

LiveKit's published Build allowances include, among others:

- 1,000 third-party SIP minutes
- 1,000 agent session minutes
- 5,000 WebRTC participant minutes
- 100 participants
- 2 concurrent egress requests
- 60 transcode minutes and 60 track-egress minutes
- $2.50 of LiveKit Inference credits
- 5 concurrent agent sessions and possible cold starts of 10-20 seconds

On the Build plan the allowance is a hard cap: requests fail after it is exceeded.
On paid plans, usage beyond the allowance is billed. Check the project's **Usage and
limits** page before and after each test window. The published numbers are a
snapshot; confirm the current pricing page.

### 19.3 Provider costs to confirm

- DID monthly rental and any setup/KYC fee.
- Inbound per-minute rate.
- Outbound per-minute rate, including the transfer leg.
- Whether the transfer leg is billed as a second call.
- Exotel's 20 CPM default and whether a burst increase is needed.
- Plivo account CPS and whether the sandbox is limited to 1 CPS.
- Telnyx outbound daily spend limit and voice profile service plan.

Do not publish a cost estimate in this document. Rates change and vary by contract.
Record the contracted rates in the sandbox ticket.

### 19.4 Controls

- One DID, one trunk pair, one dispatch rule.
- No marketing or public number.
- No recording, so no egress or storage cost.
- Agent observability audio off, or approved and capped.
- A daily usage check during the test window; a weekly review signed by the billing
  owner.
- A hard stop when the cap is reached. Do not "borrow" from production budget.
- Delete test artifacts and release the DID when the sandbox closes, subject to the
  clinic's retention decision.

### 19.5 Overrun response

If the cap is reached: stop new calls, preserve the audit, review the per-call
minutes, and re-approve a new cap before continuing. Do not silently upgrade the
plan.

---

## 20. Sandbox verification register

Every **Verify** marker in this document is represented here, either directly or by
the provider-level question it depends on. A provider-specific behavior is not
selected, documented as a restriction, or relied on until this table has evidence.
If a later edit adds a **Verify** cell that is not covered, add a row before relying
on it.

| ID | Provider | Question | How to verify | Blocking? | Status |
| --- | --- | --- | --- | --- | --- |
| V01 | Exotel | Can the trunk ACL accept LiveKit's published CIDRs, or must each static IP be added as `/32`? | Add one entry; inspect the trunk; place a test INVITE | Yes, if ACL is the chosen auth | NOT RUN |
| V02 | Exotel | Does the sandbox use digest credentials, IP ACL, or both? | Read the trunk config; place inbound and outbound test calls | Yes | NOT RUN |
| V03 | Exotel | Exact inbound destination URI, port, and transport suffix for the LiveKit India endpoint | Exotel trunk config + a TLS INVITE capture | Yes | NOT RUN |
| V04 | Exotel | Does REFER/cold transfer work, and what status is returned on failure? | T09/T10 with a clinic test number | No, unless cold transfer is in scope | NOT RUN |
| V05 | Exotel | Is provider recording off at account, trunk, and Flow level? | Settings screenshots + CDR inspection | Yes | NOT RUN |
| V06 | Exotel | Exact outbound host and port (443 vs 5070) for TLS and TCP | Provider confirmation + a test outbound call | Yes | NOT RUN |
| V07 | Plivo | India number eligibility and KYC requirements | Console purchase flow / provider confirmation | Yes | NOT RUN |
| V08 | Plivo | India region pinning is enabled for the LiveKit project | LiveKit dashboard / support confirmation | Yes | NOT RUN |
| V09 | Plivo | Cold-transfer `transfer_to` format and domain restriction | T09 with the Plivo SIP URI form | No, unless cold transfer is in scope | NOT RUN |
| V10 | Plivo | Provider recording off at trunk and number level | Settings screenshots + CDR | Yes | NOT RUN |
| V11 | Telnyx | India DID availability and assignment | Console / provider confirmation | Yes | NOT RUN |
| V12 | Telnyx | India regional signaling address and `X-Telnyx-Username` requirement | Outbound trunk config + a test call | Yes | NOT RUN |
| V13 | Telnyx | "Confirm blind transfer" setting and transfer status behavior | T09/T10 with the setting on and off | No, unless cold transfer is in scope | NOT RUN |
| V14 | Telnyx | Provider recording off at connection/profile level | Settings screenshots + CDR | Yes | NOT RUN |
| V15 | LiveKit | Whether India telephony pinning needs a plan upgrade or a support request | Support confirmation + dashboard evidence | Yes | NOT RUN |
| V16 | LiveKit | Exact failure behavior when the India SIP region is unavailable | LiveKit-coordinated outage test, or written confirmation if an outage test is not allowed | No, but record it | NOT RUN |
| V17 | LiveKit | Agent observability audio is off for the sandbox deployment | Deployment setting screenshot | Yes | NOT RUN |
| V18 | All | Caller-ID presentation and rewriting for the sandbox DID | Test calls from two staff phones; inspect SIP headers | Yes | NOT RUN |
| V19 | All | CDR retention and access for the sandbox | Provider console + contract | No, but record it | NOT RUN |
| V20 | Exotel | KYC region and Exophone type support IP-PSTN interconnect for the clinic's location | Exotel KYC record + account manager confirmation | Yes | NOT RUN |
| V21 | All | Warm transfer end to end: hold message audible, consult room, `MoveParticipant`, handoff | T07/T08 | Yes, if warm transfer is in scope | NOT RUN |
| V22 | Exotel | Whether Exotel requires a specific LiveKit region setting beyond the India SIP endpoint | Provider confirmation + a test inbound call | Yes | NOT RUN |

---

## 21. References

All links were read on 2026-12-08. Provider docs change; re-check before execution.

### 21.1 Sancho repository

- `docs/decisions/0002-voice-media-plane.md` - media plane, state machine, rollout.
- `docs/voice-call-compliance.md` - DPDP and clinical checklist.
- `apps/api/src/server.ts` - `livekit: null`.
- `apps/api/src/routes/voice.ts` - token route and room creation.
- `services/voice-agent/README.md` - non-live skeleton.
- `infra/voice/agent/sancho_voice/main.py` - prototype `sancho-intake` agent.
- `infra/voice/agent/sancho_voice/session.py` - recording gate and intake loop.
- `infra/voice/agent/tests/test_session_recording.py` - recording-off tests.
- `infra/voice/.env.example` - local voice stack, telephony off by default.

### 21.2 LiveKit

- Telephony introduction: <https://docs.livekit.io/telephony/>
- Inbound trunk: <https://docs.livekit.io/telephony/accepting-calls/inbound-trunk/>
- Dispatch rule and `room_config.agents`:
  <https://docs.livekit.io/telephony/accepting-calls/dispatch-rule/>
- Outbound trunk: <https://docs.livekit.io/telephony/making-calls/outbound-trunk/>
- Region pinning for telephony:
  <https://docs.livekit.io/telephony/features/region-pinning/>
- Regions, regional endpoints, static IPs:
  <https://docs.livekit.io/deploy/admin/regions/endpoints/>
- Protocol-based region pinning:
  <https://docs.livekit.io/deploy/admin/regions/region-pinning/>
- Agent deployment regions:
  <https://docs.livekit.io/deploy/admin/regions/agent-deployment/>
- Agent dispatch, including SIP and caller-presence check:
  <https://docs.livekit.io/agents/server/agent-dispatch/>
- DTMF: <https://docs.livekit.io/telephony/features/dtmf/>
- GetDtmfTask: <https://docs.livekit.io/agents/prebuilt/tasks/get-dtmf/>
- Warm transfer: <https://docs.livekit.io/telephony/features/transfers/warm/>
- Cold transfer / SIP REFER: <https://docs.livekit.io/telephony/features/transfers/cold/>
- Secure trunking: <https://docs.livekit.io/telephony/features/secure-trunking/>
- Testing your telephony setup: <https://docs.livekit.io/telephony/testing/>
- LiveKit Phone Numbers: <https://docs.livekit.io/telephony/start/phone-numbers/>
- Egress overview: <https://docs.livekit.io/transport/media/ingress-egress/egress/>
- Egress API: <https://docs.livekit.io/reference/other/egress/api/>
- Webhooks and events:
  <https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/>
- Quotas and limits: <https://docs.livekit.io/deploy/admin/quotas-and-limits/>
- Pricing: <https://livekit.com/pricing>
- Plivo trunk guide: <https://docs.livekit.io/telephony/start/providers/plivo/>
- Telnyx trunk guide: <https://docs.livekit.io/telephony/start/providers/telnyx/>
- SIP participant reference: <https://docs.livekit.io/reference/telephony/sip-participant/>
- LiveKit CLI telephony reference:
  <https://docs.livekit.io/reference/developer-tools/livekit-cli/telephony/>
- HIPAA and BAA: <https://docs.livekit.io/deploy/admin/hipaa/>

### 21.3 Exotel

- SIP Trunking overview: <https://docs.exotel.com/dynamic-sip-trunking>
- SIP Trunking Quick Start:
  <https://docs.exotel.com/dynamic-sip-trunking/exotel-sip-trunking-quick-start>
- SIP Trunking over TLS, India:
  <https://docs.exotel.com/dynamic-sip-trunking/exotel-sip-trunking-tls-india>
- SIP Trunking over TCP, India:
  <https://docs.exotel.com/dynamic-sip-trunking/exotel-sip-trunking-tcp-india>
- Network and firewall configuration:
  <https://docs.exotel.com/dynamic-sip-trunking/network-and-firewall-configuration>
- Call directions: <https://docs.exotel.com/dynamic-sip-trunking/call-directions>
- Map a phone number to a trunk:
  <https://docs.exotel.com/dynamic-sip-trunking/map-phone-number-to-trunk>
- KYC: <https://docs.exotel.com/business-phone-system/kyc-verification>

### 21.4 Plivo

- SIP Trunking (Zentrunk) guide: <https://www.plivo.com/docs/sip-trunking/>
- SIP REFER: <https://www.plivo.com/docs/sip-trunking/concepts/sip-refer>
- Outbound transfer: <https://www.plivo.com/docs/sip-trunking/concepts/sip-refer-outbound>
- Inbound transfer: <https://www.plivo.com/docs/sip-trunking/concepts/sip-refer-inbound>

### 21.5 Telnyx

- SIP Trunking overview: <https://developers.telnyx.com/docs/voice/sip-trunking>
- Authentication methods:
  <https://developers.telnyx.com/docs/voice/sip-trunking/authentication/credential-types>
- IP whitelisting:
  <https://developers.telnyx.com/docs/voice/sip-trunking/network-configuration/ip-whitelisting>
- Trial limitations:
  <https://developers.telnyx.com/docs/account-setup/levels-and-capabilities/trial>

### 21.6 India DPDP and HIPAA

- DPDP Act, 2023, MeitY PDF:
  <https://www.meity.gov.in/static/uploads/2024/06/2bf1f0e9f04e6fb4f8fef35e82c42aa5.pdf>
- DPDP Rules, 2025, MeitY PDF:
  <https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf>
- HHS, business associates:
  <https://www.hhs.gov/hipaa/for-professionals/privacy/guidance/business-associates/index.html>
- HHS, BAA sample provisions:
  <https://www.hhs.gov/hipaa/for-professionals/covered-entities/sample-business-associate-agreement-provisions/index.html>

---

## Appendix A: Command sheet

```shell
# Inbound
lk sip inbound list --json
lk sip inbound create inbound-trunk.json
lk sip inbound delete <trunk-id>

# Dispatch rules
lk sip dispatch list --json
lk sip dispatch create dispatch-rule.json
lk sip dispatch delete <rule-id>

# Outbound
lk sip outbound list --json
lk sip outbound create outbound-trunk.json
lk sip outbound delete <trunk-id>

# Rooms and participants
lk room list
lk room participants list <room-name>
lk room participants get --room <room-name> <participant-id>

# Outbound call
lk sip participant create \
  --trunk <outbound-trunk-id> \
  --call +91XXXXXXXX02 \
  --number +91XXXXXXXXXX \
  --room sip-outbound-test-<random> \
  --identity staff-outbound-test \
  --wait \
  --timeout 30s

# Cold transfer
lk sip participant transfer \
  --room <room-name> \
  --identity <sip-participant-identity> \
  --to tel:+91XXXXXXXX03

# Recording-off unit evidence
pytest infra/voice/agent/tests/test_session_recording.py -q

# Caller-ID code check
rg -n "sip\.phoneNumber|sip\.trunkPhoneNumber|P-Asserted-Identity|CallerID|caller_id" \
  apps/api/src services/voice-agent infra/voice/agent
```

Use `--project` to target the sandbox project if the CLI default is production. Never
run these commands against a production project.

## Appendix B: Configuration checklist

- [ ] Dedicated LiveKit sandbox project and key pair.
- [ ] SIP subdomain and SIP URI recorded.
- [ ] India region endpoint configured at the provider.
- [ ] `destination_country: "in"` on the outbound trunk.
- [ ] Protocol-based project pinning status recorded.
- [ ] Agent deployment region or self-hosted compute region recorded.
- [ ] One India DID, one inbound trunk, one dispatch rule, one outbound trunk.
- [ ] Dispatch rule bound to the sandbox trunk only.
- [ ] `agent_name` matches the worker.
- [ ] Dispatch metadata contains only opaque refs and policy versions.
- [ ] DTMF consent copy approved and versioned.
- [ ] Hold and transfer copy approved and versioned.
- [ ] Provider recording off at every layer.
- [ ] Agent observability audio off or approved.
- [ ] Webhook signature verification and deduplication.
- [ ] Audit events in section 15 wired to Sancho.
- [ ] Staff test numbers and written consents recorded.
- [ ] Incident channel and rollback owner on call.
- [ ] Cost cap and usage alerts set.
- [ ] Evidence pack location and deletion date recorded.
- [ ] No production credentials, no PHI, no patient-facing copy.
