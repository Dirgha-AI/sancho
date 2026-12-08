# Voice agent module contract

Purpose: host the realtime Sancho voice worker that joins LiveKit rooms after
explicit dispatch. It is a skeleton and policy boundary, not a production
voice service.

Invariants:

- Provider mode defaults to `disabled`. LiveKit credentials alone never start
  patient voice.
- Every action passes the injected policy gate; the default gate denies.
- Tenant, call, and room context comes from server-issued identity, never from
  client audio, data messages, caller ID, or room metadata.
- Recording is off by default and requires a separate durable consent record
  plus clinic policy before Egress can start.
- No transcript, patient detail, or raw provider payload enters call state,
  admission leases, or general logs.
- Illegal transitions fail closed without mutating state or calling tools.
- Pipecat is deferred; it must not become a second media/SIP control plane.

Test command:

```bash
py -3 -m unittest discover -s tests -v
```

Owner: Dirgha platform / Sancho voice.

Never: enable production voice by environment variable alone, auto-dispatch to
every room, trust caller ID as authorization, start recording before separate
consent, or claim this skeleton is a live clinical voice service.
