# Sancho API contract (developer surface)

Compact OpenAPI-3.1-style description of the HTTP API actually registered by
`apps/api/src`. It is hand-derived from the Hono route registrations, not a
generated machine-readable OpenAPI document.

- **Source of truth:** `apps/api/src/app.ts` plus the route modules it registers.
- **Last derived from source:** 2026-12-19.
- **Base URL:** `{BASE_URL}` (for example `https://sancho.example`; locally
  `http://localhost:4000`).
- **Endpoint count:** **76 real**, **0 PLANNED**. Every path below exists in
  `apps/api/src`; no planned endpoint is documented as existing.
- **Aliases:** `/v1/deletion-requests` and `/v1/deletions` are the same register
  under two names (one loop registers both in `routes/deletions.ts`).

All paths are JSON unless stated otherwise. Path parameters use `:name`.

## Conventions

| Topic | Behaviour |
| --- | --- |
| Content type | `application/json` request and response, except `GET /v1/cases/:id/fhir` (`application/fhir+json`) and `POST /v1/asr/stream` (`application/x-ndjson`). |
| Error envelope | `{"error":{"code":string,"message":string,"fields"?:string[]}}`. `fields` carries schema paths/parameter names or fixed guardrail reason codes, never input values. |
| Body limits | JSON routes 1 MiB; audio routes (`/v1/asr`, `/v1/asr/stream`, `/v1/lid`) 10 MiB; `/v1/ocr` 5 MiB. Base64 text counts at full length. Over the limit: `payload_too_large` (413). |
| Rate limits | Provider routes, `/v1/crew/run`, `/v1/lab/*`, case writes and deletion-request writes use an in-process sliding window keyed by client address: `rate_limited` (429). `X-Forwarded-For` is trusted only when `TRUST_PROXY=true` and the socket peer is loopback. |
| Idempotency | `Idempotency-Key` header on `POST /v1/cases` (must equal the body `id`), `POST /v1/cases/:id/consultation` (bounded token), and the provider routes (`POST /v1/asr`, `/v1/lid`, `/v1/translate`, `/v1/tts`, `/v1/ocr`, `/v1/extract`, `/v1/chat`). A replay of a completed call returns the stored response; the same key with a different body is `invalid_request`. |
| Request ids | Every `/v1/*` response carries `X-Request-Id` (echoed from the request when supplied). |
| CORS | Only the configured web origin is allowed. Methods `GET POST PUT PATCH DELETE`; allowed request headers `Content-Type, Idempotency-Key, Authorization, X-Request-Id`. |
| CSRF / origin guard | On `POST/PUT/PATCH/DELETE`, a present `Origin` header that is not the configured web origin is refused: `origin_not_allowed` (403). Absent `Origin` (non-browser client) passes. |
| Pagination | `GET /v1/cases` pages at 20 items with an opaque `nextCursor` (a UUIDv4). |

### Auth legend used in the tables

| Mark | Meaning |
| --- | --- |
| `P` | Public: no tenant middleware. In live mode these four routes need no bearer token; the origin guard still applies to mutations. |
| `A` | Authenticated tenant context. In live mode: `Authorization: Bearer <JWT>`. In demo mode (`DEMO_MODE=true`): the synthetic demo tenant, no token. |
| `A+role` | `A` plus an endpoint role check (`regulator` or `developer` for trace/bundle; see the row). |
| `A+case` | `A` plus per-resource tenant authorisation and, for subject-scoped callers, subject binding. Details per group. |

Every `A*` row can additionally answer `unauthenticated` (401) or
`tenant_context_required` (403) from the tenant reader; those are not repeated
in each row. Any route that reads a bounded JSON body can answer
`payload_too_large` (413, see Conventions), and any route that emits an audit
row before responding can answer `internal_error` (500) when the audit sink
fails (fail-closed); neither is repeated everywhere.

## Auth

### Today's JWT / tenant behaviour

`readTenantContext` (`apps/api/src/middleware/tenant.ts`) is the one tenant
reader. In demo mode it returns `DEMO_TENANT_CONTEXT`; in live mode it accepts a
verified bearer token only and derives the context from claims.

- **Header:** `Authorization: Bearer <token>`.
- **HS256 shared secret:** `AUTH_JWT_SECRET`; expected issuer `AUTH_JWT_ISSUER`
  (default `sancho`). `exp` is required and must be in the future; `nbf` is
  checked when present; the algorithm must be exactly `HS256`.
- **OIDC (X5):** when `OIDC_ISSUER_URL` and/or `OIDC_JWKS_JSON` is configured,
  `RS256`/`ES256` tokens verify against a JWKS (inline JSON, or discovery from
  `{issuer}/.well-known/openid-configuration` → `jwks_uri`, cached 5 minutes and
  refreshed on an unknown `kid`). `OIDC_AUDIENCE` enforces `aud` when set.
  Algorithm routing is strict: an asymmetric token with no OIDC verifier is a
  401; there is no fallback to the shared secret and no algorithm confusion.
