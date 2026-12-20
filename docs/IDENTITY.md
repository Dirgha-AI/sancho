# Identity, RBAC, MFA and SMART on FHIR launch

This page describes the identity and authorisation surfaces shipped in the API
and web app, the security checks around them, and the items an owner must
configure. It makes no certification or compliance claim.

## 1. Live OIDC login (Authorization Code + PKCE)

The API accepts two complementary identity paths in live mode (`DEMO_MODE=false`):

- **Bearer tokens** (`Authorization: Bearer <jwt>`) — `HS256` for tests/dev via
  `AUTH_JWT_SECRET`, or `RS256`/`ES256` OIDC tokens verified against a JWKS
  (inline `OIDC_JWKS_JSON` or discovery from `OIDC_ISSUER_URL`). This is the
  existing machine/client path and is unchanged.
- **Browser login** — set `OIDC_CLIENT_ID` alongside `OIDC_ISSUER_URL` to enable
  `/v1/auth/login` → IdP authorize → `/v1/auth/callback` → token exchange. The
  flow uses state + nonce + PKCE (S256), validates the `id_token` signature,
  issuer, audience (client id), expiry and nonce, then creates a server-side
  session. The browser receives only an opaque `HttpOnly; SameSite=Lax` cookie
  (`sancho_session`, `Secure` on https); no token, code, verifier or secret is
  returned in a response body or written to browser storage. `POST /v1/auth/logout`
  revokes the session server-side.

Routes:

| Method | Path | Behaviour |
| --- | --- | --- |
| GET | `/v1/auth/config` | Public discovery: `demoMode`, `loginEnabled`, `oidcEnabled`, `issuer`, `clientId`, `scopes`, `mfaRequired`, URLs. Never includes secrets. |
| GET | `/v1/auth/login` | Starts login and redirects to the IdP `authorization_endpoint` (503 when login is not configured, 502 when discovery fails). |
| GET | `/v1/auth/callback` | Validates state/code, exchanges the code with the server-side client secret + PKCE verifier, validates the `id_token`, sets the session cookie and redirects to `/?auth=complete`. `?format=json` returns metadata only (no tokens). |
| GET | `/v1/auth/session` | Returns `{authenticated, subjectId, organizationId, roles, expiresAtISO, mfa}` for the cookie session; 401 `session_expired` after the TTL or 401 `unauthenticated` without a session. |
| POST | `/v1/auth/logout` | Revokes the cookie session and clears the cookie (204). |

Session lifetime is `SANCHO_SESSION_TTL_SECONDS` (60–604800, default 3600).
Expired sessions are refused with `session_expired` on `/v1/auth/session` and
`unauthenticated` (reason `expired`) on tenant routes. An explicit bad
`Authorization` header always fails closed and never falls back to a cookie.

### Owner-only OIDC configuration

These are deployment/owner decisions; the repo ships no real IdP credentials:

- IdP realm/client (e.g. a clinic realm), client id and, for a confidential web
  client, `OIDC_CLIENT_SECRET`.
- Redirect URI registered at the IdP matching `OIDC_REDIRECT_URI` (defaults to
  `${WEB_ORIGIN}/v1/auth/callback`).
- Claim mappers for `OIDC_ORG_CLAIM` (default `organizationId`) and
  `OIDC_ROLES_CLAIM` (default `roles`, e.g. `realm_access.roles`) emitting only
  Sancho tenant roles; unknown IdP roles are dropped.
- `OIDC_AUDIENCE` for API access tokens, and `OIDC_SCOPES` (default
  `openid profile email`).
- Pin `OIDC_JWKS_JSON` or rely on `OIDC_ISSUER_URL` discovery; discovery is
  cached five minutes and refreshed on an unknown `kid`.
- IdP MFA/passkey policy. The API honours `amr` values `mfa`, `otp`, `totp`,
  `hwk`, `webauthn`, `swk` for step-up when `SANCHO_MFA_REQUIRED=true`.

## 2. MFA and step-up

Built-in MFA is TOTP (RFC 6238, HMAC-SHA1, 6 digits, 30 s step, ±1 window,
constant-time comparison, per-subject replay protection and failed-attempt
throttling) using Node's standard library — no new runtime dependency.

