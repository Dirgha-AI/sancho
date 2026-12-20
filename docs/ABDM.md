# ABDM M1 adapter skeleton + NRCeS FHIR validation (R5)

> The M2-M4 adapter, consent gate, idempotency/replay layer and sandbox harness
> are documented in [ABDM-ADAPTER.md](ABDM-ADAPTER.md). This page covers the M1
> identity/registry transport and FHIR validation.

Status: **skeleton only, config-gated, not wired into any route or UI, no live
sandbox calls made by tests or CI.** This page records what exists, what the
owner must supply, what is deliberately not implemented, and the exact FHIR
validator command (including the result of actually running it once).

## Sources read (2026-12-13)

- NRCeS FHIR Implementation Guide for ABDM, v6.5.0 (FHIR R4):
  <https://nrces.in/ndhm/> — profiles list, and the downloads page
  <https://nrces.in/ndhm/fhir/r4/downloads.html> (package `ndhm.in#6.5.0` as
  `package.tgz`, examples, definitions).
- NHA developer portal <https://docs.abdm.gov.in> (HIE-CM v3):
  - sandbox credentials page (client ID/secret issued after Health Tech
    Committee approval via <https://sbxai.abdm.gov.in>; gateway
    `https://dev.abdm.gov.in` with header `X-CM-ID: sbx`; ABHA service
    `https://abhasbx.abdm.gov.in/abha/api/v3/`),
  - M1 Identity milestone + M1 API reference and its official Postman
    collection (`hiecm-m1.postman_collection.json`, 120 requests),
  - M4 Registry Integration (NHPR sandbox base
    `https://apihspsbx.abdm.gov.in/v4/int/`, bearer token) and its Postman
    collection (`hiecm-m4.postman_collection.json`, 87 requests),
  - environment file `hiecm-sandbox.postman_environment.json` (sandbox base
    URLs above; all credential values empty).

## Adapter: `apps/api/src/abdm/abdm-adapter.ts`

A transport skeleton with injected `fetch` (tests use fixtures; no test makes
a live call):

| Operation | Call (sandbox) | Returns |
| --- | --- | --- |
| Gateway session (internal) | `POST /api/hiecm/gateway/v3/sessions` on the gateway base, headers `REQUEST-ID`, `TIMESTAMP`, `X-CM-ID`, body `{clientId, clientSecret, grantType: "client_credentials"}` | Bearer token, cached until 30s before stated expiry; never returned to callers |
| `createAbhaByAadhaarOtp` | `POST /abha/api/v3/enrollment/enrol/byAadhaar` | `{abhaNumber?, isNew?}` identifiers only |
| `verifyAbhaOtp` | `POST /abha/api/v3/profile/login/verify` | `{ok, txnId?, accountCount}` — tokens and account details are never returned |
| `lookupProfessionalByHprId` | `GET /v1/search/searchByHprId/:hprId` (NHPR base) | `{found}` only — registry PII is never parsed |
| `lookupFacilityByFacilityId` | `POST /FacilityManagement/v1.5/facility/search` (NHPR base), body `{facilityId, page: 1, resultsPerPage: 1}` | `{found}` only |

Fail-closed rules:

- Without `ABDM_CLIENT_ID` + `ABDM_CLIENT_SECRET` (whitespace-only counts as
  missing) and without an injected access-token provider, every operation
  throws `AbdmUnconfiguredError` naming the missing env vars — before any
  fetch. An embedder may instead inject `getAccessToken` (owner-managed
  token lifecycle), which replaces the session call entirely.
- Blank inputs are rejected (`AbdmValidationError`, field name only) before
  any fetch, including the session call.
- HTTP errors carry only status + operation; transport errors discard the
  underlying message; protocol errors carry a reason enum. Secrets, tokens,
  OTP values, mobile numbers, HPIDs and response bodies never appear in
  results or error messages (asserted in `apps/api/test/abdm-adapter.test.ts`).
- Base-URL overrides must be https (loopback http allowed for local stubs),
  with no credentials/query/fragment — enforced both in `loadConfig`
  (`ConfigError`) and in `resolveAbdmConfig` (`AbdmConfigError`).
  `ApiConfig` records only `abdmClientIdPresent` / `abdmClientSecretPresent`
  booleans; credential values are never stored there.

