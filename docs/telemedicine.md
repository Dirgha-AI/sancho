# Telemedicine calls — ports first, consent before media

Sancho-M4 puts the clinic call behind ports the way voice intake was put
behind provider ports: the deterministic layer decides, a maintained
open-source transport (LiveKit) carries media, and nothing in this
milestone talks to a live SFU. There is no LiveKit Cloud account, no
spend, no external call, and no recording of any real person.

## Integrate first (POLICY.md)

| Component | Decision | Why |
|---|---|---|
| SFU transport | **Integrate** `livekit-server-sdk` 2.20.1 (Apache-2.0), already pinned in `docs/licences.md` | Maintained upstream, fits the room/token shape directly, integration is an adapter module. Building an SFU would be rebuilding a commodity. |
| Telephony lane | **Integrate** existing Pipecat scaffolding in `infra/voice/pipecat` (BSD-2-Clause) | Already present; still needs a SIP trunk before it can run (Salik blocker below). |
| Call lifecycle, consent gate, hash chain, receipt binding | **Build** | This is the differentiator: consent-before-recording enforced in code, role rules, and a receipt that binds consent by id + digest. Ships in `packages/core`. |

No new dependency was added in M4. `apps/api/src/providers/call.ts` is the
only telemedicine module that imports LiveKit types.

## Architecture

```mermaid
flowchart LR
  subgraph core["packages/core — deterministic, no I/O"]
    SESS["CallSession<br/>lifecycle · consent gate · hash chain"]
    SCR["Red-flag screen<br/>evaluateRedFlags + routeRedFlags"]
    PIPE["ScriptedVoiceAgentPipeline<br/>STT port → screen → TTS port"]
    SESS --> SCR
    PIPE --> SCR
  end
  subgraph api["apps/api — adapters"]
    FAKE["FakeCallProvider<br/>contract tests / demo"]
    LK["LiveKitCallProvider<br/>constructed only with full env config"]
  end
  SESS -. "startCallWithProvider orchestrates" .-> FAKE
  SESS -. "startCallWithProvider orchestrates" .-> LK
  PIPE -. "segments" .-> SESS
  LK -. "rooms / tokens / egress" .-> SFU[("LiveKit SFU<br/>not contacted in M4")]
```

## Port contracts

`CallProvider` (`packages/core/src/telemedicine/provider.ts`):

- `createRoom({sessionId, caseId})` → room id
- `issueJoinToken({sessionId, participantId, role})` → token + expiry.
  The LiveKit adapter grants publish rights to patient/clinician and
  withholds them from observers, matching the session-layer role rules.
- `startRecording({sessionId, consentArtefactId, consentArtefactDigest})`
  → recording id. Called only after the session layer entered the
  `recording` state. The LiveKit adapter currently refuses this by name
  (`RecordingEgressNotConfiguredError`) because the egress output
  destination is an open Salik decision; the fallback below then applies.
- `endSession({sessionId})`

`LiveKitCallProvider` is constructed only when `LIVEKIT_URL`,
`LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` are all present (see
`.env.example`). No variables → no provider. A partial set fails closed
with a `CallProviderConfigError` naming the missing variables, never
their values. Selection happens in one place:
`createCallProviderFromEnv` in `apps/api/src/providers/call.ts`.

`VoiceAgentPipeline` (Pipecat-style, behind ports): STT port → tagged
segment → same deterministic screen as intake → scripted prompt through
the TTS port. Spoken prompts must come from the caller-supplied template
allow-list (pack script templates). A template id outside the list, or
template text matching advice patterns (diagnosis, prescription, dose
amounts), is refused before anything is spoken. There is no free-form
model speech path.

## Session lifecycle and consent

`create → join (patient / clinician / observer) → start → end`, with
participant events appended to a SHA-256 hash-chained record. Every
transcript segment carries source tags: ASR provider and model, language
pack id + review state, speaker role, and timestamps. Segments run
through the same `evaluateRedFlags` + `routeRedFlags` screen as intake
voice, so a call transcript escalates exactly like intake.

Consent behaviour (chosen, implemented in the deterministic layer, not
the provider): a call session cannot enter the `recording` state until a
consent artefact reference — artefact id + digest, captured via the
existing tap/voice consent flow — is bound by the joined patient
participant. Without one, a recording request is refused into the
visible `not_recorded` state and the session still runs unrecorded.
Binding is once-only. The clinician receipt binding
(`CallReceiptBinding`) carries the artefact by id + digest only; it
never re-signs or wraps the artefact (see `docs/ABDM-CORRECTION.md`).
Only a joined clinician participant of an ended session can produce the
binding: an observer gets `observer_cannot_sign`, any other non-clinician
gets `only_clinician_can_sign`.

## Low-bandwidth fallback

When the call provider is absent or fails, `startCallWithProvider`
degrades the session to the existing tap/voice intake path under the
named state `call_unavailable: <reason>` instead of an error wall.
Segments may still be appended in the fallback state and are screened as
usual.

## Salik blockers (explicit, nothing here is decided by code)

1. **SFU hosting choice:** LiveKit Cloud vs self-hosted (digest-pinned
   server image, TURN for restrictive clinic networks). Until chosen,
   no live config is set and the adapter is never exercised live.
2. **Recording-consent legal review under DPDP:** wording, retention,
   and egress destination (local filepath vs object storage) for call
   recordings. The adapter refuses recording until the egress output is
   configured; consent templates need counsel review like other clinical
   strings.
3. **Bandwidth assumptions:** clinic broadband vs 4G. The fallback state
   covers provider failure, but audio-only laddering, TURN sizing, and
   egress bandwidth need a measured pilot before any go-live claim.
4. **SIP trunk for the Pipecat telephony lane:** provider account and a
   provisioned number (existing scaffolding in `infra/voice`).