| Method | Path | Behaviour |
| --- | --- | --- |
| POST | `/v1/auth/mfa/enroll` | Authenticated. Starts enrollment; returns the base32 secret and `otpauth://` URI once. |
| POST | `/v1/auth/mfa/verify` | Authenticated. Confirms a pending enrollment with a current code. |
| POST | `/v1/auth/mfa/step-up` | Authenticated + enrolled. Exchanges a fresh code for a short-lived (5 min) step-up token bound to the exact subject and organization. |
| GET | `/v1/auth/mfa/status` | Authenticated. `{enabled, required}`. |

When `SANCHO_MFA_REQUIRED=true`, sensitive actions require either an MFA `amr`
claim from the IdP or a live `X-Step-Up-Token` header. Gated actions:
clinician approval, FHIR export, case delete, deletion-register mutations,
regulator bundle, and family grant revoke/revoke-all. Refusal is 403
`step_up_required`. Demo mode is never gated (synthetic tenant).

Honest limits:

- **WebAuthn/passkeys are not implemented in-repo** (no existing dependency was
  available and adding one was out of scope). Use IdP-side WebAuthn/passkeys and
  emit an accepted `amr` value (`hwk`/`webauthn`); the API honours it.
- Built-in TOTP enrollment, replay counters and step-up tokens are **in process
  memory only** in this build — they do not survive a restart and are not shared
  across replicas. Production deployments should either delegate MFA to the IdP
  or persist this seam; do not treat the in-memory store as durable.

## 3. RBAC role matrix

The pure policy lives in `packages/core/src/tenant.ts` and is documented for the
API in `apps/api/src/middleware/role-matrix.ts`. Roles: `patient`, `caregiver`,
`clinician`, `org_admin`, `support_readonly`, `regulator`, `developer`.

| Action | Allowed roles |
| --- | --- |
| `case_read` | patient, caregiver, clinician, org_admin, support_readonly |
| `case_write` | patient, caregiver, clinician, org_admin |
| `clinician_approval` | clinician, org_admin |
| `reminder_creation` | clinician, org_admin |
| `export` | patient, caregiver, clinician, org_admin, regulator |
| `delete` | patient, caregiver, clinician, org_admin |
| `audit_access` | clinician, org_admin, support_readonly, regulator, developer |
| `support_access` | none without a validated break-glass reason |

Route-level notes:

- Subject binding still applies to patient/caregiver/regulator callers; live
  `clinician`, `org_admin` and `support_readonly` keep tenant-wide case read
  (support_readonly is read-only at the action layer). `clinician`/`org_admin`
  retain tenant-wide queue access; writes remain action-gated.
- Family and shared-summary routes now enforce `case_read`/`case_write` through
  the same policy (mutations require `case_write`).
- Regulator trace/bundle are gated to `regulator` or `developer` (their
  `audit_access` role gate). `POST /v1/audit/events` (`mode_entered`) stays
  authenticated-only by design; client `trace_shown` is 410.
- `/v1/auth/*` MFA routes require an authenticated tenant context; login/config/
  callback/session/logout are public with the controls described above.

## 4. SMART on FHIR App Launch 2.x

`apps/api/src/smart/` implements the launch flow, granular v2 scopes and
refresh rotation. It is enabled by configuration; when unconfigured the
well-known and SMART routes are absent (404).

### Configuration (owner-supplied)

```ini
SMART_CLIENTS_JSON=[{"clientId":"ehr-app","redirectUris":["https://ehr.example/callback"],
  "scopes":["openid","fhirUser","launch","patient/*.rs","offline_access"],
  "confidential":true,"clientSecret":"…","organizationId":"org-a"}]
SMART_LAUNCH_CONTEXT_JSON={"launch-token-…":{"patient":"patient-1","encounter":"encounter-1",
  "fhirUser":"Practitioner/clinician-1","organizationId":"org-a"}}
SMART_ISSUER_URL=https://sancho.example          # public base URL for discovery endpoints
SMART_FHIR_BASE_URL=https://sancho.example/fhir  # expected `aud` / FHIR base
SMART_STANDALONE_PATIENT_ID=synthetic-patient-1  # default patient for standalone launch
```

Invalid JSON, insecure redirect URIs (https required except loopback), public
clients carrying secrets, confidential clients missing secrets, duplicate client
ids or malformed launch contexts fail closed at startup. Client secrets are
never stored in the config object, returned by discovery, or included in error
messages.

### Endpoints

