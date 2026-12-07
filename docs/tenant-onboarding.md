# Tenant onboarding runbook

How a new organisation (clinic / programme) gets from zero to a working,
isolated Sancho tenant. Grounded in `apps/api/src/middleware/tenant.ts`,
`apps/api/src/app.ts`, and the tenant tests (`apps/api/test/tenant-persistence.test.ts`,
`apps/api/test/cases.test.ts`).

## Choose the mode first

| Mode | Tenant context | Use for |
|---|---|---|
| Demo (`DEMO_MODE=true`) | Single synthetic tenant (`DEMO_TENANT_CONTEXT`) | Local evaluation, fixtures, rehearsals. Never real patients. |
| Live JWT (default production path) | Verified JWT claims → `TenantContext` | Real deployments with an identity provider |
| SCIM provisioning | Directory-backed users via `/v1/scim/v2` (+ `/scim/v2` mirror), `org_admin` gated | Organisations with an IdP directory to sync from |

In live mode the server accepts **only verified JWT claims** — raw tenant
headers are never trusted (`readTenantContext`). Claims mapping:
`organizationId` → organisation, `sub` → subject, `roles` → tenant roles
(from `@sancho/core` `TenantRole`). `TODO-verify`: exact claim names your
IdP emits vs. `verifyBearerJwt` expectations in `apps/api/src/middleware/auth.ts`
— confirm against your IdP before go-live, do not assume.

## Steps

1. **Pick the case store.** Memory (ephemeral, demo only), JSON file,
   SQLite, or Postgres RLS via an embedder-supplied pool. The standalone
   server build fails closed if `CASE_STORE=postgres` is selected without
   a pool — embedders supply it through `AppDeps` (see `server.ts`).
2. **Configure auth.** Set the JWT secret/issuer in server config
   (`apps/api/src/config.ts`); pin receipt signing
   (`RECEIPT_SIGNING_PRIVATE_KEY_PEM`) or accept the explicitly-logged
   ephemeral key (receipts still verify, identity does not survive
   restart).
3. **Provision the organisation and users.** Either issue JWTs from your
   IdP with the claims above, or enable the SCIM directory
   (`scimDirectory`/`scimListener` in embedder deps) and provision users
   with an `org_admin` caller — SCIM routes fail closed cross-tenant and
   without the `org_admin` role (`requireTenantAdmin`).
4. **Pin clinician approval keys.** Set `CLINICIAN_TRUSTED_KEYS` (JSON
   array of Ed25519 public keys). When configured, approvals must carry a
   valid signature over the exact payload or fail closed with 403
   (Rule 14). Honest limitation: the pin list is currently app-level, not
   per-tenant — per-tenant pinning is a post-freeze item.
5. **Verify isolation before go-live (required):**
   - Create a case as tenant/org A; confirm tenant/org B token cannot
     read, approve, or fetch the receipt/FHIR for it (pattern:
     `tenant-persistence.test.ts`, cross-tenant cases in `cases.test.ts`).
   - Confirm unauthenticated case/provider calls fail in live mode.
   - Confirm `GET /v1/capabilities` reports the providers/languages you
     expect, and `GET /v1/openapi.json` matches deployed routes.
6. **Record the deployment config** (provider ids, store type, pathway
   config digest) — this object is what TwinSight certification binds to
   (`docs/certification.md`). Any change to it triggers re-certification.

## Rollback / offboarding

Cases are exportable per case as FHIR R4 (`GET /v1/cases/{id}/fhir`,
clinician bearer required) and as JSON via the store you chose.
Offboarding = export, then delete tenant data from the store and revoke
its JWT issuer/client. No patient data may be moved between tenants.