- **Tenant claims:** `sub` → subject, `organizationId` → tenant, `roles` →
  tenant roles. With OIDC the claim paths are configurable:
  `OIDC_ORG_CLAIM` (default `organizationId`) and `OIDC_ROLES_CLAIM` (default
  `roles`, e.g. `realm_access.roles`); both are dotted paths. Unknown roles are
  dropped, never widened. A token without a usable `organizationId`/`roles`
  set is `tenant_context_required` (403).
- **Roles:** `patient`, `caregiver`, `clinician`, `org_admin`,
  `support_readonly`, `regulator`, `developer`.
- **Tenant actions** (`packages/core/src/tenant.ts`): `patient`/`caregiver` →
  `case_read, case_write, export, delete`; `clinician`/`org_admin` → those plus
  `clinician_approval, reminder_creation, audit_access`; `support_readonly` →
  `case_read, audit_access`; `regulator` → `audit_access, export`; `developer`
  → `audit_access`.
- **Subject binding:** in live mode, a caller without `clinician`/`org_admin`
  is subject-scoped on cases, lab boards and appointments: another subject's
  resource answers the same generic `not_found` as an unknown id.
- **Failure mapping:** bad/expired/malformed token → 401 `unauthenticated`;
  verified token that cannot form a tenant context → 403
  `tenant_context_required`; cross-tenant or missing role → 403
  `tenant_access_denied`.
- **Demo mode** is a synthetic single-tenant harness, never a production
  principal. It requires no token; several demo-only conveniences (auto
  consent, unowned cases) are explicitly gated on it.

### The planned OIDC port

The OIDC verifier is **already implemented in this tree** (X5, see above), so it
is not documented as a pending endpoint. The direction recorded in the repo is
OIDC-only identity: the clinic IdP owns user lifecycle, and SCIM provisioning was
**removed** (see `CHANGELOG.md`) — the old `/v1/scim/v2/Users` and
`/scim/v2/Users` paths return 404 `not_found` in all modes and are intentionally
absent from this contract. Remaining deployment work is configuration, not new
API surface: point `OIDC_ISSUER_URL`/`OIDC_JWKS_JSON` at the IdP and set the
organisation/roles claim paths.

### Live browser login, MFA, RBAC and SMART on FHIR (SA7)

See [`docs/IDENTITY.md`](../IDENTITY.md) for configuration and honest limits.

- **Browser OIDC login:** `/v1/auth/login` starts Authorization Code + PKCE;
  `/v1/auth/callback` exchanges the code server-side, validates the `id_token`
  and sets an opaque `HttpOnly; SameSite=Lax` session cookie (no tokens in
  bodies/storage). `/v1/auth/session` returns session metadata or 401
  `session_expired`; `POST /v1/auth/logout` revokes it. Live tenant routes accept
  either the bearer token or the session cookie; a bad bearer fails closed.
- **MFA/step-up:** TOTP enrollment/confirm/step-up under `/v1/auth/mfa/*`.
  `SANCHO_MFA_REQUIRED=true` makes sensitive actions return 403
  `step_up_required` unless the verified token/session carries an MFA `amr`
  claim or the request presents a live, subject/org-bound `X-Step-Up-Token`.
- **RBAC matrix:** route → action gates are listed in
  `apps/api/src/middleware/role-matrix.ts`; the role/action table above is the
  source of truth. Family and shared-summary routes enforce `case_write` /
  `case_read`; `support_readonly` keeps tenant-wide read and never writes.
- **SMART on FHIR:** config-gated endpoints `/.well-known/smart-configuration`,
  `/.well-known/jwks.json`, `/v1/smart/authorize`, `/v1/smart/token`,
  `/v1/smart/context`, `/v1/smart/fhir/Patient` and
  `/v1/smart/fhir/Patient/:id`. SMART access tokens are ES256 JWTs validated
  only by the SMART service and never authenticate tenant routes. State/signing
  key are in-memory/ephemeral in this build.

## Error codes

Global envelope codes (`apps/api/src/errors.ts`); endpoints list the ones they
raise in their tables.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `unauthenticated` | 401 | Missing/invalid/expired bearer token. |
| `invalid_request` | 400 | Schema or parameter failure; `fields` lists paths. |
| `not_found` | 404 | Unknown, or invisible to this caller (no existence oracle). |
| `conflict` | 409 | State conflict (terminal appointment, held/rejected deletion, …). |
| `consent_required` | 403 | Required stored consent is missing, declined, withdrawn or not bound to this case/subject. |
| `guardrail_refused` | 403 | Governance guard refused; `fields` carries fixed reason codes. |
| `payload_too_large` | 413 | Body over the route limit. |
| `unsupported_language` | 422 | Language tag unknown or its capability tier does not support this route. |
| `incomplete_approval` | 422 | Prescription missing fields required for approval. |
| `approval_signature_invalid` | 403 | Clinician approval signature missing/invalid. |
| `rate_limited` | 429 | Sliding-window limit hit. |
| `timeout` | 504 | Provider deadline (15 s) exceeded. |
| `provider_error` | 502 | Provider failed or returned an unusable response. |
| `provider_unconfigured` | 503 | No provider/key for this route, or optional subsystem not configured. |
| `tenant_context_required` | 403 | Token verified but could not form a tenant context. |
| `tenant_access_denied` | 403 | Role or organisation not authorised for this resource/action. |
| `origin_not_allowed` | 403 | Foreign `Origin` on a mutation. |
| `step_up_required` | 403 | MFA step-up (IdP `amr` or `X-Step-Up-Token`) required for a sensitive action. |
| `session_expired` | 401 | Browser session passed its server-side TTL. |
| `internal_error` | 500 | Unhandled failure (details never echoed). |

