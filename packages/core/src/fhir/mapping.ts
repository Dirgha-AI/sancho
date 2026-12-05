import { z } from "zod";
import { CaseRecord } from "../case/schemas.js";
import { IsoInstant, NonEmpty } from "../case/primitives.js";
import { PackReviewState } from "../language/packs.js";
import { routeRedFlags } from "../redflags/route.js";
import { ConsentArtefactRef, HexDigest } from "../telemedicine/session.js";
import { base64Utf8, type FhirResource } from "../fhir.js";
import { ABHA_IDENTIFIER_SYSTEM, PACK_ID_TAG_SYSTEM, PACK_REVIEW_STATE_SYSTEM } from "./port.js";

/**
 * Sancho -> FHIR R4 mapping, version 1.0.0 (sancho-M6). This is the
 * longitudinal store mapping, distinct from the document-bundle export in
 * fhir.ts: resources here are meant to live in a FHIR store between visits
 * (see docs/fhir-mapping.md for the table and generated examples).
 *
 * Rules that are differentiators, not commodity:
 * - every extracted fact becomes an Observation whose `derivedFrom` points
 *   at the source-quote resource carrying the original-language transcript;
 * - a fact derived from a spoken intake keeps its language-pack id and
 *   `review_state` in the resource meta — no silent upgrade of a
 *   machine-draft pack;
 * - a red-flag escalation becomes a Flag + Communication recording the
 *   deterministic routing action;
 * - clinician sign-off becomes Provenance, plus a Binary that references
 *   the receipt by digest only — the receipt artefact itself stays in the
 *   receipt store;
 * - a consent artefact becomes a Consent referencing the artefact by id +
 *   digest only. The artefact itself is never embedded or re-signed here
 *   (docs/ABDM-CORRECTION.md); the input schema has no field that could
 *   hold artefact content.
 *
 * Terminology honesty: codes come only from valuesets already in the tree
 * (the Sancho reported-fact system, standard HL7 code systems). Where a
 * display concept would need SNOMED CT or LOINC, the coding system is
 * literally `pending-licence` — no fabricated code is emitted.
 */

export const FHIR_MAPPING_VERSION = "1.0.0" as const;
export const FHIR_MAPPING_VERSION_SYSTEM = "urn:sancho:fhir-mapping-version" as const;
export const PENDING_LICENCE_SYSTEM = "pending-licence" as const;
const REPORTED_FACT_SYSTEM = "urn:sancho:reported-fact" as const;
const PSEUDONYMOUS_IDENTIFIER_SYSTEM = "urn:sancho:pseudonymous-case" as const;

/** Reference to the signed receipt artefact, held in the receipt store. Hash only: the artefact is never copied into FHIR. */
export const FhirReceiptRef = z.strictObject({
  receiptId: NonEmpty,
  digest: HexDigest,
});
export type FhirReceiptRef = z.infer<typeof FhirReceiptRef>;

export const FhirClinicianSignOff = z.strictObject({
  clinicianId: NonEmpty,
  atISO: IsoInstant,
});
export type FhirClinicianSignOff = z.infer<typeof FhirClinicianSignOff>;

/** Language-pack context for spoken-intake-derived facts. Copied faithfully; this mapping never upgrades the review state. */
export const FhirPackContext = z.strictObject({
  packId: NonEmpty,
  packReviewState: PackReviewState,
});
export type FhirPackContext = z.infer<typeof FhirPackContext>;

export const FhirMappingInput = z.strictObject({
  record: CaseRecord,
  consentArtefactRef: ConsentArtefactRef.nullable().optional(),
  receiptRef: FhirReceiptRef.nullable().optional(),
  signOff: FhirClinicianSignOff.nullable().optional(),
  /** ABHA number when identity work (M7) has linked one; null/empty leaves the identifier field present but empty. */
  abhaNumber: z.string().nullable().optional(),
  packContext: FhirPackContext.nullable().optional(),
  sessionId: NonEmpty.nullable().optional(),
});
export type FhirMappingInput = z.infer<typeof FhirMappingInput>;

export interface FhirTransactionBundleEntry {
  readonly fullUrl: string;
  readonly resource: FhirResource;
  readonly request: { readonly method: "PUT"; readonly url: string };
}

export interface FhirTransactionBundle {
  readonly resourceType: "Bundle";
  readonly type: "transaction";
  readonly entry: readonly FhirTransactionBundleEntry[];
}

function reference(id: string): { readonly reference: string } {
  return { reference: `urn:uuid:${id}` };
}

