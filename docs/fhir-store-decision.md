# FHIR store deployment — decision drafted, not executed (sancho-M6)

**Status: draft for Salik. No server is installed by this milestone, no
cloud account is created, and nothing in this note authorises spend.**
Evidence below was fetched on **2026-12-05** (web search against the
projects' own GitHub/Docker Hub/docs pages and dated snapshots); licences
were also read from the repositories' own LICENSE files for the gap
register on 2026-12-05 (`docs/GAP-REGISTER.md` §2). Re-check both before
adoption — a star count is not a licence, and a search snapshot is not a
pin.

## Integrate first (POLICY.md)

| Component | Decision | Why |
|---|---|---|
| FHIR resource store (storage, search, versioning) | **Integrate** a maintained FHIR R4 server behind the `FhirStore` port | Commodity at hospital scale; building a FHIR server would be rebuilding one. GAP-REGISTER R2 verdict: integrate. |
| FHIR REST client | **Adapt** — thin platform-`fetch` skeleton in `apps/api/src/providers/fhir-store.ts` | The port must stay server-agnostic until this decision lands; a vendor SDK (`@medplum/core`) is an adoption step *after* the server choice, not before. |
| FHIR validation | **Integrate** the official HL7 validator wrapper already wired in `scripts/validate-fhir.mjs` (`FHIR_VALIDATOR_URL`), plus the offline structural checks in `packages/core/src/fhir.ts` | The maintained validator exists; we do not write a conformance validator. |
| Sancho → FHIR mapping, provenance/versioning rules, consent-by-reference | **Build** | The differentiator: pack review-state preservation, consent artefact bound by id + digest only, deterministic escalation artifacts. Ships in `packages/core/src/fhir/`. |

No new npm dependency was added in M6, so there is no `docs/licences.md`
row to add. If/when a server SDK is adopted, it gets a pinned version and
a licence row in the same commit (POLICY.md enforcement).

## Candidates (evidence fetched 2026-12-05)

### Medplum — recommended first candidate for the pilot

- **Licence:** Apache-2.0 (GitHub repository `medplum/medplum` LICENSE;
  medplum.com states the core technology is Apache-2.0 open source).
  Safe under POLICY.md for our Apache-2.0 distribution.
- **Maintenance:** actively releasing — v5.2.18 published 2026-11-20
  (dated snapshot, 2026-12-05 fetch); hundreds of releases, commits
  ongoing. Comfortably within POLICY.md's ~6-month maintenance bar.
- **Fit:** TypeScript monorepo — the same stack as Sancho (Node). The
  server implements FHIR R4 (4.0.1) per its Docker Hub image description.
  Ship-ready client SDKs exist (`@medplum/core`, generated FHIR types),
  so post-decision we could swap the fetch skeleton for the SDK behind
  the same port without changing mapping code.
- **Ops cost:** self-hosting needs **PostgreSQL (13+) plus a
  Redis-compatible store (Valkey recommended / Redis 7+)** for cache and
  job queues (Medplum docs, "Run the Stack", fetched 2026-12-05); the
  official Docker Compose file bundles valkey + postgres + server + app.
  That is three cooperating services on a clinic box whose minimum spec
  is not yet fixed — a real cost to price in.
- **Watch-outs:** vendor guidance (secondary sources, 2026-12-05) puts
  self-hosting at scale behind skilled SRE; terminology (UMLS) is
  hosted-only in their managed offering, so coded terminology for a
  self-hosted pilot still needs our own licence route (R3).

### HAPI FHIR — credible alternative; already our validator lineage

- **Licence:** Apache-2.0 (GitHub `hapifhir/hapi-fhir` and
  `hapifhir/org.hl7.fhir.core`, both read 2026-12-05). Safe under
  POLICY.md.
- **Maintenance:** actively releasing — 8.12.x line published
  September 2026 (dated snapshot, 2026-12-05 fetch); the core validator
  library (`org.hl7.fhir.core`) is what the validator-wrapper in our
  tree already runs. Commercial support exists (Smile CDR).
- **Fit:** Java/JPA server (Spring Boot starter, Docker image
  `hapiproject/hapi`) with PostgreSQL; H2 for throwaway local use.
  Strong conformance tooling and the reference validator — valuable if
  a hospital already runs HAPI/Smile, or if conformance certification
  evidence matters more than stack uniformity.
- **Ops cost:** a JVM service joins the clinic box (new runtime,
  separate upgrade/config surface — `application.yaml`), where Medplum
  keeps us in the Node stack we already operate. Both need PostgreSQL;
  Medplum additionally needs Redis/Valkey.

### Others considered and not shortlisted now

- **Microsoft FHIR Server / Blaze / Aidbox:** noted in community
  comparisons (fetched 2026-12-05), but no
  stack or India-pilot advantage over the two above; Aidbox is
  commercial. Revisit only if a hospital partner standardises on one.
- **Building a store on Postgres ourselves:** rejected — commodity
  (search indexing, versioning, transaction semantics) and explicitly
  against R2's "integrate" verdict.

## Draft decision (for Salik to confirm or overturn)

1. **Pilot candidate: Medplum (Apache-2.0), self-hosted via its Docker
   Compose stack** on the clinic box, behind the existing `FhirStore`
   port, with the fetch skeleton replaced by `@medplum/core` only after
   a pinned-version + licence-row commit.
2. **HAPI FHIR remains the fallback** if conformance evidence or a
   partner's existing Smile/HAPI estate outweighs stack uniformity; the
   validator wrapper stays HAPI-based either way.
3. Nothing is installed, purchased or deployed until the blockers below
   have owners and dates. This note is the evidence record for that
   decision, not the decision's execution.

## Blockers (named, with owners to assign)

1. **Hosting choice on the clinic box** — can the box run PostgreSQL +
   Valkey + server within its power/spec budget, offline? UNKNOWN until
   the M2 clinic-box spec is priced against Medplum's stack. Owner:
   Salik / infra.
2. **Terminology licensing (GAP-REGISTER R3)** — LOINC is free of charge
   under its own licence (attribution, no relicensing); SNOMED CT needs
   an affiliate/member licence administered in India through the NRC;
   ICD under WHO terms. Until signed, generated resources keep display
   terms marked `pending-licence` and emit no SNOMED/LOINC codes.
   `[verify each licence at signing]`
3. **ABDM HIP readiness (ladder M1–M4)** — a HIP-side store is necessary
   but not sufficient: M2 sharing needs an HFR facility ID held by a
   person with an HPR role 2/3 facility-manager ID
   (`docs/ABDM-CORRECTION.md`). Certification/fees remain UNKNOWN; do
   not estimate.
4. **Data residency & retention (R14/R25)** — in-country hosting and the
   retention/erasure schedule are contractual decisions before they are
   deployment settings.
5. **Full FHIR validation run** — point `FHIR_VALIDATOR_URL` at a
   validator-wrapper container for the M6 mapping output once a server
   (or just the validator) is approved to run; until then validation is
   structural-only and labelled follow-on in `docs/fhir-mapping.md`.

## What M6 deliberately did not do

No FHIR server installed, no container pulled, no cloud account, no
spend, no external call. The HTTP adapter's contract tests run against
a local fake fetch handler (`apps/api/test/fhir-store.test.ts`); the
in-memory store carries the offline/demo path. Deployment evidence is
recorded here so the decision can be executed without re-litigating it.
