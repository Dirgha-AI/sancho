import { z } from "zod";
import { IsoInstant, NonEmpty } from "../case/primitives.js";
import { PackReviewState } from "../language/packs.js";
import type { FhirResource } from "../fhir.js";

/**
 * The FHIR store port (sancho-M6). The rest of the system speaks only this
 * interface; a concrete server (Medplum, HAPI FHIR, or any FHIR R4 REST
 * service) sits behind an adapter in apps/api and is a deployment choice,
 * not an API shape that leaks into mapping or intake logic. Building a
 * FHIR server would be rebuilding a commodity (POLICY.md): Sancho owns the
 * mapping, provenance and versioning rules; the server owns storage,
 * search indexing and terminology services. See docs/fhir-store-decision.md.
 *
 * Every write carries its who/when/why in a FhirWriteContext: actor role,
 * session id, and — for facts derived from a spoken intake — the language
 * pack id and its review state. The store stamps that context into the
 * resource meta, so a receiving system can see the confidence context of a
 * fact without asking Sancho. A machine-draft pack state is never silently
 * upgraded: the tag records exactly what the writer supplied.
 */

/** Identifier system for the ABHA number field. The value stays empty until the M7 identity work; no linkage is invented here. */
export const ABHA_IDENTIFIER_SYSTEM = "urn:sancho:abha-number" as const;

/** Meta-tag system that carries the language-pack review state on a stored resource. */
export const PACK_REVIEW_STATE_SYSTEM = "urn:sancho:pack-review-state" as const;

/** Meta-tag system that carries the language-pack id a spoken intake fact came from. */
export const PACK_ID_TAG_SYSTEM = "urn:sancho:pack-id" as const;

/** Meta-tag system that carries the originating session id on a stored resource. */
export const SESSION_TAG_SYSTEM = "urn:sancho:session" as const;

export const FhirActorRole = z.enum(["patient", "clinician", "system"]);
export type FhirActorRole = z.infer<typeof FhirActorRole>;

/** Who/when/why for one write. `packId` and `packReviewState` are required context for spoken-intake-derived facts. */
export const FhirWriteContext = z.strictObject({
  actorId: NonEmpty,
  actorRole: FhirActorRole,
  atISO: IsoInstant,
  sessionId: NonEmpty.optional(),
  packId: NonEmpty.optional(),
  packReviewState: PackReviewState.optional(),
  reason: NonEmpty.optional(),
});
export type FhirWriteContext = z.infer<typeof FhirWriteContext>;

/**
 * The search surface the pilot needs (brief item 4), coded with port params
 * and translated to FHIR REST search parameters by the HTTP adapter:
 * patient lookup by ABHA number, encounters by date range, observations
 * by patient. `patientId` matches a Patient by id and any resource whose
 * subject (or patient) reference resolves to that patient.
 */
export const FhirSearchParams = z.strictObject({
  resourceType: NonEmpty.optional(),
  abhaNumber: z.string().optional(),
  patientId: NonEmpty.optional(),
  dateFrom: NonEmpty.optional(),
  dateTo: NonEmpty.optional(),
});
export type FhirSearchParams = z.infer<typeof FhirSearchParams>;

/** One stored version of a resource. `versionId` is the store-assigned version (`"1"`, `"2"`, …). */
export interface StoredFhirResource {
  readonly resource: FhirResource;
  readonly versionId: string;
  readonly lastUpdated: string;
}

export interface FhirResourceVersion extends StoredFhirResource {
  readonly seq: number;
}

export interface FhirTransactionEntry {
  readonly method: "create" | "update";
  readonly resource: FhirResource;
}

export type FhirStoreErrorCode =
  | "not_found"
  | "already_exists"
  | "id_mismatch"
  | "invalid_resource"
  | "invalid_write_context"
  | "validation_failed"
  | "transport_failed"
  | "store_corrupt"
  | "not_configured";

export class FhirStoreError extends Error {
  readonly code: FhirStoreErrorCode;

  constructor(code: FhirStoreErrorCode, message: string) {
    super(message);
    this.name = "FhirStoreError";
    this.code = code;
  }
}

