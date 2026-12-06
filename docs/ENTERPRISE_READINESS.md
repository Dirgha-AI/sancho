# Enterprise Readiness & Security Controls

Sancho separates core safety, identity provisioning, data encryption at rest, tenant isolation, and tamper-evident auditability behind explicit fail-closed boundaries. This document distinguishes controls verified directly in code/CI from customer deployment configuration.

---

## Control Matrix

| Control Area | Implemented in Repository | Deployment Prerequisite |
| :--- | :--- | :--- |
| **Tenant RBAC & Auth** | Bearer token verification (`Apps/api` middleware), tenant-scoped `case_read` / `case_write` / `case_approve` / `org_admin` claims | Connect clinic IdP public keys/JWKS |
| **SCIM 2.0 Provisioning** | `/v1/scim/v2/Users` & `/scim/v2/Users` (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) gated strictly to `org_admin` bearer claims (`apps/api/src/routes/scim.ts`) | Configure enterprise IdP (Okta, Entra ID, Google Workspace) provisioning target |
| **Customer-Managed Keys (CMEK)** | Envelope helper `CmekManager` (`AppDeps.kms` / `AppDeps.cmek` + `cmekKeyId`) and fail-closed startup guard when `SANCHO_CMEK_ENABLED=true` (`apps/api/src/index.ts`, `packages/governance/src/cmek.ts`) | Wire production Cloud KMS / HSM provider adapter |
| **PostgreSQL Row-Level Security (RLS)** | `PostgresRlsCaseStore` & tenant session DDL selecting isolated case/receipt records (`AppDeps.postgresPool`) with fail-closed startup guard on `CASE_STORE=postgres` | Provision managed Postgres instance and apply repository migrations |
| **Cryptographic Clinician Sign-off** | `POST /v1/cases/:id/approve` enforces pinned `trustedPublicKeys` (`403` fail-closed otherwise), seals 7-field BLAKE3 + Ed25519 `SignedReceipt` across all store backends, exposed at `GET /v1/cases/:id/receipt` | Inject clinic-issued clinician Ed25519 public keys via `CLINICIAN_TRUSTED_KEYS` and hardware-backed signing keys |
| **Structured Identifier Redaction (DPDP)** | Deterministic Aadhaar, PAN, phone, and e-mail scrubbing (`packages/governance/src/redact.ts` + Python twin `redact.py`) before downstream logging | Legal review & optional NER/gazetteer extension for unstructured names/addresses |
| **Clinical Safety Boundary** | Synchronous zero-I/O red-flag triage (`@sancho/core` & `safety.py`), fail-closed `unclear` state on unreviewed packs, schema rejection of diagnosis/assessment/plan keys | Native-speaker clinician sign-off to promote phrase packs beyond `machine_draft` |
| **HL7 FHIR R4 Interoperability** | Deterministic `DocumentReference` + composition bundle export (`packages/core/src/fhir.ts`, Python `fhir.py`); `MedicationRequest` gated on clinician approval events | Validate against facility EHR / ABDM sandbox profile with external HAPI validator |

---

## Startup Fail-Closed Guarantees

When running the standalone gateway (`apps/api/src/index.ts`):
- `CASE_STORE=postgres` fails immediately on boot if Postgres connection dependencies are unconfigured—preventing accidental fallback to an in-memory store.
- `SANCHO_CMEK_ENABLED=true` fails immediately on boot if KMS wrapping dependencies are unconfigured—preventing unencrypted persistence when CMEK is mandated.
- `POST /v1/cases/:id/approve` refuses unsigned or unrecognized-key payloads whenever `CLINICIAN_TRUSTED_KEYS` is enabled.

---

## Audit & Supply Chain Hygiene

- **License & Notice Governance:** `npm run licences` and `npm run notices -- --check` validate Apache-2.0 compatible dependency manifests (`39` checked packages).
- **Security Scan & Size Budget:** `npm run security-audit` scans tracked source files for unsafe patterns/leaked secrets; `npm run size` enforces `< 200 KiB` initial-route gzip budget for clinic PWA delivery over low-bandwidth connections.