function metaTags(
  packReviewState?: PackReviewState,
  packId?: string,
): readonly { readonly system: string; readonly code: string }[] {
  return [
    { system: FHIR_MAPPING_VERSION_SYSTEM, code: FHIR_MAPPING_VERSION },
    ...(packReviewState === undefined
      ? []
      : [{ system: PACK_REVIEW_STATE_SYSTEM, code: packReviewState }]),
    ...(packId === undefined ? [] : [{ system: PACK_ID_TAG_SYSTEM, code: packId }]),
  ];
}

function encounterStatus(clinicianStatus: string): string {
  switch (clinicianStatus) {
    case "approved":
      return "finished";
    case "needs_review":
      return "in-progress";
    default:
      return "planned";
  }
}

/**
 * Maps one intake case to store-shaped FHIR R4 resources. Pure and
 * deterministic: the same input always yields the same resources, in the
 * same order. Validate the result with validateFhirResources (fhir.ts);
 * submit it through the FhirStore port.
 */
export function mapCaseToFhirResources(rawInput: FhirMappingInput): readonly FhirResource[] {
  const input = FhirMappingInput.parse(rawInput);
  const record = input.record;
  const patientId = record.id;
  const encounterId = `encounter-${record.id}`;
  const sourceQuoteId = `source-quote-${record.id}`;
  const packReviewState = input.packContext?.packReviewState;
  const packId = input.packContext?.packId;
  const meta = (state?: PackReviewState, id?: string): { readonly tag: readonly { readonly system: string; readonly code: string }[] } => ({
    tag: metaTags(state, id),
  });

  const patient: FhirResource = {
    resourceType: "Patient",
    id: patientId,
    identifier: [
      { system: PSEUDONYMOUS_IDENTIFIER_SYSTEM, value: patientId },
      { system: ABHA_IDENTIFIER_SYSTEM, value: input.abhaNumber ?? "" },
    ],
    meta: meta(),
  };

  const encounter: FhirResource = {
    resourceType: "Encounter",
    id: encounterId,
    status: encounterStatus(record.clinicianStatus),
    class: {
      system: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
      code: "AMB",
      display: "ambulatory",
    },
    subject: reference(patientId),
    period: { start: record.createdAtISO },
    meta: meta(),
  };

  const transcriptLanguage = record.languageDetected ?? record.languagesSpoken[0] ?? "und";
  const sourceQuote: FhirResource | undefined =
    record.transcriptOriginal === undefined
      ? undefined
      : {
          resourceType: "DocumentReference",
          id: sourceQuoteId,
          status: "current",
          subject: reference(patientId),
          date: record.createdAtISO,
          type: { text: "Intake source quote" },
          content: [
            {
              contentType: "text/plain; charset=utf-8",
              language: transcriptLanguage,
              data: base64Utf8(record.transcriptOriginal),
              title: "Original-language evidence",
            },
          ],
          meta: meta(),
        };

  const observations = record.facts.map((fact) => {
    const reviewed = fact.reviewStatus === "confirmed" || fact.reviewStatus === "edited";
    const span = fact.evidenceRef?.span;
    return {
      resourceType: "Observation",
      id: `observation-${fact.id}`,
      status: reviewed ? "final" : "preliminary",
      code: {
        coding: [{ system: REPORTED_FACT_SYSTEM, code: fact.key, display: fact.key }],
        text: fact.key,
      },
      subject: reference(patientId),
      encounter: reference(encounterId),
      effectiveDateTime: record.createdAtISO,
      valueString: fact.clinicianValue ?? fact.value,
      ...(sourceQuote !== undefined && fact.evidenceRef !== undefined
        ? { derivedFrom: [reference(sourceQuoteId)] }
        : {}),
      ...(fact.originalText === undefined
        ? {}
        : {
            note: [
              {
                text: fact.originalText,
                extension: [
                  { url: "urn:sancho:annotation-language", valueCode: fact.language },
                  ...(span === undefined
                    ? []
                    : [{ url: "urn:sancho:evidence-span", valueString: `${span.start}:${span.end}` }]),
                ],
              },
            ],
          }),
      meta: fact.source === "patient_audio" ? meta(packReviewState, packId) : meta(),
    } satisfies FhirResource;
  });

  const routing = routeRedFlags({ state: record.redFlagState, evidence: record.redFlagEvidence });
  const escalated = record.redFlagState === "triggered" || record.redFlagState === "unclear";
  const flag: FhirResource | undefined = escalated
    ? {
        resourceType: "Flag",
        id: `flag-${record.id}`,
        status: "active",
        category: [
          {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/flag-category",
                code: "clinical",
                display: "Clinical",
              },
            ],
          },
        ],
        code: {
          coding: [{ system: PENDING_LICENCE_SYSTEM, display: "Red-flag escalation" }],
          text: "Red-flag escalation",
        },
        subject: reference(patientId),
        encounter: reference(encounterId),
        period: { start: record.createdAtISO },
        meta: meta(packReviewState, packId),
      }
    : undefined;

  const communication: FhirResource | undefined = escalated
    ? {
        resourceType: "Communication",
        id: `communication-${record.id}`,
        status: "completed",
        category: [{ text: "Red-flag escalation" }],
        subject: reference(patientId),
        encounter: reference(encounterId),
        payload: [{ contentString: `Red-flag routing: ${routing.action}` }],
        meta: meta(packReviewState, packId),
      }
    : undefined;

  const consent: FhirResource | undefined =
    input.consentArtefactRef == null
      ? undefined
      : {
          resourceType: "Consent",
          id: `consent-${record.id}`,
          status: "active",
          scope: {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/consentscope",
                code: "patient-privacy",
                display: "Patient Privacy",
              },
            ],
          },
          category: [{ text: "Sancho intake consent artefact reference" }],
          patient: reference(patientId),
          dateTime: record.createdAtISO,
          extension: [
            { url: "urn:sancho:consent-artefact-id", valueString: input.consentArtefactRef.artefactId },
            { url: "urn:sancho:consent-artefact-digest", valueString: input.consentArtefactRef.digest },
          ],
          provision: { type: "permit" },
          meta: meta(),
        };

  // Hash only by construction: this resource carries the receipt id and
  // digest in extensions and deliberately has no `data` element. The
  // receipt artefact itself stays in the receipt store.
  const receiptBinary: FhirResource | undefined =
    input.receiptRef == null
      ? undefined
      : {
          resourceType: "Binary",
          id: `receipt-${record.id}`,
          contentType: "application/x-sancho-receipt-reference",
          extension: [
            { url: "urn:sancho:receipt-id", valueString: input.receiptRef.receiptId },
            { url: "urn:sancho:receipt-digest", valueString: input.receiptRef.digest },
          ],
          meta: meta(),
        };

  const targets = [
    patient,
    encounter,
    ...(sourceQuote === undefined ? [] : [sourceQuote]),
    ...observations,
    ...(flag === undefined ? [] : [flag]),
    ...(communication === undefined ? [] : [communication]),
    ...(consent === undefined ? [] : [consent]),
    ...(receiptBinary === undefined ? [] : [receiptBinary]),
  ];

  const agents: Record<string, unknown>[] =
    record.provenance.length === 0 && input.signOff == null
      ? [{ type: { text: "assembler" }, who: { display: "Sancho" } }]
      : [
          ...record.provenance.map((step) => ({
            type: { text: step.stage },
            who: { display: `${step.provider} ${step.model}` },
          })),
          ...(input.signOff === null || input.signOff === undefined
            ? []
            : [
                {
                  type: { text: "clinician sign-off" },
                  who: { display: input.signOff.clinicianId },
                  when: input.signOff.atISO,
                },
              ]),
        ];

  const provenance: FhirResource = {
    resourceType: "Provenance",
    id: `provenance-${record.id}`,
    recorded: input.signOff?.atISO ?? record.createdAtISO,
    target: targets.map((target) => reference(target.id)),
    agent: agents,
    entity: targets.map((target) => ({
      role: {
        coding: [
          {
            system: "http://hl7.org/fhir/R4/provenance-entity-role",
            code: target.resourceType === "Binary" ? "source" : "derivation",
          },
        ],
      },
      what: [reference(target.id)],
    })),
    meta: meta(packReviewState, packId),
  };

  return [...targets, provenance];
}

/**
 * Wraps mapped resources in a FHIR transaction Bundle for a REST server.
 * Entries use `PUT` against the deterministic Sancho ids, so submitting
 * the same case again versions the resources instead of duplicating them.
 */
export function toFhirTransactionBundle(rawInput: FhirMappingInput): FhirTransactionBundle {
  return {
    resourceType: "Bundle",
    type: "transaction",
    entry: mapCaseToFhirResources(rawInput).map((resource) => ({
      fullUrl: `urn:uuid:${resource.id}`,
      resource,
      request: { method: "PUT" as const, url: `${resource.resourceType}/${resource.id}` },
    })),
  };
}