Additional non-envelope responses: `410` `{"error":{"code":"gone",...}}` for a
client POST of `trace_shown`; `503` `{"status":"not_ready",...}` from
`GET /v1/ready`; `404 not_found` from the catch-all for unknown paths.

## Resource groups

Counts: core 4, auth/MFA 9, SMART 7, cases 8, deletion register 10,
appointments 5, voice 2, providers 8, crew 1, research 1, lab 2, family/shared
10, regulator 3 → **70**.

### Core / discovery (4)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1/health` | P | — | 200 `{status:"ok", demoMode:boolean, providers:{configured:boolean}}` | — |
| GET | `/v1/ready` | P | — | 200/503 `{status:"ready"/"not_ready", ready:boolean, demoMode:boolean, checks:{storeWritable:boolean, ledgerWritable:boolean, providers:{configured:boolean}}}` | 503 when not ready |
| GET | `/v1/metrics` | P | — | 200 `{enabled:true, uptimeSeconds, requestsTotal, byStatusClass, byRouteTemplate, durationBucketsMs}` when `SANCHO_METRICS_ENABLED=true`; else 404 `not_found` | `not_found` |
| GET | `/v1/capabilities` | P | — | 200 `{providerMode:"demo"/"gemini"/"sarvam"/"whisper"/"wisprflow", configured:boolean, supportedLanguages:[{bcp47, tier, capabilities:("asr"/"translate"/"tts"/"ocr"/"extract"/"lid")[]}]}` | — |

```bash
curl -s "$BASE_URL/v1/health"
```

### Identity / MFA (9)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1/auth/config` | P | — | 200 `{demoMode, loginEnabled, oidcEnabled, issuer, clientId, scopes, mfaRequired, mfaEnrollmentAvailable, sessionCookie, loginUrl, logoutUrl, sessionUrl}` | — |
| GET | `/v1/auth/login` | P | — | 302 to IdP authorization endpoint (PKCE/state/nonce) | `provider_unconfigured` (503), `provider_error` (502) |
| GET | `/v1/auth/callback` | P | Query `code`, `state` (or `error`); optional `format=json` | 302 to `${WEB_ORIGIN}/?auth=complete` with `Set-Cookie: sancho_session=…; HttpOnly; SameSite=Lax` (or 200 metadata when `format=json`) | `unauthenticated` (401), `tenant_context_required` (403) |
| POST | `/v1/auth/logout` | P | — | 204, clears cookie and revokes server-side session | `origin_not_allowed` |
| GET | `/v1/auth/session` | P | Cookie session | 200 `{authenticated, subjectId, organizationId, roles, expiresAtISO, mfa}` | `unauthenticated` (401), `session_expired` (401) |
| POST | `/v1/auth/mfa/enroll` | A | — | 201 `{secret, otpauthUri, algorithm:"SHA1", digits:6, period:30}` | `unauthenticated`, `conflict` (already confirmed), `origin_not_allowed` |
| POST | `/v1/auth/mfa/verify` | A | `{code:"000000"}` | 200 `{enabled:true}` | `invalid_request`, `conflict`, `rate_limited`, `unauthenticated` |
| POST | `/v1/auth/mfa/step-up` | A | `{code:"000000"}` | 200 `{stepUpToken, expiresAtISO, expiresInSeconds}` (5 min, subject/org-bound) | `step_up_required`, `invalid_request`, `rate_limited`, `unauthenticated` |
| GET | `/v1/auth/mfa/status` | A | — | 200 `{enabled, required}` | `unauthenticated` |

### SMART on FHIR (7)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| GET | `/.well-known/smart-configuration` | P | — | 200 SMART discovery metadata | — |
| GET | `/.well-known/jwks.json` | P | — | 200 `{keys:[ES256 public JWK]}` | — |
| GET | `/v1/smart/authorize` | P | Query `client_id, redirect_uri, response_type=code, scope, state, aud, launch?, code_challenge?, code_challenge_method=S256` | 302 to registered `redirect_uri` with `code`+`state` or `error`+`state` | 400 `{error}` for invalid client/redirect |
| POST | `/v1/smart/token` | P | Form `grant_type=authorization_code` (`code, redirect_uri, client_id, client_secret?, code_verifier`) or `refresh_token` (`refresh_token, client_id, client_secret?, scope?`); Basic client auth also accepted | 200 `{access_token, token_type:"Bearer", expires_in, scope, refresh_token?}` | 400 `{error:"invalid_request"/"invalid_grant"/"invalid_scope"/"unsupported_grant_type"}`, 401 `{error:"invalid_client"}`, `origin_not_allowed` |
| GET | `/v1/smart/context` | SMART Bearer | — | 200 `{patient, encounter?, fhirUser?, organizationId?, scope, clientId, expiresAtISO}` | 401 `{error:"invalid_token"}` |
| GET | `/v1/smart/fhir/Patient` | SMART Bearer | Requires search permission (`patient/*.rs` or equivalent) | 200 synthetic searchset `Bundle` for the launch patient | 401 `invalid_token`, 403 `insufficient_scope` |
| GET | `/v1/smart/fhir/Patient/:id` | SMART Bearer | Requires read permission and matching patient context | 200 synthetic `Patient` (`application/fhir+json`) | 401 `invalid_token`, 403 `insufficient_scope` |