### Owner-supplied environment (server-only; never `VITE_*`, never committed)

| Env | Default |
| --- | --- |
| `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET` | *(none — issued by the sandbox)* |
| `ABDM_GATEWAY_URL` | `https://dev.abdm.gov.in` |
| `ABDM_ABHA_URL` | `https://abhasbx.abdm.gov.in` |
| `ABDM_HPR_URL` | `https://apihspsbx.abdm.gov.in/v4/int` |
| `ABDM_CM_ID` | `sbx` |

See the ABDM section in `.env.example`. The live systemd env
(`/etc/sancho/sancho.env`) intentionally does **not** set these yet.

### Deliberately not implemented (required before any live sandbox use)

1. **OTP-request steps** before create/verify (`/v3/enrollment/request/otp`,
   `/v3/profile/login/request/otp`) — the caller owns the journey and supplies
   `txnId` + already-encrypted values.
2. **RSA encryption** of Aadhaar/mobile/OTP with the ABDM public certificate
   (`GET /v3/profile/public-certificate`). This module must never receive raw
   Aadhaar numbers or raw OTPs.
3. **ABHA consent screen** (the verbatim T&Cs + recorded agreement; the
   `consent` block defaults `abha-enrollment` / `1.4` per the portal).
4. **Address suggestions/claiming** and the **`login/verify/user`** X-token
   selection step after verify.
5. **Callbacks** (M2/M3 are callback-driven; a publicly reachable callback
   URL must be registered against the sandbox client) and all **M2/M3/M4**
   flows (care-context linking, consent, data exchange, HFR/HPR onboarding
   writes, bridge registration).
