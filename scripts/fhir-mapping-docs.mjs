/**
 * Generates docs/fhir-mapping.md from the mapping code in packages/core.
 *
 *   node scripts/fhir-mapping-docs.mjs           rewrite the doc
 *   node scripts/fhir-mapping-docs.mjs --check   fail if the doc differs
 *
 * The per-resource examples are produced by mapCaseToFhirResources on a
 * fixed synthetic Hindi spoken-intake case — never hand-written JSON — so
 * the doc cannot drift from the code without --check failing. Requires
 * packages/core to be built (`npm run build -w packages/core`).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { mapCaseToFhirResources } from "../packages/core/dist/index.js";

const AT = "2026-12-05T10:00:00.000Z";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const ORIGINAL = "सीने में दर्द है";
const SYMPTOM_TEXT = "सीने में दर्द";

const record = {
  id: CASE_ID,
  createdAtISO: AT,
  languageDetected: "hi",
  languagesSpoken: ["hi", "en"],
  scriptsObserved: ["Deva"],
  capabilityAtCapture: "full_voice",
  facts: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      key: "symptom",
      value: "chest pain",
      source: "patient_audio",
      confirmed: false,
      language: "hi",
      originalText: SYMPTOM_TEXT,
      reviewStatus: "drafted",
      packId: "hi-Deva",
      packReviewState: "machine_draft",
      evidenceRef: {
        answerId: "55555555-5555-4555-8555-555555555555",
        span: { start: 0, end: SYMPTOM_TEXT.length, text: SYMPTOM_TEXT },
      },
    },
  ],
  consents: [],
  answers: [],
  transcriptOriginal: ORIGINAL,
  transcriptEnglish: "There is chest pain.",
  translationStatus: "complete",
  ocrCandidates: [],
  redFlagState: "unclear",
  redFlagEvidence: [],
  clinicianStatus: "needs_review",
  prescriptions: [],
  provenance: [{ stage: "asr", provider: "synthetic-provider", model: "synthetic-model" }],
  auditEvents: [],
};

const input = {
  record,
  consentArtefactRef: {
    artefactId: "consent-artefact-synthetic-1",
    digest: "a".repeat(64),
  },
  receiptRef: {
    receiptId: "77777777-7777-4777-8777-777777777777",
    digest: "b".repeat(64),
  },
  signOff: { clinicianId: "clinician-1", atISO: "2026-12-05T10:05:00.000Z" },
  abhaNumber: null,
  packContext: { packId: "hi-Latn", packReviewState: "machine_draft" },
  sessionId: "session-synthetic-1",
};

const resources = mapCaseToFhirResources(input);
const byType = (type) => resources.find((resource) => resource.resourceType === type);
const FENCE = "```";

function example(type) {
  const resource = byType(type);
  if (resource === undefined) {
    throw new Error(`mapping produced no ${type} for the doc example`);
  }
  return `${FENCE}json\n${JSON.stringify(resource, null, 2)}\n${FENCE}`;
}

const doc = `# Sancho → FHIR R4 mapping (store port, sancho-M6)

Generated from \`packages/core/src/fhir/mapping.ts\` (mapping version
1.0.0) by \`node scripts/fhir-mapping-docs.mjs\`. Every example below is
output of that code on a fixed synthetic Hindi spoken-intake case — no
hand-written JSON, no real patient data. Run the generator with
\`--check\` to prove this file still matches the code.

This layer is the *store* mapping: resources meant to live in a FHIR
server between visits, behind the \`FhirStore\` port
(\`packages/core/src/fhir/port.ts\`). It is distinct from the
document-bundle export (\`toFhirR4Bundle\` in \`packages/core/src/fhir.ts\`),
which stays the hand-off artefact. No FHIR server is deployed by this
milestone — the port has an in-memory implementation for tests and the
offline demo, and an HTTP client skeleton
(\`apps/api/src/providers/fhir-store.ts\`) that is constructed only with
explicit base-URL config and is never exercised against a live server
here. Contract tests run against a local fake HTTP handler. The server
choice is drafted, not executed: see \`docs/fhir-store-decision.md\`.

## Mapping table

| Sancho source | FHIR R4 resource | Key fields and rules |
|---|---|---|
| Case record | \`Patient\` | Deterministic id = case id. Identifiers: pseudonymous-case system (the case id) and the ABHA-number system, whose value is empty until M7 identity work links an ABHA number — the field is present, no linkage is invented. |
| Case record | \`Encounter\` | Status follows clinician status (\`draft→planned\`, \`needs_review→in-progress\`, \`approved→finished\`); class AMB from the standard HL7 v3-ActCode system; period starts at intake time. |
| Transcript (original language) | \`DocumentReference\` (source quote) | Carries the original-language transcript as base64 text content. Every spoken fact's Observation points back to it via \`derivedFrom\`. Absent when there is no transcript. |
| Each reported fact | \`Observation\` | Code from the in-tree \`urn:sancho:reported-fact\` system (code = fact key). Status \`final\` only when the fact is clinician-confirmed or edited, else \`preliminary\`. \`valueString\` is the clinician value when edited, else the drafted value. \`derivedFrom\` → source quote; the note keeps the original text, its language, and the evidence span \`start:end\`. Spoken facts carry the pack \`review_state\` in \`meta.tag\`. |
| Red-flag routing \`triggered\` or \`unclear\` | \`Flag\` + \`Communication\` | Flag code display is marked system \`pending-licence\` (no fabricated SNOMED/LOINC code). Communication payload records the deterministic routing action (\`emergency\` or \`clinician_review_unclear\`). No Flag/Communication when the screen is explicitly negative or not run. |
| Consent artefact reference (id + digest) | \`Consent\` | Scope \`patient-privacy\` (standard HL7 consentscope). The artefact is referenced by id + digest in extensions only — never embedded, never re-signed (see \`docs/ABDM-CORRECTION.md\`). |
| Clinician sign-off + receipt reference (id + digest) | \`Provenance\` + \`Binary\` | Provenance agent includes the signing clinician; targets every mapped resource. The Binary carries receipt id + digest in extensions and deliberately has **no \`data\`** — the receipt artefact stays in the receipt store, bound by digest. |
| Processing provenance steps | \`Provenance\` (same resource) | One Provenance per case: ASR/extract steps from the case record, plus the clinician sign-off agent when present. |

Every mapped resource carries \`meta.tag\` with the mapping version
(system \`urn:sancho:fhir-mapping-version\`, code \`1.0.0\`). References use
the \`urn:uuid:<id>\` form the existing export already uses, and every
reference in a mapped set resolves within the set — enforced by
\`validateFhirResources\`.

## Provenance and versioning rules

- **Every write carries who/when/why.** The port's \`FhirWriteContext\`
  (actor id + role, timestamp, optional session id, pack id + review
  state for spoken-intake-derived facts, reason) is stamped by the store
  into resource meta: \`lastUpdated\`, \`versionId\`, a session tag, and a
  pack-review-state tag. A receiving system sees the confidence context
  without asking Sancho.
- **No silent upgrade.** A fact derived from an unreviewed
  (\`machine_draft\`) language pack keeps \`machine_draft\` in its meta.
  The mapping copies the pack state it is given; it never invents
  \`clinician_reviewed\`.
- **Updates never mutate history.** \`update\` appends a new version
  (\`versionId\` 1, 2, …); \`history\` and \`vread\` read prior versions
  unchanged. Reads return deep copies, so a caller cannot mutate stored
  history through a returned resource.
- **Transactions are atomic** in the in-memory store: every entry is
  validated before any is applied.

## Search surface the pilot needs

Coded with the port's \`FhirSearchParams\` and translated to FHIR REST
parameters by the HTTP adapter:

| Port param | FHIR translation | Meaning |
|---|---|---|
| \`resourceType\` | path segment (\`GET /<Type>\`) | Restrict to one resource type. |
| \`abhaNumber\` | \`identifier=urn:sancho:abha-number\\|<value>\` (Patient only) | Patient lookup by ABHA number. Empty until M7; searching a number no patient has returns nothing. |
| \`patientId\` | \`patient=<id>\` (\`_id=<id>\` on Patient) | Observations/encounters for one patient; matches subject references. |
| \`dateFrom\` / \`dateTo\` | \`date=ge<from>\`, \`date=le<to>\` | Encounter date range (inclusive; date-only bounds cover the whole day). |

The in-memory implementation applies the same filters to the latest
version of each resource; tests prove filtering (ABHA hit/miss, per-patient
observations, date-range exclusion), not just round-trips.

## Interop honesty

- **Validator in tree:** \`validateFhirR4Bundle\` /\`validateFhirResources\`
  in \`packages/core/src/fhir.ts\` are offline structural FHIR R4 checks
  (required fields per resource type, plus reference integrity — every
  \`derivedFrom\`/subject reference resolves). They are **not** the full
  FHIR validator.
- **Full external validation is follow-on:** \`scripts/validate-fhir.mjs\`
  already posts bundles to the official HL7 validator container
  (\`hapifhir/org.hl7.fhir.validator-wrapper\`, Apache-2.0) when
  \`FHIR_VALIDATOR_URL\` is set. Running it against the store mapping is
  part of the deployment decision's follow-on work, not this milestone:
  no server or validator container is installed here.
- **Terminology:** codes come only from valuesets already in the tree
  (the Sancho reported-fact system, standard HL7 code systems). SNOMED CT
  and LOINC display concepts are marked \`system: pending-licence\`; no
  fabricated codes are emitted. Resolving terminology licensing
  (LOINC terms, SNOMED CT affiliate licence via the NRC) is GAP-REGISTER
  R3 — a contract step, not code.

## Examples (generated)

### Patient

${example("Patient")}

### Encounter

${example("Encounter")}

### Observation (drafted spoken fact, pack state in meta)

${example("Observation")}

### DocumentReference (source quote)

${example("DocumentReference")}

### Flag and Communication (clinician_review_unclear case)

${example("Flag")}

${example("Communication")}

### Consent (artefact by id + digest only)

${example("Consent")}

### Binary (receipt reference, hash only, no data element)

${example("Binary")}

### Provenance (processing steps + clinician sign-off)

${example("Provenance")}

## Pilot fit

The M5 pilot pack (\`research/sancho-pilot/PILOT-SOW.md\` §7) measures
time-to-brief, red-flag escalation recall, clinician acceptance and
safety stops over a 14-day single-site pilot. This layer is the part
that lets those measurements exist longitudinally: briefs, encounters
and observations can live between visits with provenance and version
history, and ABDM alignment (M1 identity → M2 share as HIP → M3 fetch as
HIU) gains the HIP-side resource store it was missing. It does not by
itself satisfy any SOW metric — record storage is not measurement.
`;

const target = new URL("../docs/fhir-mapping.md", import.meta.url);
if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    current = "";
  }
  if (current !== doc) {
    console.error("docs/fhir-mapping.md differs from the mapping code output; run: node scripts/fhir-mapping-docs.mjs");
    process.exitCode = 1;
  } else {
    console.log("docs/fhir-mapping.md matches the mapping code output");
  }
} else {
  writeFileSync(target, doc);
  console.log(`wrote docs/fhir-mapping.md (${doc.length} bytes)`);
}