### Cases (8)

`CaseRecord` (core) top-level fields: `id` (UUIDv4), `createdAtISO`,
`languageDetected?`, `languagesSpoken[]`, `scriptsObserved[]`,
`capabilityAtCapture`, `facts[]`, `consents[]`, `answers[]`,
`originalAudioBlobId?`, `transcriptOriginal?`, `transcriptEnglish?`,
`translationStatus`, `ocrCandidates[]`, `redFlagState`, `redFlagEvidence[]`,
`clinicianStatus`, `prescriptions[]`, `provenance[]`, `auditEvents[]`.
`SignedReceipt` = `{receipt:{receiptId, timestamp, actor, action, policyDigest, payloadHash, verdict}, signature, publicKey}`.

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/cases` | A+case | Full `CaseRecord` body. Must have `clinicianStatus:"needs_review"`, `prescriptions:[]`, `auditEvents:[]`. Optional `Idempotency-Key` must equal body `id`. Server re-derives `redFlagState`/`redFlagEvidence`, downgrades client-asserted clinician facts, and binds consent provider/subject/timestamps. Requires `case_write`. | 201 (created) / 200 (updated) stored `CaseRecord` | `invalid_request`, `unauthenticated`, `tenant_access_denied`, `not_found`, `payload_too_large`, `rate_limited`, `internal_error` |
| GET | `/v1/cases` | A+case | Query `status` (`CaseStatus`), `cursor` (UUIDv4); no other keys. Requires `case_read`. | 200 `{items:CaseRecord[], nextCursor?:string}` (20/page, tenant-scoped, subject-scoped for non-clinician live callers) | `invalid_request`, `unauthenticated`, `tenant_access_denied` |
| GET | `/v1/cases/:id` | A+case | Path `id` UUIDv4. `case_read` + subject binding. | 200 `CaseRecord` | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied` |
| GET | `/v1/cases/:id/receipt` | A+case | Path `id`. `case_read`. | 200 `SignedReceipt` for the latest approval that issued one | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied` |
| GET | `/v1/cases/:id/fhir` | A+case | Path `id`. Requires `export`; appends an `export_fhir` audit event before returning (fail-closed). | 200 FHIR R4 bundle, `application/fhir+json` | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied`, `internal_error` |
| DELETE | `/v1/cases/:id` | A+case | Path `id`. Requires `delete`. In the app wiring this creates/reuses and verifies a deletion-register entry, emits `case_deleted`, then purges (tombstone + signed certificate). Held/rejected entries answer `conflict`. | 204 no body | `invalid_request`, `not_found`, `conflict`, `unauthenticated`, `tenant_access_denied`, `rate_limited`, `internal_error` |
| POST | `/v1/cases/:id/approve` | A+case | `{prescription: object, signature?: object}`. Requires `clinician_approval`. Signature is required in live mode or when clinician keys are pinned; verified over `{caseId, prescription}`. Server sets `clinicianId`/`approvedAtISO`. | 200 `{...approvedInstruction, receipt:SignedReceipt}` | `invalid_request`, `approval_signature_invalid`, `incomplete_approval`, `not_found`, `unauthenticated`, `tenant_access_denied`, `rate_limited`, `internal_error` |
| POST | `/v1/cases/:id/consultation` | A+case | `{caseId:UUIDv4, messages:[{role:"user"/"assistant"/"system", content}], languageTag}` (≥1 message); `caseId` must equal path; optional bounded `Idempotency-Key`. `case_write`. | 200 `{ok:true, caseId, messageCount}`; byte-identical retry is a no-op | `invalid_request`, `not_found`, `payload_too_large`, `unauthenticated`, `tenant_access_denied`, `rate_limited`, `internal_error` |

```bash
curl -s "$BASE_URL/v1/cases" \
  -H "Authorization: Bearer <redacted-placeholder>" \
  -H "Content-Type: application/json"
```

### Deletion register (10)