6. **Token refresh strategy** beyond re-requesting a session token at expiry
   (the session response also carries a refresh token; production wiring
   should follow the portal's session guidance).
7. Any **route/UI wiring** in Sancho, and any handling/storage of ABHA
   numbers beyond returning them to the (future) caller.

## FHIR validation against NRCeS profiles

See [FHIR.md](FHIR.md) for the R4 resource builders, profile-shaped bundles,
IPS summary, R5 adapt path, offline validator and code-system licence register.
The profile-shaped/IPS/R5 bundles added later have **not** been run through the
external HL7 validator; no NRCeS or IPS conformance is claimed for them.

### What runs in CI today

- Offline structural check: `validateFhirR4Bundle` in `packages/core`
  (unit-tested, part of `npm run gates` via `npm test`). It now also flags
  the base-R4 shapes the HL7 validator rejects: `Bundle.total` on a document
  bundle, non-UUID `urn:uuid:` fullUrls, `DocumentReference.content` without
  an `attachment`, malformed `Provenance.entity` role/what, and extensions
  on `Observation.note`.
- `npm run check-fhir` (`scripts/check-fhir.mjs`): builds three synthetic
  bundles (base, clinician-approved medication, English-only transcript),
  runs the structural check on each, and — when `FHIR_VALIDATOR_JAR` is set —
  validates all three with the HL7 jar (see below). CI runs it in structural
  mode only; the jar is not downloaded in CI.
- `scripts/validate-fhir.mjs` (manual): structural check always;
  `FHIR_VALIDATOR_URL` optionally posts the synthetic bundle to a local
  HAPI validator wrapper (base R4 only). It can now also write the bundle:
  `FHIR_BUNDLE_OUT=/path/bundle.json node scripts/validate-fhir.mjs`.

### Why the HL7 validator is not a CI gate (yet)

The validator is not an offline npm package in this tree (checked
2026-12-13: no FHIR validator dependency in any `package.json`). The
official tool is a ~197 MB Java jar downloaded from HL7's GitHub releases,
which needs Java and, on first run, downloads FHIR packages/terminology
into `~/.fhir/packages`. That does not fit the current network-isolated
gate set, so per the R5 brief the exact command is documented here instead.

### Exact validator command (verified 2026-12-13)

```bash
# 1. Build the synthetic bundles (no real data). Either the single-bundle
#    script, or the three-bundle set with the structural check:
npm run build -w packages/core   # if packages/core/dist is stale
FHIR_BUNDLE_OUT=/tmp/sancho-bundle.json node scripts/validate-fhir.mjs
# or: FHIR_VALIDATOR_JAR=/path/validator_cli.jar npm run check-fhir
#     (validates the whole set in one jar invocation; steps 2-3 then apply
#     to any single bundle file it writes)

# 2. Download the official validator jar (HL7 GitHub releases):
curl -fsSL https://github.com/hapifhir/org.hl7.fhir.core/releases/latest/download/validator_cli.jar -o validator_cli.jar
sha256sum validator_cli.jar   # 2026-12-13 build: ffbde7e60e6a949a0bc6f73461732f06f47fad96e2df13bd95094c83e5143e37 (validator 7.0.10)

# 3. Validate against the NRCeS ABDM IG, ndhm.in#6.5.0:
java -jar validator_cli.jar /tmp/sancho-bundle.json -version 4.0.1 -ig ndhm.in#6.5.0
```

Fully-offline variant (first run of the form above fetches the IG and
terminology packages into `~/.fhir/packages`): download `package.tgz` from
<https://nrces.in/ndhm/fhir/r4/downloads.html> and pass the file instead:

```bash
java -jar validator_cli.jar /tmp/sancho-bundle.json -version 4.0.1 -ig /path/to/ndhm-package.tgz
```

### Result of the verification run (2026-12-14, synthetic bundle set)

Superseding the 2026-12-13 run (22 errors, 8 warnings on one bundle), the
builder defects are fixed in `packages/core/src/fhir.ts` and mirrored in
the Python twin (`services/dirgha-crew/dirgha_crew/fhir.py`):

- `DocumentReference.content[].attachment{contentType,language,data,title}`.
- `Provenance.entity[].role` is a provenance-entity-role code string
  (`derivation`/`source`) and `entity[].what` is a single Reference;
  `agent[].type` carries a `provenance-participant-type` coding
  (`assembler` unless the stage itself is a participant-type code, original
  stage preserved as `text`).
- No `Bundle.total` on document bundles (invariant `bdl-1`).
- `fullUrl`/reference `urn:uuid:` values are valid lowercase UUIDs derived
  deterministically per resource kind from the embedded case/fact/
  prescription UUID (the Patient keeps the case UUID unchanged).
- The undefined `urn:sancho:annotation-language` extension on
  `Observation.note` is dropped (R4 Annotation has no language element);
  the evidence language is carried by the DocumentReference attachment.

`FHIR_VALIDATOR_JAR=validator_cli.jar npm run check-fhir` (validator
7.0.10, `-version 4.0.1 -ig ndhm.in#6.5.0`, 2026-12-14) now reports, per
synthetic bundle: base **0 errors, 7 warnings**; approved-medication
**0 errors, 8 warnings**; English-only **0 errors, 4 warnings** (19 warnings
total). A bundle built by the Python twin also validates at 0 errors.
The remaining warnings are best-practice only: missing narrative (`dom-6`)
on DomainResources, the Observation performer recommendation, and the
undefined `urn:sancho:reported-fact` coding system.

This is **base FHIR R4 validation with the NRCeS IG loaded**, not NRCeS
conformance: the bundles carry no `meta.profile`, so no NRCeS profile was
applied (validator output says "validating against Base FHIR Standard").
Mapping the Composition to an NRCeS profile (e.g. `OPConsultRecord` /
`DocumentBundle` with the profile's type coding) remains follow-up work.
Do not claim NRCeS conformance for Sancho bundles yet.

## Next steps for the owner

1. Obtain sandbox client ID/secret (`https://sbxai.abdm.gov.in`) and, when
   ready, set the `ABDM_*` env vars in the server env file only.
2. Map the Composition to an NRCeS profile (above) — base R4 now validates
   at 0 errors, profile conformance is not yet claimed.
3. Plan the OTP/RSA/consent journey (steps 1–4 above) as its own item; only
   then wire routes/UI behind existing consent + auth gates.