/**
 * Read/create/update/search over FHIR resources, transaction submit, and
 * history/version reads — the FHIR REST surface Sancho needs between
 * visits. Updates create new versions and never mutate history. Reads of
 * an absent resource return `null`; history of an absent resource throws
 * `not_found`, because asking for the history of nothing is a caller bug,
 * not an empty result.
 */
export interface FhirStore {
  readonly storeId: string;
  create(resource: FhirResource, context: FhirWriteContext): Promise<StoredFhirResource>;
  read(resourceType: string, id: string): Promise<StoredFhirResource | null>;
  vread(resourceType: string, id: string, versionId: string): Promise<StoredFhirResource | null>;
  update(resourceType: string, id: string, resource: FhirResource, context: FhirWriteContext): Promise<StoredFhirResource>;
  search(params: FhirSearchParams): Promise<readonly StoredFhirResource[]>;
  submitTransaction(
    entries: readonly FhirTransactionEntry[],
    context: FhirWriteContext,
  ): Promise<readonly StoredFhirResource[]>;
  history(resourceType: string, id: string): Promise<readonly FhirResourceVersion[]>;
}

/** The store key for one logical resource, independent of version. */
export function fhirResourceKey(resourceType: string, id: string): string {
  return `${resourceType}/${id}`;
}

/**
 * Extracts the logical id from a FHIR reference string: `urn:uuid:<id>`,
 * `<Type>/<id>`, or `<Type>/<id>/_history/<version>` all yield `<id>`.
 * Returns the input unchanged when it matches none of those forms.
 */
export function fhirReferenceId(reference: string): string {
  if (reference.startsWith("urn:uuid:")) {
    return reference.slice("urn:uuid:".length);
  }
  const parts = reference.split("/").filter((part) => part.length > 0);
  if (parts.length >= 2 && /^[A-Z][A-Za-z]+$/.test(parts[0] ?? "")) {
    return parts[1] ?? reference;
  }
  return reference;
}

export function parseFhirWriteContext(raw: unknown): FhirWriteContext {
  const parsed = FhirWriteContext.safeParse(raw);
  if (!parsed.success) {
    throw new FhirStoreError("invalid_write_context", "write context is missing actor, role or timestamp");
  }
  return parsed.data;
}

export function assertFhirResource(resource: FhirResource): void {
  if (
    typeof resource.resourceType !== "string" ||
    resource.resourceType.trim().length === 0 ||
    typeof resource.id !== "string" ||
    resource.id.trim().length === 0
  ) {
    throw new FhirStoreError("invalid_resource", "a FHIR resource needs a resourceType and an id");
  }
}

/**
 * Stamps the write context into a copy of the resource meta: lastUpdated,
 * versionId, and tags for the session, the pack review state and the pack
 * id. Existing tags (including the mapping-version tag) are preserved. A
 * field the context does not carry stamps nothing — no pack id is invented.
 * The input resource is never mutated.
 */
export function stampWriteContext(
  resource: FhirResource,
  context: FhirWriteContext,
  versionId: string,
): FhirResource {
  const existingMeta =
    typeof resource.meta === "object" && resource.meta !== null && !Array.isArray(resource.meta)
      ? (resource.meta as Record<string, unknown>)
      : {};
  const existingTags = Array.isArray(existingMeta.tag) ? (existingMeta.tag as Record<string, unknown>[]) : [];
  const tags = [...existingTags];
  const addTag = (system: string, code: string): void => {
    if (!tags.some((tag) => tag.system === system && tag.code === code)) {
      tags.push({ system, code });
    }
  };
  if (context.sessionId !== undefined) {
    addTag(SESSION_TAG_SYSTEM, context.sessionId);
  }
  if (context.packReviewState !== undefined) {
    addTag(PACK_REVIEW_STATE_SYSTEM, context.packReviewState);
  }
  if (context.packId !== undefined) {
    addTag(PACK_ID_TAG_SYSTEM, context.packId);
  }
  return {
    ...resource,
    meta: {
      ...existingMeta,
      lastUpdated: context.atISO,
      versionId,
      tag: tags,
    },
  };
}