Request record = core `DeletionRequest` (`id, organizationId, caseId,
subjectRef, state, requestedAtISO, verifiedAtISO?, verifiedByRef?,
reasonCode, deadlineAtISO, backupExpiresAtISO, purgingStartedAtISO?,
purgedAtISO?, rejectedAtISO?, legalHold, legalHoldId?,
legalHoldReasonCode?, legalHoldPlacedAtISO?, legalHoldReleasedAtISO?,
preHoldState?, accumulatedHoldMs, certificateDigest?, caseIdDigest?,
manifestDigest?, policyVersion`) plus presentation fields `deletionId`
(= `id`) and `certificate?` once the purge worker has issued the signed
certificate.
`state` ∈ `requested | verified | purging | purged | legal_hold_paused | rejected`.
`reasonCode` ∈ `subject_request | consent_withdrawn | wrong_patient_record |
duplicate_record | org_admin_on_behalf | retention_policy`.
`subjectRef`/`verifiedByRef` must be `digest:sha256:<64 hex>`; raw `subjectId`
is accepted only at the boundary, hashed, and never returned.

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/cases/:id/deletion-requests` | A+case | `{subjectRef?, subjectId?, reasonCode?}`; `delete` action on the case. Creates or returns the existing entry for the case. | 201 created / 200 existing: register record | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied`, `rate_limited`, `internal_error` |
| GET | `/v1/cases/:id/deletion-requests` | A+case | Query `state?` only. | 200 `{items:[record]}` (0 or 1) | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied` |
| GET | `/v1/cases/:id/deletion-requests/:deletionId` | A+case | UUIDv4 params; entry must belong to the case. | 200 register record | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied` |
| POST | `/v1/cases/:id/deletion-requests/:deletionId/verify` | A+case | `{verifiedByRef?, verifiedById?, subjectId?}`; stage `requested → verified`. | 200 register record | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied`, `rate_limited`, `conflict`, `internal_error` |
| GET | `/v1/deletion-requests` | A+case | Query `state?`; tenant-scoped (`delete` action). | 200 `{items:record[]}` | `invalid_request`, `unauthenticated`, `tenant_access_denied` |
| GET | `/v1/deletion-requests/:deletionId` | A+case | UUIDv4 param. | 200 register record | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied` |
| POST | `/v1/deletion-requests/:deletionId/verify` | A+case | Same body as case-scoped verify. | 200 register record | `invalid_request`, `not_found`, `unauthenticated`, `tenant_access_denied`, `rate_limited`, `conflict`, `internal_error` |
| GET | `/v1/deletions` | A+case | Alias of `/v1/deletion-requests`. | 200 `{items:record[]}` | same as `/v1/deletion-requests` |
| GET | `/v1/deletions/:deletionId` | A+case | Alias detail. | 200 register record | same as detail above |
| POST | `/v1/deletions/:deletionId/verify` | A+case | Alias verify. | 200 register record | same as verify above |

```bash
curl -s "$BASE_URL/v1/deletions" \
  -H "Authorization: Bearer <redacted-placeholder>"
```

### Appointments (5)

`AppointmentRecordV1`: `{id, tenantId, caseId?, patientSubjectId,
clinicianSubjectId?, department?, serviceType?, notes?, startsAt, endsAt,
status, source, createdBy, createdAt, updatedAt}`. `status` starts `scheduled`;
`source` ∈ `voice | walkin | api` (default `api`). Tenant + subject binding is
described in the module header (`apps/api/src/appointments/routes.ts`): patients
touch their own, clinicians their assigned or unassigned (pool) rows,
`org_admin`/`support_readonly` read tenant-wide, writes still need binding.

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/appointments` | A+case | `{caseId?, patientSubjectId, clinicianSubjectId?, department?, serviceType?, notes?, startsAt, endsAt, source?}`; `endsAt > startsAt`; `case_write`. Server owns `id`, `tenantId`, `status`, `createdBy`, timestamps. | 201 `AppointmentRecordV1` | `invalid_request`, `tenant_access_denied`, `conflict`, `unauthenticated`, `rate_limited`, `internal_error` |
| GET | `/v1/appointments` | A+case | Query `from?`, `to?`, `status?`, `limit?` (1–200, default 100); `case_read`. | 200 `{items:AppointmentRecordV1[]}` filtered by access | `invalid_request`, `tenant_access_denied`, `unauthenticated` |
| GET | `/v1/appointments/:id` | A+case | UUIDv4 path; `case_read`. | 200 `AppointmentRecordV1` | `invalid_request`, `not_found`, `tenant_access_denied`, `unauthenticated`, `internal_error` |
| POST | `/v1/appointments/:id/reschedule` | A+case | `{startsAt, endsAt}` (`endsAt > startsAt`); `case_write`. Terminal rows: `conflict`. Occupied slot: `conflict`. | 200 updated `AppointmentRecordV1` | `invalid_request`, `not_found`, `conflict`, `tenant_access_denied`, `unauthenticated`, `internal_error` |
| POST | `/v1/appointments/:id/cancel` | A+case | `{reason?}` (≤500 chars; validated and discarded); empty body allowed. `case_write`. Terminal rows: `conflict`. | 200 updated `AppointmentRecordV1` (`status:"cancelled"`) | `invalid_request`, `not_found`, `conflict`, `tenant_access_denied`, `unauthenticated`, `internal_error` |

```bash
curl -s "$BASE_URL/v1/appointments" \
  -H "Authorization: Bearer <redacted-placeholder>"