| Method | Path | Behaviour |
| --- | --- | --- |
| GET | `/.well-known/smart-configuration` | SMART discovery (`issuer`, authorize/token/JWKS endpoints, scopes, capabilities `launch-ehr`, `launch-standalone`, `permission-v2`, `code_challenge_methods_supported:["S256"]`). |
| GET | `/.well-known/jwks.json` | Public ES256 signing key only (no private components). |
| GET | `/v1/smart/authorize` | Validates client, exact redirect URI, `response_type=code`, `aud`, scopes (client ceiling), launch context, and PKCE (S256 required for public clients). EHR launch: `launch` param + `launch` scope mapped to a configured context. Standalone: `launch/patient` scope selects the configured standalone patient. Redirects back with `code`+`state` or `error`+`state`. |
| POST | `/v1/smart/token` | `application/x-www-form-urlencoded`; `grant_type=authorization_code` (one-time code, redirect match, PKCE verifier, client secret/Basic for confidential clients) or `grant_type=refresh_token` (rotation, client-bound, narrowing-only scope). Returns `access_token` (ES256 JWT), `token_type`, `expires_in`, `scope`, and `refresh_token` when `offline_access`/`online_access` is granted. |
| GET | `/v1/smart/context` | Bearer SMART access token; returns launch context `{patient, encounter?, fhirUser?, organizationId?, scope, clientId, expiresAtISO}`. `fhirUser` appears only when the `fhirUser` scope was granted. |
| GET | `/v1/smart/fhir/Patient/:id` | Requires `patient/Patient.r` (or `patient/*.r`/`patient/*.rs`/legacy read) and patient context matching `:id`; 403 `insufficient_scope` otherwise. |
| GET | `/v1/smart/fhir/Patient` | Requires search permission (`s`, e.g. `patient/*.rs`); returns a synthetic searchset Bundle for the launch patient only. |

Scope parsing accepts granular SMART v2 scopes (`patient/<Resource>.<cruds>`,
`patient/*.rs`, `user/<Resource>.<perms>`, legacy `.read`/`.write`) plus
`openid`, `fhirUser`, `profile`, `email`, `launch`, `launch/patient`,
`launch/encounter`, `offline_access`, `online_access`. Requests require `openid`
and a launch scope; `fhirUser` must be paired with `openid`. Unknown, malformed,
duplicate-permission or client-exceeding scopes are refused (`invalid_scope`).

Honest limits:

- SMART state (auth codes, refresh tokens, access-token registry) is in process
  memory; the ES256 signing key is ephemeral per process. The FHIR Patient
  endpoints return synthetic resources derived from the launch context, not the
  full case store.
- SMART access tokens are validated only by the SMART service and never
  authenticate tenant API routes.
- No dynamic client registration endpoint is exposed; clients are registered by
  owner configuration.
- No certification/conformance claim is made; tests cover the listed flows and
  negative cases only.

## 5. Web session expiry UX and security checks

`apps/web/src/auth/` adds a live-only banner mounted in `AppShell`:

- Active session shows subject, MFA state, expiry clock and a 56px sign-out
  control; offline shows a polite status that the session stays active until the
  known expiry and saved work stays on the device.
- Expired sessions show an assertive `role="alert"` notice with a 56px sign-in
  link; offline expiry explicitly says saved work stays on the device and to sign
  in when back online. Nothing clears local data.
- No auth value is stored in `localStorage`/`sessionStorage`; the session is an
  HttpOnly cookie and the web module only reads metadata from `/v1/auth/session`.
- English and Hindi wording; `role="status"`/`role="alert"` and `aria-live`
  announcements; visible focus rings; `min-h-14` (56px) targets.

Security regression tests cover: CSRF/foreign-Origin refusal on auth and SMART
mutations, CORS allowlist including `X-Step-Up-Token`, invalid bearer + valid
cookie fail-closed, OIDC state/nonce/PKCE/id_token negative cases, session
expiry, MFA replay/binding/expiry/throttling, SMART token/scope/tenant negative
cases, and a source check that the web auth module has no storage/token writes.

## 6. Remaining owner items (not certification claims)

- Configure a real IdP realm/client, redirect URI, claim mappers and MFA policy;
  run a live smoke test against it.
- Choose durable storage for built-in TOTP/session/SMART state or rely on IdP
  MFA/sessions; the shipped in-memory stores are not multi-replica durable.
- Configure registered SMART clients, launch contexts, issuer/FHIR base URLs and
  the standalone patient policy; decide whether SMART should read the case store
  instead of synthetic Patient resources.
- Review session TTL, MFA-required scope and cookie `Secure`/SameSite posture for
  the deployment's TLS termination.
- No SOC2/ISO/CDSCO/ABDM/ONC certification is claimed or implied.
