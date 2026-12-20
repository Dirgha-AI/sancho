# ABDM M1-M4 adapter + sandbox harness

Status: **offline adapter and recorded-fixture harness. No live sandbox call is
made by tests or CI, and nothing here is wired into a route or UI yet.** The
M1 identity/registry transport predates this page and is documented in
[ABDM.md](ABDM.md); this page covers the M2-M4 adapter, the consent gate, the
idempotency/replay layer, the privacy-safe logging contract and the sandbox
harness. No ABDM certification or conformance is claimed.

## What exists

Code lives in `apps/api/src/abdm/`:

| File | Milestone | Purpose |
| --- | --- | --- |
| `abdm-adapter.ts` | M1 | ABHA create/verify transport, HPR/HFR lookups, config-gated and fail-closed (see ABDM.md) |
| `transport.ts` | all | Injectable `AbdmTransport`, offline replay transport, modeled envelope headers and signing, inbound replay check |
| `idempotency.ts` | all | Keyed idempotency guard: one execution per key, conflict on a changed payload, retry after failure |
| `consent.ts` | M2 | Consent artifact schema, granted/denied/expired/revoked state machine, access gate, pinned-artifact ledger |
| `consent-service.ts` | M2 | Consent request init, consent-status callback, HIP consent callback and response, revocation, access authorization |
| `data-transfer.ts` | M3 | Health-information request init behind the consent gate, data push with checksums, replay/conflict handling, FHIR collection bundle assembly |
| `registry-callbacks.ts` | M4 | HIP/HIU care-context link init and `link.on-init` / `link.on-confirm` / `link.on-notify` callbacks, dispatched once per request id |
| `logging.ts` | all | Closed-shape log events and error summaries; free text is dropped, never truncated or hashed into a field |
| `digest.ts` | all | SHA-256 and canonical (key-sorted) JSON |

Tests: `apps/api/test/abdm-adapter.test.ts` (M1),
`apps/api/test/abdm-transport.test.ts`, `apps/api/test/abdm-consent.test.ts`,
`apps/api/test/abdm-sandbox.test.ts`.

## Transport, headers and signing

Every M2-M4 exchange goes through `AbdmTransport`. Two implementations ship:

- `createReplayTransport(exchanges)` - recorded fixtures only. It matches
  method + pathname, consumes a non-reusable exchange once, and otherwise
  fails closed with `AbdmFixtureMissError`. It never falls back to the
  network. The miss message carries a path digest, not the path, because a
  live path can embed an identifier.
- `createFetchTransport(fetchImpl)` - the live seam for an embedder that has
  chosen to call the sandbox. It is never used by tests.

`createAbdmClient` models the request envelope: `REQUEST-ID`, `TIMESTAMP`,
`X-CM-ID`, optional `Authorization`, `X-HIP-ID` / `X-HIU-ID` on registry
callbacks, `content-type` for bodies, and an optional `X-SIGNATURE`. The
signature covers the canonical string

```
METHOD
path
requestId
timestamp
sha256(body)
```

via an injected `AbdmRequestSigner`. This is a modeled envelope, not a claim
about the production signing scheme; the owner must re-verify it against the
current NHA collection before live use.

Transport failures are mapped to `AbdmTransportError`, which discards the
underlying message (it can embed the URL). HTTP failures are `AbdmHttpError`
(status + operation only).

## Replay protection and idempotency

- Inbound callbacks must carry `REQUEST-ID` and a `TIMESTAMP` within the replay
  window (default 5 minutes, both directions). Missing, unparseable or stale
  envelopes are rejected with `AbdmReplayError(reason)` before any work.
  Repeated request ids are reported as `duplicate` so the caller can answer
  idempotently.
- `AbdmIdempotencyGuard` executes one operation per key. A replay with the same
  payload returns the stored value with `replayed: true`; a reused key with a
  different payload throws `AbdmIdempotencyConflictError`; a failed execution
  is not stored, so a genuine retry can run.
- Data pushes are deduplicated by transaction: an identical replay is
  acknowledged with `duplicate: true` and stores nothing; changed content under
  the same transaction or care-context reference is a conflict.
- Consent request init and link init derive their key from the semantic request
  (not the envelope), so retries with a fresh request id still replay.

The guard is in-memory and bounded; it is not a durable store. A deployment
that needs idempotency across restarts must provide a durable implementation of
the same contract.

## Consent state machine (M2)

An artifact moves one consent through:

```
requested --GRANTED (before expiry)--> granted --revoke--> revoked
    |                                    |
    |                                    +-- clock >= expiresAt --> expired
    +--DENIED--> denied   +--EXPIRED--> expired   +--REVOKED--> revoked
```

Access is granted only for `granted` and only while `now < expiresAt` (the
instant equal to the expiry instant is expired), for the artifact's purpose and
one of its HI types. `denied`, `expired` and `revoked` always deny, with stable
reasons; the ledger throws `AbdmConsentError(reason)`. Revocation is permanent:
it denies even when a caller supplies an earlier clock, because the caller
controls that clock. The artifact digest is pinned at grant time, so a swapped
artifact for the same consent is rejected.

`requestHealthInformation` calls `requireAccess` **before** any transport call,
so denied/expired/revoked consent stops data access at the door.

## Privacy: no PII in logs or errors

- Adapter log events have a closed shape: `operation`, `outcome`, optional
  numeric `status` / `count` and enum `reason`. `sanitizeAbdmLogEvent` drops any
  event whose fields are not allowlisted tokens; it never stringifies payloads.
- Errors carry a code and a reason enum (`AbdmConsentError`,
  `AbdmDataTransferIntegrityError`, `AbdmDataTransferConflictError`,
  `AbdmIdempotencyConflictError`, `AbdmReplayError`, ...). Response bodies,
  patient values, OTPs, tokens, ABHA numbers and care-context references are
  never included.
- Tests assert that fixture patient values do not appear in log events, error
  messages or `JSON.stringify(error)`.

## Sandbox harness

`runAbdmSandboxScenario` replays one recorded fixture end to end:

```bash
cd apps/api
../../node_modules/.bin/vitest run test/abdm-sandbox.test.ts
```

A scenario (`apps/api/test/fixtures/abdm/*.json`) contains:

```jsonc
{
  "name": "consent-granted-full-m1-m4",
  "now": "2026-12-19T10:00:00.000Z",     // fixed clock for the replay
  "exchanges": [                         // recorded transport responses
    { "request": { "method": "POST", "path": "/v3/consent-requests/init" },
      "response": { "status": 202, "body": { "consentRequestId": "..." } } }
  ],
  "operations": [                        // ordered M1-M4 calls
    { "op": "requestConsent", "input": { } },
    { "op": "receiveConsentStatus", "input": { "consentArtifact": { } } }
  ],
  "expect": { "consentState": "granted", "bundleEntries": 2 }
}
```

The harness uses a deterministic clock and request-id generator, wires all
services over the replay transport (including the M1 adapter through a
fetch-shaped bridge), records only privacy-safe log events, and fails when an
expectation does not hold or a recording is missing. Committed fixtures are
synthetic; `consent-granted-sandbox.json`, `consent-denied-sandbox.json`,
`consent-expired-sandbox.json` and `consent-revoked-sandbox.json` cover the
four consent outcomes.

## Owner sandbox checklist

1. Obtain sandbox client credentials through the ABDM sandbox portal
   (`https://sbxai.abdm.gov.in`) after Health Tech Committee approval.
2. Register a publicly reachable callback URL for the client (M2/M3 are
   callback-driven) and note the HIP ID / HIU ID assigned to the sandbox.
3. Set `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`, and any `ABDM_*_URL` overrides
   in the server env file only - never in `VITE_*` variables, fixtures or git.
4. Record real sandbox exchanges for each milestone (session, consent init and
   status, data request and push, link init and callbacks).
5. **Sanitize before committing a recording:** replace patient names, ABHA
   numbers, mobile numbers, care-context references, tokens and request ids
   with synthetic values, and recompute any checksums over the sanitized
   content. Keep the raw recording outside the repository.
6. Re-run the harness with the sanitized fixtures and confirm every expected
   consent outcome and bundle count.
7. Confirm the replay path makes no network call (run with networking
   disabled or an injected transport that throws) and that logs contain no
   patient values.
8. Only after the above, consider wiring routes/UI behind the existing auth
   and consent gates. None of this is a certification step.

## Known limits

- In-memory consent ledger, idempotency guard and data store; nothing is
  persisted or encrypted at rest by this adapter.
- The data-push entry contents are decoded and checksum-verified but not
  decrypted: key exchange and payload encryption are the caller's/owner's
  integration step (the `keyMaterial` fields are passed through, not used).
- No NRCeS profile validation is applied to the assembled collection bundle;
  see ABDM.md for the document-bundle validation that exists today.
- Endpoint paths and header names are modeled from the HIE-CM v3 reference and
  must be re-verified against the current NHA collection before any live call.