```

### Voice (2)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1/voice/status` | A | — | 200 `{available:boolean, model:"local-scripted"/null, reason:"ready"/"unconfigured"}` | `unauthenticated`, `tenant_context_required` |
| POST | `/v1/voice/session` | A+case | `{caseId:UUIDv4, languageTag, consentId:UUIDv4, microphoneConsentId:UUIDv4}`; `case_write`. Both consents must be granted and bound to case/subject. | 200 `{url, token, room, expiresAtISO, model:"local-scripted"}` (LiveKit token TTL 600 s) | `invalid_request`, `consent_required`, `tenant_access_denied`, `provider_unconfigured`, `unauthenticated`, `payload_too_large`, `internal_error` |

```bash
curl -s "$BASE_URL/v1/voice/status" \
  -H "Authorization: Bearer <redacted-placeholder>"
```

### Providers (8)

Shared request base: `{consentId:UUIDv4, languageTag, caseId?:UUIDv4,
fixtureId?:string}`. Shared provenance:
`{provider, model, language, consentId, timestamp, retentionNote}`; wrapped
responses are `{result, provenance}`. When `caseId` names a stored case the
call appends provenance to it. `provider_unconfigured` (503) means no provider
for the route; `unsupported_language` (422) means the language tier cannot serve
it. `Idempotency-Key` is honoured on all routes below except `/v1/asr/stream`.

| Method | Path | Auth | Request (beyond base) | `result` | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/asr` | A+case | `{audioBase64}` (padded base64, ≤10 MiB body) | `{transcript, confidence?, languageTag?, segments?:[{text, startMs?, endMs?, confidence:number/null, languageTag?}]}` | `invalid_request`, `consent_required`, `not_found`, `tenant_access_denied`, `unsupported_language`, `provider_unconfigured`, `provider_error`, `timeout`, `rate_limited`, `payload_too_large` |
| POST | `/v1/asr/stream` | A+case | `{audioBase64}` (same checks) | 200 NDJSON: `{type:"interim"/"final", text, confidence, languageTag?, segment?, segments?, utteranceIndex?}` lines, then `{type:"result", result, provenance}`; failure line `{type:"error", error:{code}}` | same as `/v1/asr` (error code appears in the NDJSON line after headers) |
| POST | `/v1/lid` | A+case | `{audioBase64}` | `{languageTag}` | same as `/v1/asr` |
| POST | `/v1/translate` | A+case | `{text, targetTag}` | `{text}` | as `/v1/asr` |
| POST | `/v1/tts` | A+case | `{text, voice?:"agent"/"kamala"}` | `{audioBase64}` | as `/v1/asr` |
| POST | `/v1/ocr` | A+case | `{imageBase64}` (≤5 MiB body) | `{candidates:string[]}` | as `/v1/asr` |
| POST | `/v1/extract` | A+case | `{transcript, answerId?, sourceMessageId?, segmentStartMs?, segmentEndMs?}` (segment end > start) | `{facts:ReportedFact[], meta:{received, dropped}}` | as `/v1/asr` |
| POST | `/v1/chat` | A+case | `{messages:[{role:"user"/"assistant", content}], temperature? (0–2), maxTokens? (1–4096), asrConfidence? (0–1/null)}` | `{result:{text, guard?:{decision:"allow"/"clamp"/"clinician_review"/"refuse", reasons:string[]}}, provenance}` | `invalid_request`, `consent_required`, `guardrail_refused`, `not_found`, `tenant_access_denied`, `unsupported_language`, `provider_unconfigured`, `provider_error`, `timeout`, `rate_limited`, `payload_too_large` |

`POST /v1/chat` notes: live responses may be labelled by the guard
(`guard`); an output-guard block replaces the text and sets
`guard.decision:"clinician_review"` with `output_guardrail_blocked` in reasons.
Demo mode keeps fixture replies and no guard field.

```bash
curl -s "$BASE_URL/v1/chat" \
  -H "Authorization: Bearer <redacted-placeholder>" \
  -H "Content-Type: application/json" \
  -d '{"consentId":"00000000-0000-4000-8000-000000000000","languageTag":"en","messages":[{"role":"user","content":"hello"}]}'
```

### Crew (1)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/crew/run` | A+case | `{transcript (non-blank), languageTag, consentId:UUIDv4, caseId?:UUIDv4, answers?:object, spans?:object[]}`; `case_write`; cloud consent; live guard may refuse or degrade. | 200 sidecar envelope spread at top level plus `{result: <same>, provenance, guard?:{decision, reasons}}`; a clinician-review degrade is a 200 synthetic envelope with `short_circuited:true`, empty transcript/brief and no sidecar call | `invalid_request`, `consent_required`, `guardrail_refused`, `not_found`, `tenant_access_denied`, `unsupported_language`, `provider_unconfigured`, `provider_error`, `timeout`, `rate_limited`, `payload_too_large` |

```bash
curl -s "$BASE_URL/v1/crew/run" \
  -H "Authorization: Bearer <redacted-placeholder>" \
  -H "Content-Type: application/json" \
  -d '{"transcript":"synthetic demo transcript","languageTag":"en","consentId":"00000000-0000-4000-8000-000000000000"}'
```

### Research briefs (1)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/research/briefs` | A+case | `{caseId:UUIDv4, researchConsent:boolean}`; `case_read` on the case. The guard derives the rest server-side. | 200 `{brief, decision, reasons}` when released; 202 `{status:"withheld", decision, reasons}` when held for clinician review (no brief content) | `invalid_request`, `not_found`, `guardrail_refused`, `unauthenticated`, `tenant_access_denied`, `internal_error` |

