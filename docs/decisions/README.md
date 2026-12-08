# Architecture decisions

Records are append-only. Supersede a decision with a new record; do not rewrite
history.

| Record | Status | Governs |
|---|---|---|
| [0001 — Governance boundary](0001-governance-boundary.md) | Accepted | Lokahi/Arniko policy boundary, clinician approval, receipts |
| [0002 — Voice media plane and telephony boundary](0002-voice-media-plane.md) | Accepted for implementation; does not enable production voice | LiveKit media/SIP control plane, explicit agent dispatch, call state, consent, admission, region, compliance, Pipecat deferral |
