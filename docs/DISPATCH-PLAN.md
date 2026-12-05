# Dispatch plan

Status: 5 December 2026. Four workers, two to start first. **None was launched in this shift.** The reason is in §4, and it is a conflict rule, not a preference.

Every brief below follows `factory/POLICY.md`: integrate before building, one writer per worktree, verification on `dirgha-server`, local commit only. No worker may push, deploy, publish, install a package at runtime, or call a live model.

---

## W1 — `SANCHO-FHIR-M1`: make "FHIR R4" a verified claim

**Scope.** Put the official HAPI FHIR validator in CI and make it gate the bundle. Build the first real integration test: generate a bundle, post it to an OpenMRS/Bahmni FHIR2 endpoint in a container, read it back, assert the clinical facts survive the round trip. Extend the bundle to carry the receipt as a `Provenance` extension, and document the mapping in `docs/fhir-mapping.md`.

**Why first.** The current check is structural (`scripts/validate-fhir.mjs`), so "FHIR R4 export" is a shape claim, not a conformance claim. A hospital's first technical question is whether the record actually lands. This is also the cheapest credibility win: one container, one adapter, one test.

**Allowed paths.** `packages/core/src/fhir.ts`, `packages/core/src/fhir/**`, `scripts/validate-fhir.mjs`, `tests/fhir/**`, `docs/fhir-mapping.md`, `.github/workflows/` and `.gitea/workflows/` (Gitea push only; GitHub needs the `workflow` scope and Salik's approval), `package.json` only to add the validator script, `docs/licences.md` + `THIRD_PARTY_NOTICES.md` for any new dev dependency.

**Non-goals.** No FHIR store (that is R2 and needs a buyer). No new clinical resources beyond `Provenance` and mapping. No terminology server.

**Acceptance on `dirgha-server`.**

```
docker run --rm -v "$PWD/fixtures/fhir:/data" \
  hapifhir/org.hl7.fhir.validator-wrapper@sha256:<pinned> \
  -version 4.0 -ig /data -output /data/report.json
npm run typecheck
npm test -- --run tests/fhir
```

Pass = validator exit 0 on three fixtures (normal, red-flag, emergency-refusal) **and** the import test asserts the round trip. If the container cannot run offline, the worker says so and names the alternative; it does not silently skip.

**Evidence.** Validator report JSON committed under `tests/results/`, test output, the exact image digest.

---

## W2 — `SANCHO-IDENTITY-M1`: clinician identity, bound to the signature

**Scope.** Put Keycloak (Apache-2.0) in front of the API for OIDC login. Add the organisation -> facility -> clinician model, and bind an approval receipt's `actor.id` to the authenticated clinician, not to a caller-supplied string. Add a relationship check (OpenFGA or a small server-side table if the graph is trivial) so a clinician can only open cases in their facility. Keep the tenant header path working for demo mode.

**Why first.** Every P0 in the gap register inherits from identity. Without it, a signature proves "someone with a key", not "Dr X at facility Y". A pilot cannot start on a tenant header.

**Allowed paths.** `apps/api/src/middleware/auth.ts`, `apps/api/src/identity/**`, `apps/api/src/governance/approval-signature.ts`, `apps/api/src/routes/cases.ts` (auth wiring only), `infra/keycloak/**`, `docker-compose.yml`, `.env.example`, `apps/api/test/**`, `docs/licences.md`, `THIRD_PARTY_NOTICES.md`.

**Non-goals.** No patient login (patients stay pseudonymous). No SSO with a hospital IdP yet; that is a SAML adapter after the first site. No UI redesign.

**Acceptance on `dirgha-server`.**

```
docker compose -f infra/keycloak/docker-compose.yml up -d --wait
npm run typecheck
npm test -w apps/api
node scripts/demo-approval-refusal.mjs
```

Pass = an approval signed by clinician A is refused on a case owned by clinician B; an approval with a mismatched `actor.id` is refused; demo mode still boots with no `.env`.

**Evidence.** Test output, the refusal transcript, the Keycloak realm export (no secrets).

---

## W3 — `SANCHO-TELEHEALTH-M1`: consent before recording, receipt per call

**Scope.** Turn the voice scaffolding into a call path a clinic can defend. Add an explicit, recorded consent step before egress starts; store the consent artefact with the case; emit a receipt for call start, consent change and call end. Add a TURN configuration and a bandwidth ladder (audio-only fallback), and prove the Pipecat lane fails closed when the gate is unreachable.

**Why third.** The lane exists and O36 is actively working in the voice area. Starting a second writer there now would collide. After O36 lands, this becomes the next safe increment.

**Allowed paths.** `infra/voice/**`, `apps/api/src/routes/voice.ts`, `apps/web/src/consult/**`, `apps/web/src/consent/**`, `packages/core/src/api-contracts.ts` (voice contracts only), `apps/api/test/**`, `apps/web/test/**`, `docs/licences.md`, `THIRD_PARTY_NOTICES.md`.

**Non-goals.** No SIP provider purchase (needs spend approval). No new voice framework. No model change.

**Acceptance on `dirgha-server`.**

```
docker compose -f infra/voice/docker-compose.yml up -d --wait
npm run typecheck
npm test -w apps/api
npm test -w apps/web
pytest infra/voice/agent/tests -q
```

Pass = recording cannot start without a consent artefact; the artefact is retrievable with the case; a gate outage produces a refused call, not an open one.

---

## W4 — `SANCHO-ADMIN-M1`: a clinic can onboard itself

**Scope.** Build the admin/ops console: facilities, staff and roles, consent defaults, retention policy, audit export, device and store status. Every destructive action (disable a clinician, delete a record, change retention) emits a receipt and is reversible where the law allows. This is R18 plus the visible half of R12 and R14.

**Why fourth.** It depends on W2's identity model and on a retention decision that is counsel-owned. Starting it first would build screens over undefined semantics.

**Allowed paths.** `apps/web/src/admin/**`, `apps/web/src/routes/**` (admin route only), `apps/api/src/routes/admin.ts`, `apps/api/src/identity/**` (read-only use), `apps/web/test/**`, `apps/api/test/**`, `docs/admin-runbook.md`.

**Non-goals.** No billing. No cross-tenant analytics. No deletion of clinical records without a legal-hold check.

**Acceptance on `dirgha-server`.**

```
npm run typecheck
npm test -w apps/api
npm test -w apps/web
npm run e2e -- --grep admin
```

Pass = a facility admin can add a clinician, the clinician can log in, a retention change is recorded with a receipt, and the audit export verifies offline.

---

## 2. Which two start first

**W1 (FHIR) and W2 (identity).** They are independent, they touch disjoint paths, and each closes a question that currently makes a pilot conversation stall:

- identity is the P0 that everything else inherits from;
- FHIR conformance is the claim a hospital's technical team checks in the first hour.

W3 waits for O36 to exit the voice worktree. W4 waits for W2 and for counsel's retention position. Neither wait is a reason to start them early.

## 3. Launch mechanics

For each worker, the captain creates a **new** worktree from `sancho/main`, confirms no other session is writing there, writes a brief with the allowed paths and acceptance command above, and launches:

```powershell
factory\launch.ps1 -Workdir D:\Programs\Capy\workspace\worktrees\sancho-<worker> -Brief factory\briefs\<worker>.md
```

Hard rules: one writer per worktree; never two writers on the same files; no worker touches `dirgha-ml-code-version` or the pilot branches; every worker runs its acceptance command on `dirgha-server`; local commit only.

## 4. Why nothing was launched this shift

The captain brief permits at most two launches, but it also forbids two writers in one worktree. The only product worktree, `sancho-enterprise-voice`, is occupied by the O36 finale worker on `feat/import-voice-lane` with uncommitted changes. Launching a second writer there would overwrite live work; launching elsewhere requires a new worktree per worker, which is the next shift's first action, not a side effect of writing this plan.

Creating four worktrees and two live workers would also exceed the shift's actual job: produce a consistent plan, commit it, and report. The dispatch is ready to execute; it is not executed.

## 5. Budgets and circuit breakers

Each worker: max 40 turns, max 90 minutes wall time, zero spend, zero installs, zero live model calls. A worker that hits a credential, a missing binary, or an ambiguous clinical decision parks the item with the exact reason and stops. It does not retry-loop, and it does not weaken an acceptance command to get green.