```bash
curl -s "$BASE_URL/v1/research/briefs" \
  -H "Authorization: Bearer <redacted-placeholder>" \
  -H "Content-Type: application/json" \
  -d '{"caseId":"00000000-0000-4000-8000-000000000000","researchConsent":true}'
```

### Lab (2)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/lab/brief` | A+case | `{caseId:UUIDv4, subjectId?, consentId?}`; `case_read`; subject binding. Needs Lab deps configured. | 200 `ResearchBriefV1` (`status: released` with `boardId?`, `packDigest?`, `receipt?` additive when a pack key is configured; `withheld_instability` or `denied_consent` with `claims:[]`); a guard withhold returns the withheld brief with reasons in `guard` | `invalid_request`, `not_found`, `guardrail_refused`, `rate_limited`, `provider_unconfigured`, `internal_error` |
| GET | `/v1/lab/boards/:boardId` | A+case | Path `boardId` matching `board-lab-[0-9a-f]{16}`; `case_read` on the board's tenant; subject binding for non-clinician live callers. | 200 public board projection plus `{claims, gaps, clinicianQuestions, spanIntegrityFailures, followUps, receipt?}` | `not_found`, `tenant_access_denied`, `rate_limited`, `provider_unconfigured`, `internal_error` |

```bash
curl -s "$BASE_URL/v1/lab/boards/board-lab-0123456789abcdef" \
  -H "Authorization: Bearer <redacted-placeholder>"
```

### Family / sharing (10)

`FamilyMember` `{id, subjectId, relation, displayName, dateOfBirth?}`;
`FamilyVault` `{id, ownerSubjectId, members:FamilyMember[]}`;
`ShareGrant` `{id, subjectId, granteeId, scope:"caregiver"|"friend"|"consultant",
createdAtISO, expiresAtISO?, revokedAtISO?}`;
`OptIns` `{careResearch:boolean, screeningTest:boolean, familyCascadeInvite:boolean}`
(default all false). Consultant grants are clamped to 7 days. All routes scope
by the verified caller subject; other subjects' resources are generic 404.

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/family/members` | A | `{subjectId, relation, displayName, dateOfBirth?}`; server owns `id`. | 201 `{member:FamilyMember, vault:FamilyVault}` | `invalid_request`, `unauthenticated`, `tenant_context_required`, `internal_error` |
| GET | `/v1/family` | A | — | 200 `FamilyVault` or `null` when none exists | `unauthenticated`, `tenant_context_required` |
| GET | `/v1/family/grants` | A | — | 200 `{grants:ShareGrant[]}` | `unauthenticated`, `tenant_context_required` |
| POST | `/v1/family/grants` | A | `{granteeId, scope, expiresAtISO?}`; no self-grants; consultant expiry ≤7 days. | 201 `{grant:ShareGrant}` | `invalid_request`, `unauthenticated`, `tenant_context_required`, `internal_error` |
| POST | `/v1/family/grants/revoke-all` | A | — | 200 `{revokedCount, revokedIds:string[], failedIds:string[]}` | `unauthenticated`, `tenant_context_required`, `internal_error` |
| POST | `/v1/family/grants/:id/revoke` | A | Path grant id. | 200 `{grant:ShareGrant}` | `not_found`, `unauthenticated`, `tenant_context_required`, `internal_error` |
| GET | `/v1/family/who-viewed` | A | — | 200 `{entries:[{viewerId, scope, atISO}]}` | `unauthenticated`, `tenant_context_required` |
| GET | `/v1/me/contribute-optins` | A | — | 200 `{optIns:OptIns}` | `unauthenticated`, `tenant_context_required` |
| PUT | `/v1/me/contribute-optins` | A | `{toggle:"careResearch"/"screeningTest"/"familyCascadeInvite", value:boolean}` | 200 opt-in receipt, plus `signedReceipt?` when receipt signing is configured | `invalid_request`, `unauthenticated`, `tenant_context_required`, `internal_error` |
| GET | `/v1/shared/summary-for/:granteeId` | A | Query `grantId` required. Caller must be the grant's grantee. | 200 `{kind:"summary", scope, patientWordsSummary, timelineLabels[], watchFors[], doctorQuestions[]}` or `{kind:"evidence", scope, expiresAtISO?, claims:[{text, spanDigest, grade}]}` | `invalid_request`, `not_found` (unknown/revoked/expired/foreign grant), `internal_error`, `unauthenticated`, `tenant_context_required` |

```bash
curl -s "$BASE_URL/v1/family/grants" \
  -H "Authorization: Bearer <redacted-placeholder>"
