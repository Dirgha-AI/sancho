# sancho-voice-agent

Production-shaped, **non-live** worker skeleton for the Sancho enterprise voice
lane. It establishes configuration, call-state, and policy boundaries without
opening a microphone, joining a LiveKit room, calling a model, or sending a
network request.

## What exists

- `VoiceAgentConfig` loads and validates the worker environment. Media is
  disabled by default, Sancho service authentication is mandatory, LiveKit
  credentials are required only when `PROVIDER_MODE=livekit`, and secret values
  are redacted from `repr(config)`.
- `CallStateMachine` is a pure state machine. It stores only a fixed state and
  accepts only fixed event codes; it has no transcript, patient identifier,
  audio, or free-text payload field.
- `VoiceAgentWorker` coordinates governed side effects through injected
  `transport`, `gateway`, and `policy_gate` callables. The default policy gate
  denies every action. Illegal transitions and gate failures cause no external
  call.
- `start_livekit()` is a reserved async entrypoint. Its `AgentSession` import is
  local to that method, and it fails clearly when the optional dependency is
  absent. It currently refuses to start an audio pipeline even when LiveKit is
  installed.

The state vocabulary is the requested fallback set:
`initiated`, `notice_pending`, `consent_pending`, `intake`,
`emergency_escalation`, `clinician_transfer`, `brief_ready`,
`approval_pending`, `closed`, and `failed`.
`docs/decisions/0002-voice-media-plane.md` was not present when this skeleton was
written. If that decision lands with different states or transitions, reconcile
this machine and its tests before enabling the lane.

## What does not exist yet

- No LiveKit job registration, room dispatch, `AgentSession`, audio ingress, or
  audio egress.
- No speech-to-text, text-to-speech, VAD, turn detection, streaming, interruption,
  or barge-in behavior.
- No Pipecat pipeline or Pipecat dependency.
- No clinical reasoning, red-flag evaluation, brief generation, FHIR export, or
  clinician approval implementation in this service. Those remain governed by
  the existing API and crew boundaries.
- No retries, persistence, idempotency store, metrics exporter, or deployment
  manifests. The injected callables are seams for those later reviews.

## Mapping to LiveKit worker dispatch

A future LiveKit deployment will run this package as an explicit worker process.
LiveKit dispatches job requests to registered workers; the future
`start_livekit()` path will validate that the job is expected, create an
`AgentSession`, and bind session callbacks to this state machine. Until then,
the methods model only the post-dispatch control plane:

| Method | Boundary | Fixed action |
| :--- | :--- | :--- |
| `present_notice()` | transport | `notice.present` |
| `handle_notice_ack()` | gateway | `notice.ack` |
| `handle_consent(granted)` | gateway | `consent.record` |
| `handle_intake_event(event)` | gateway | `intake.event` |
| `request_human_transfer()` | transport | `transfer.request` |
| `close()` | gateway | `call.close` |

Every row is authorized by `policy_gate` before its callable runs. The gate
receives only the action, current state, and fixed event. A gate must return the
literal `True`; missing gates, `False`, other return values, and gate exceptions
all fail closed.

## Why Pipecat is deferred

LiveKit's agent runtime is the intended media transport and dispatch boundary.
Adding Pipecat now would introduce a second audio runtime before the turn-taking,
latency, cancellation, privacy, and provider contracts have been reviewed. The
skeleton therefore keeps media dependencies optional and imports LiveKit only at
the future entrypoint. Pipecat can be evaluated later as an explicit pipeline
decision rather than silently coupled to worker startup.

## Environment

| Variable | Default | Requirement |
| :--- | :--- | :--- |
| `LIVEKIT_URL` | unset | Required for `PROVIDER_MODE=livekit`; `ws://` or `wss://` without credentials, query, or fragment |
| `LIVEKIT_API_KEY` | unset | Required for `PROVIDER_MODE=livekit`; redacted from config representation |
| `LIVEKIT_API_SECRET` | unset | Required for `PROVIDER_MODE=livekit`; redacted from config representation |
| `SANCHO_API_URL` | `http://127.0.0.1:4000` | Required URL; `http://` or `https://` without credentials, query, or fragment |
| `SANCHO_SERVICE_TOKEN` | none | **Always required**, including while media is disabled |
| `PROVIDER_MODE` | `disabled` | `disabled` or `livekit` |
| `REGION` | `in` | Non-empty short lowercase region code |
| `MAX_CONCURRENT_SESSIONS` | `8` | Positive integer |

Supply secrets through the deployment secret manager or an untracked `.env`.
Do not log `VoiceAgentConfig` in environments that add unredacted fields, and do
not put secrets in URLs.

## Security invariants

1. **Default deny.** No policy gate means no transport or gateway action.
2. **Gate before side effect.** Authorization happens before the injected
   callable; a failed gate cannot advance state or dispatch work.
3. **No PHI in state or action envelopes.** Only enums and fixed event codes are
   accepted. Free-form intake payloads are intentionally rejected by this
   skeleton.
4. **Fail closed on configuration.** Missing service auth, incomplete LiveKit
   configuration, malformed URLs, and invalid concurrency stop construction.
5. **No secret representation.** Service token, LiveKit API key, and LiveKit API
   secret are redacted by `VoiceAgentConfig.__repr__`.
6. **No implicit media runtime.** Importing the package does not import LiveKit
   or Pipecat and performs no network I/O.
7. **No false readiness.** Installed optional dependencies do not make the audio
   pipeline implemented; `start_livekit()` still raises until that pipeline is
   built and reviewed.

## Local tests

From this directory, with Python 3.11 or newer:

```bash
python -m unittest discover -s tests -v
```

The suite uses only the standard library and synthetic values. It covers
legal and illegal state transitions, fail-closed configuration, secret
redaction, default-deny policy behavior, gate ordering, and the lazy LiveKit
failure path. No package installation or network access is required.
