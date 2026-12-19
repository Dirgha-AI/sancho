# CDS Hooks, explainable rules and audit interoperability

This document describes the SA11 surface: CDS Hooks discovery and card
endpoints, the explainable rule schema with derivation graphs and
fingerprints, the clinician override log, and FHIR R4 audit export.

The bundled rules are **machine drafts** and carry no clinical-validation
claim. They encode the existing fail-closed red-flag screen and medication
order guardrails; a clinician decides. Rules decide urgency, the model
drafts, the clinician decides. Nothing here diagnoses, prescribes or
recommends a dose.

## Endpoints

All endpoints require a verified tenant context in live mode
(`Authorization: Bearer <token>`), or the synthetic demo tenant in demo mode.
Missing/invalid tokens answer the generic 401 `unauthenticated`.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/v1/cds-services` | tenant | CDS Hooks discovery document |
| `POST` | `/v1/cds-services/patient-view` | tenant + case read | red-flag rule cards for a stored case |
| `POST` | `/v1/cds-services/order-select` | tenant + case read | medication order safety cards |
| `POST` | `/v1/cds/overrides` | tenant + `clinician_approval` | record a clinician override |
| `GET` | `/v1/cds/overrides` | tenant + `audit_access` | list overrides (optional `?caseId=`) |
| `GET` | `/v1/audit/export` | tenant + `audit_access` | FHIR R4 AuditEvent + Provenance bundle |

### Discovery

`GET /v1/cds-services` returns two services:

```json
{
  "services": [
    {
      "id": "patient-view",
      "hook": "patient-view",
      "title": "Sancho red-flag screen",
      "description": "Deterministic red-flag screening cards with explainable rule traces and citations."
    },
    {
      "id": "order-select",
      "hook": "order-select",
      "title": "Sancho medication order safety",
      "description": "Deterministic medication order safety cards with explainable rule traces and citations."
    }
  ]
}
```

### patient-view

`POST /v1/cds-services/patient-view` accepts a CDS Hooks v2-style request:

```json
{
  "hook": "patient-view",
  "hookInstance": "00000000-0000-4000-8000-000000000000",
  "context": { "patientId": "<sancho-case-uuid>" }
}
```

`context.patientId` is the Sancho case UUID. The route loads the case inside
the caller's tenant (subject binding applies in live mode), recomputes the
deterministic red-flag screen from the stored answers/transcript with the
bundled pack, and evaluates the patient-view rules. Optional standard request
fields (`fhirServer`, `fhirAuthorization`, `user`, `prefetch`, extra context
fields `userId`/`encounterId`) are accepted and ignored.

Response:

```json
{
  "cards": [
    {
      "uuid": "<deterministic uuid derived from the trace fingerprint>",
      "summary": "Emergency red flag reported",
      "detail": "… Rule rf.explicit_yes.emergency@1.0.0. Citations: …",
      "indicator": "critical",
      "source": { "label": "Sancho" }
    }
  ]
}
```

Because the bundled language packs are `machine_draft`, only explicit tap
answers drive the screen today; an all-`no` or empty screen lands on
`unclear` and emits the warning review card, never a cleared negative card.

### order-select

`POST /v1/cds-services/order-select` accepts a CDS Hooks v2-style request
with a draft-orders Bundle containing at least one `MedicationRequest`:

```json
{
  "hook": "order-select",
  "hookInstance": "00000000-0000-4000-8000-000000000000",
  "context": {
    "patientId": "<sancho-case-uuid>",
    "draftOrders": {
      "resourceType": "Bundle",
      "entry": [{ "resource": { "resourceType": "MedicationRequest", "id": "draft-1", "medicationCodeableConcept": { "text": "…" }, "dosageInstruction": [ … ] } }]
    },
    "selections": ["MedicationRequest/draft-1"]
  }
}
```

The route derives structural signals by matching the draft order against the
stored case's approved prescriptions, approval audit event, instruction review
status and unconfirmed OCR candidates. A bundle with no `MedicationRequest`,
or a selection naming an absent resource, answers 400 `invalid_request`.
Multiple selected orders are evaluated (bounded to 20); duplicate cards are
collapsed by deterministic card UUID.

### Cards and PHI

Cards contain only static rule copy, rule/citation references and a
deterministic UUID. Rule traces, card text, override records and audit rows
carry structural values only — booleans, counts, closed enums and rule ids.
Transcripts, medication names, instructions, OCR text, patient identifiers and
free-text override notes never reach a card, audit row or log line. Request
bodies are not logged.

## Explainable rule schema

Rules live in `packages/core/src/rules/`:

- `schema.ts` — Zod schema for `sancho.rules/v1` rule sets.
- `fingerprint.ts` — dependency-free canonical JSON + SHA-256
  (`sha256:<hex>`).
- `evaluate.ts` — deterministic evaluator and trace builder.
- `data/rules.json` — bundled machine-draft rule set.

Each rule is a JSON object:

```json
{
  "id": "rf.explicit_yes.emergency",
  "version": "1.0.0",
  "hook": "patient-view",
  "title": "Emergency red flag reported",
  "description": "…",
  "severity": "critical",
  "review": "machine_draft",
  "emitCard": true,
  "citations": [
    { "ref": "urn:sancho:redflags:explicit-answer:v1", "kind": "source", "label": "…" },
    { "ref": "urn:sancho:guideline:danger-signs-routing:v1", "kind": "guideline", "label": "…" }
  ],
  "derivation": {
    "entry": "outcome",
    "nodes": [
      { "id": "answers", "kind": "input", "label": "Explicit red-flag answers", "dependsOn": [], "signal": "explicitYesCount" },
      { "id": "yes", "kind": "predicate", "label": "At least one explicit yes", "dependsOn": ["answers"] },
      { "id": "outcome", "kind": "outcome", "label": "Route to emergency", "dependsOn": ["yes"] }
    ]
  },
  "predicate": { "kind": "explicit_yes" }
}
```

Validation enforces unique rule ids, at least one citation, unique node ids,
a dependency-acyclic derivation graph with exactly one predicate and one
outcome node, a known signal per input node, and a predicate compatible with
the hook.

Bundled rules (7):

| Rule id | Hook | Severity | Fires when |
| --- | --- | --- | --- |
| `rf.explicit_yes.emergency` | patient-view | critical | `explicitYesCount > 0` |
| `rf.unclear.review` | patient-view | warning | state is `unclear` or `not_screened` |
| `rf.negative.cleared` | patient-view | info (no card) | state is `negative_by_explicit_answer` |
| `med.order.unapproved` | order-select | warning | no matching clinician approval |
| `med.order.incomplete` | order-select | warning | any of medication / dose instruction / schedule / duration missing |
| `med.order.unreviewed_instruction` | order-select | warning | instruction not reviewed |
| `med.order.unconfirmed_ocr_candidate` | order-select | critical | order matches an unconfirmed photo candidate |

### Fingerprints and golden traces

- `ruleFingerprint(rule)` = `sha256:<hex>` over canonical JSON of the rule.
- `ruleSetFingerprint(ruleSet)` = `sha256:<hex>` over the whole rule set.
- `traceFingerprint(trace)` = `sha256:<hex>` over the rule fingerprint, hook,
  fired flag and derivation node values.
- Card UUIDs are derived deterministically from the trace fingerprint.

Golden rule, rule-set and trace fingerprints are pinned in
`packages/core/test/rules.test.ts` across five scenarios (patient-view yes,
unclear, negative; order-select unapproved; order-select OCR match). Any
change to rule copy, citations, derivation nodes or predicate changes the
fingerprint and fails the golden test until updated deliberately.

## Clinician override log

`POST /v1/cds/overrides` records a clinician override of one fired rule:

```json
{
  "caseId": "<sancho-case-uuid>",
  "hook": "patient-view",
  "ruleId": "rf.explicit_yes.emergency",
  "ruleVersion": "1.0.0",
  "ruleFingerprint": "sha256:…",
  "traceFingerprint": "sha256:…",
  "reasonCode": "clinically_not_applicable",
  "reasonNote": "optional free text, max 500 chars"
}
```

- Requires the `clinician_approval` tenant action (`clinician`/`org_admin`).
- Closed reason codes: `clinically_not_applicable`, `already_addressed`,
  `data_entry_error`, `patient_preference`, `other`.
- `ruleFingerprint` must match the bundled rule. For `patient-view`, the
  `traceFingerprint` is recomputed from the stored case and must match a
  current trace for that rule.
- `reasonNote` is never stored or logged verbatim: the override record stores
  `hasReasonNote` and `reasonNoteDigest` (`sha256:<hex>`), keeping the log
  PHI-free.
- Each override emits `cds_override_recorded` to the tenant audit ledger
  (fail-closed) with boolean reason-code metadata and `has_reason_note`.
- Backends: in-memory (tests/demo) and JSON file (`JsonFileRuleOverrideLogStore`,
  atomic temp+rename, mode 0600). The standalone server uses
  `SANCHO_CDS_OVERRIDE_LOG_PATH` when set, otherwise a sibling
  `cds-overrides.json` in `DATA_DIR` for durable case-store kinds.

Honest limit: for `order-select`, the override route verifies the rule id,
version and rule fingerprint but cannot recompute the trace fingerprint
without the draft order, so it validates the fingerprint shape only.

## Audit interoperability and durable ledger

### FHIR R4 export

`GET /v1/audit/export` (optional `?caseId=<uuid>`) returns
`application/fhir+json`: a FHIR R4 `Bundle` of type `collection` with one
`AuditEvent` and one `Provenance` per tenant ledger entry in the snapshot.

- `AuditEvent`: `id` = event id, `type` coding in `urn:sancho:audit-action`,
  `recorded` = server timestamp, `outcome: "0"`, `agent.who` identifier in
  `urn:sancho:actor` (verified actor id, never a request body field),
  `source.site` = tenant, optional `entity` referencing `Patient/<caseId>`.
- `Provenance`: targets `AuditEvent/<eventId>`, carries the action activity
  coding and the ledger chain hashes as `entity` identifiers
  (`urn:sancho:ledger-prev-hash` derivation, `urn:sancho:ledger-hash` source).
- Requires `audit_access` (`clinician`, `org_admin`, `regulator`,
  `support_readonly`, `developer`).
- Fail-closed: a broken chain answers 409 `conflict` with
  `fields: ["ledger"]` instead of exporting tampered rows. The disclosure row
  `audit_exported` is written before the response; the bundle is built from
  the pre-append snapshot.

### Durable tamper-evident ledger

The existing per-tenant hash chain (`apps/api/src/audit/audit-ledger.ts`) is
the system of record:

- JSON file backend: atomic temp+rename, mode 0600, whole-file rewrite per
  append; survives reopen; detects on-disk edits/gaps and refuses to extend a
  broken chain. Selected with `SANCHO_AUDIT_LEDGER_PATH` (or a data-dir
  sibling for JSON/file case stores).
- Postgres backend: `PostgresAuditLedgerStore`
  (`apps/api/src/store/postgres-audit-ledger-store.ts`) implements the same
  `AuditLedgerStore` interface over `audit_ledger_events`
  (`deploy/db/audit-ledger.sql`, mirrored in
  `AUDIT_LEDGER_POSTGRES_SCHEMA`). The table has an append-only trigger
  rejecting UPDATE/DELETE, FORCE RLS keyed on `app.tenant_id`, and a unique
  `(organization_id, event_id)` constraint. Appends take a per-tenant
  advisory transaction lock, re-verify the stored chain, then insert the next
  linked row. Enable in the standalone server with
  `SANCHO_AUDIT_LEDGER_STORE=postgres` after applying the SQL as the schema
  owner (boot runs no DDL).
- SQLite case store: the standalone fallback remains the JSON file ledger
  (set `SANCHO_AUDIT_LEDGER_PATH` or use the data-dir sibling); there is no
  SQLite ledger table. This is documented rather than hidden.

## Verification

Targeted tests:

```bash
cd packages/core && npx vitest run test/rules.test.ts test/fhir-audit.test.ts
cd apps/api && npx vitest run test/cds-hooks.test.ts test/postgres-audit-ledger-store.test.ts
```

Coverage includes CDS Hooks discovery/card contract and negative auth,
deterministic golden traces/fingerprints, override recording and audit,
no-PHI assertions across cards/ledger/logs, FHIR export validation, ledger
restart durability and on-disk tamper refusal, and Postgres store SQL/parity
assertions with a mocked pool.