```

### Regulator / audit (3)

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/v1/audit/events` | A | `{type:"mode_entered"/"trace_shown"/"trace_hidden", surface (short token), ts (timestamp), role?, caseRefHash?}`. `trace_hidden` requires `regulator` or `developer`; `mode_entered` needs any authenticated session. `trace_shown` is refused. | 200 `{ok:true, eventId}`; `trace_shown` → 410 `{error:{code:"gone", message, fields:["type"]}}` | `invalid_request`, `gone` (410), `tenant_access_denied`, `internal_error`, `unauthenticated` |
| GET | `/v1/regulator/trace` | A+role | Query `caseRefHash` (8–191 chars of `[A-Za-z0-9:_-]`). Requires `regulator` or `developer`. Emits exactly one `trace_shown` before returning (fail-closed). | 200 `{events:TraceEventRecord[], synthetic:boolean, label:"SYNTHETIC TRACE FIXTURE", caseRefHash, scope:"caseRefHash"/"unscoped-dev", warning?}` | `invalid_request`, `tenant_access_denied`, `internal_error`, `unauthenticated` |
| POST | `/v1/regulator/bundle` | A+role | `{caseRefHash}`; requires `regulator` or `developer`. | 200 `{bundle:{caseRefHash, events[], receipts:[], tableVersion, rowsHash}, signature, publicKey, keyLabel}` (Ed25519 over the canonical bundle) | `invalid_request`, `tenant_access_denied`, `internal_error`, `unauthenticated` |

`TraceEventRecord` fields: `{id?, ts, lane, kind?, label?, step?, action?,
result?, verdict?, detail?, caseRefHash?}` (only known fields pass the file
adapter; malformed lines are skipped).

```bash
curl -s "$BASE_URL/v1/regulator/trace?caseRefHash=sha256:fixture-case-001" \
  -H "Authorization: Bearer <redacted-placeholder>"
```

### CDS Hooks, overrides and audit export (6)

See [`docs/CDS-HOOKS.md`](../CDS-HOOKS.md) for the rule schema, card/override
contract and FHIR AuditEvent/Provenance mapping.

| Method | Path | Auth | Request | Response | Errors |
| --- | --- | --- | --- | --- | --- |
| GET | `/v1/cds-services` | A | — | 200 `{services:[{id:"patient-view", hook, title, description}, {id:"order-select", hook, title, description}]}` | `unauthenticated`, `tenant_context_required` |
| POST | `/v1/cds-services/patient-view` | A+case | CDS Hooks v2 request: `{hook:"patient-view", hookInstance, context:{patientId:UUIDv4, userId?, encounterId?}, ...}`; `case_read` + subject binding. | 200 `{cards:[{uuid, summary, detail, indicator, source:{label:"Sancho"}}]}` (structural/PHI-free cards) | `invalid_request`, `not_found`, `tenant_access_denied`, `unauthenticated`, `internal_error` |
| POST | `/v1/cds-services/order-select` | A+case | CDS Hooks v2 request with `context.draftOrders` Bundle containing ≥1 `MedicationRequest` and optional `selections`; `case_read` + subject binding. | 200 `{cards:[...]}` | `invalid_request`, `not_found`, `tenant_access_denied`, `unauthenticated`, `internal_error` |
| POST | `/v1/cds/overrides` | A+clinician | `{caseId, hook, ruleId, ruleVersion, ruleFingerprint, traceFingerprint, reasonCode, reasonNote?}`; requires `clinician_approval`. | 201 `{override}` (reason code stored; note stored only as digest) | `invalid_request`, `not_found`, `tenant_access_denied`, `unauthenticated`, `internal_error` |
| GET | `/v1/cds/overrides` | A+audit | Optional query `caseId=UUIDv4`; requires `audit_access`. | 200 `{overrides:[...]}` | `invalid_request`, `tenant_access_denied`, `unauthenticated` |
| GET | `/v1/audit/export` | A+audit | Optional query `caseId=UUIDv4`; requires `audit_access`. | 200 `application/fhir+json` FHIR R4 collection Bundle of `AuditEvent` + `Provenance` | `invalid_request`, `conflict` (409 broken ledger), `tenant_access_denied`, `unauthenticated`, `internal_error` |

```bash
curl -s "$BASE_URL/v1/cds-services" \
  -H "Authorization: Bearer <redacted-placeholder>"

curl -s "$BASE_URL/v1/audit/export" \
  -H "Authorization: Bearer <redacted-placeholder>"
```

## Coverage and mapping notes

- Every documented path was found in `apps/api/src` route registrations:
  `app.ts` (4), `routes/cases.ts` (8), `routes/deletions.ts` (10, two aliases),
  `appointments/routes.ts` (5), `routes/voice.ts` (2), `routes/providers.ts` (8),
  `routes/crew.ts` (1), `routes/research.ts` (1), `lab/routes.ts` (2),
  `routes/family.ts` (9), `routes/shared.ts` (1), `routes/regulator.ts` (3),
  `routes/cds.ts` (5), `routes/audit.ts` (1).
- **Unmapped routes:** none. There are no routes registered in `apps/api/src`
  that are missing from this document.
- **PLANNED endpoints:** none are asserted in the route tree. The planned
  API-adjacent direction recorded in the repo is OIDC-only identity (above);
  SCIM provisioning was removed, not planned, and its former paths are not part
  of this contract.
- Non-API surface: when the standalone server is built with the web app, a
  static SPA catch-all serves non-`/v1`, non-`/scim` paths (`web-shell.ts`); it
  is not an API endpoint.
