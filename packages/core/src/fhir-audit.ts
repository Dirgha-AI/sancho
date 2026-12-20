import type { FhirBundleEntry, FhirProblem, FhirResource } from "./fhir.js";

/**
 * FHIR R4 audit interoperability export.
 *
 * Maps structural, PHI-free audit ledger rows to a FHIR R4 collection Bundle
 * of AuditEvent and Provenance resources. Inputs carry only the ledger's
 * structural fields (server-minted ids, verified actor id, action token,
 * tenant, optional case id, sanitized route, number/boolean metadata and the
 * chain hashes) — never clinical text. The export is a read projection of the
 * tamper-evident ledger; it does not replace the ledger.
 */

export interface AuditExportEntry {
  readonly eventId: string;
  readonly atISO: string;
  readonly actorType: "clinician" | "patient" | "system";
  readonly actorId: string;
  readonly action: string;
  readonly organizationId: string;
  readonly caseId?: string;
  readonly route?: string;
  readonly metadata?: Readonly<Record<string, number | boolean>>;
  readonly seq?: number;
  readonly prevHash?: string;
  readonly hash?: string;
}

export interface FhirAuditExportBundle {
  readonly resourceType: "Bundle";
  readonly type: "collection";
  readonly timestamp: string;
  readonly entry: readonly FhirBundleEntry[];
}

const AUDIT_ACTION_SYSTEM = "urn:sancho:audit-action";
const ACTOR_SYSTEM = "urn:sancho:actor";
const APPLICATION_SYSTEM = "urn:sancho:application";
const ENTITY_SYSTEM = "urn:sancho:entity";
const LEDGER_PREV_SYSTEM = "urn:sancho:ledger-prev-hash";
const LEDGER_HASH_SYSTEM = "urn:sancho:ledger-hash";
const LEDGER_TAG_SYSTEM = "urn:sancho:ledger-action";
const PARTICIPANT_TYPE_SYSTEM = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const URN_UUID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatUuid(bytes: readonly number[]): string {
  const out = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return [out.slice(0, 8), out.slice(8, 12), out.slice(12, 16), out.slice(16, 20), out.slice(20, 32)].join("-");
}

function derivedUuid(eventId: string, tag: number): string {
  if (UUID_PATTERN.test(eventId)) {
    const hex = eventId.replaceAll("-", "").toLowerCase();
    const bytes = Array.from({ length: 16 }, (_byte, index) =>
      Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
    );
    bytes[0] = (bytes[0] ?? 0) ^ tag;
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    return formatUuid(bytes);
  }
  // Fallback for non-UUID ids: deterministic FNV-1a expansion (same shape as
  // the core FHIR bundle builder), so the fullUrl is always a valid urn:uuid.
  const seed = new TextEncoder().encode(`${tag}:${eventId}`);
  const bytes: number[] = [];
  for (let block = 0; block < 4; block += 1) {
    let hash = (2166136261 ^ Math.imul(block + 1, 0x9e3779b1)) >>> 0;
    for (const byte of seed) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
    bytes.push(hash & 0xff, (hash >>> 8) & 0xff, (hash >>> 16) & 0xff, (hash >>> 24) & 0xff);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return formatUuid(bytes);
}

function provenanceAgentType(actorType: AuditExportEntry["actorType"]): string {
  return actorType === "clinician" ? "performer" : actorType === "patient" ? "informant" : "assembler";
}

function identifierReference(system: string, value: string): { readonly identifier: { readonly system: string; readonly value: string } } {
  return { identifier: { system, value } };
}

/** One ledger row as a FHIR R4 AuditEvent resource. */
export function toFhirAuditEvent(entry: AuditExportEntry): FhirResource {
  return {
    resourceType: "AuditEvent",
    id: entry.eventId,
    meta: {
      ...(entry.seq === undefined ? {} : { versionId: String(entry.seq) }),
      tag: [{ system: LEDGER_TAG_SYSTEM, code: entry.action }],
    },
    type: { system: AUDIT_ACTION_SYSTEM, code: entry.action },
    action: "E",
    recorded: entry.atISO,
    outcome: "0",
    agent: [
      {
        who: {
          identifier: { system: ACTOR_SYSTEM, value: entry.actorId },
          display: entry.actorType,
        },
        requestor: entry.actorType !== "system",
      },
    ],
    source: {
      site: entry.organizationId,
      observer: {
        identifier: { system: APPLICATION_SYSTEM, value: "sancho" },
        display: "Sancho",
      },
    },
    ...(entry.caseId === undefined
      ? {}
      : {
          entity: [
            {
              what: { reference: `Patient/${entry.caseId}` },
              type: { system: ENTITY_SYSTEM, code: "case" },
            },
          ],
        }),
  };
}

/** One ledger row as a FHIR R4 Provenance resource targeting its AuditEvent. */
export function toFhirProvenance(entry: AuditExportEntry): FhirResource {
  const entities: Record<string, unknown>[] = [];
  if (entry.prevHash !== undefined) {
    entities.push({
      role: "derivation",
      what: identifierReference(LEDGER_PREV_SYSTEM, entry.prevHash),
    });
  }
  if (entry.hash !== undefined) {
    entities.push({
      role: "source",
      what: identifierReference(LEDGER_HASH_SYSTEM, entry.hash),
    });
  }
  return {
    resourceType: "Provenance",
    id: `prov-${entry.eventId}`,
    meta: {
      ...(entry.seq === undefined ? {} : { versionId: String(entry.seq) }),
      tag: [{ system: LEDGER_TAG_SYSTEM, code: entry.action }],
    },
    target: [{ reference: `AuditEvent/${entry.eventId}` }],
    recorded: entry.atISO,
    activity: {
      coding: [{ system: AUDIT_ACTION_SYSTEM, code: entry.action }],
    },
    agent: [
      {
        type: {
          coding: [{ system: PARTICIPANT_TYPE_SYSTEM, code: provenanceAgentType(entry.actorType) }],
        },
        who: {
          identifier: { system: ACTOR_SYSTEM, value: entry.actorId },
          display: entry.actorType,
        },
      },
    ],
    ...(entities.length === 0 ? {} : { entity: entities }),
  };
}

/**
 * Builds a FHIR R4 collection Bundle with one AuditEvent and one Provenance
 * per ledger entry. `timestamp` is the export time (server clock).
 */
export function toFhirAuditExportBundle(
  entries: readonly AuditExportEntry[],
  options: { readonly timestamp: string },
): FhirAuditExportBundle {
  const bundleEntries: FhirBundleEntry[] = [];
  for (const entry of entries) {
    const auditEvent = toFhirAuditEvent(entry);
    const provenance = toFhirProvenance(entry);
    const eventUuid = UUID_PATTERN.test(entry.eventId) ? entry.eventId.toLowerCase() : derivedUuid(entry.eventId, 0x55);
    const provenanceUuid = derivedUuid(entry.eventId, 0x66);
    bundleEntries.push({ fullUrl: `urn:uuid:${eventUuid}`, resource: auditEvent });
    bundleEntries.push({ fullUrl: `urn:uuid:${provenanceUuid}`, resource: provenance });
  }
  return {
    resourceType: "Bundle",
    type: "collection",
    timestamp: options.timestamp,
    entry: bundleEntries,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasReference(value: unknown): boolean {
  return (
    isRecord(value) &&
    ((typeof value.reference === "string" && value.reference.length > 0) ||
      (isRecord(value.identifier) && typeof value.identifier.value === "string"))
  );
}

/**
 * Structural checks for an audit export bundle. Never returns resource values,
 * so health data cannot leak through a validation message.
 */
export function validateFhirAuditExportBundle(bundle: unknown): FhirProblem[] {
  const problems: FhirProblem[] = [];
  if (!isRecord(bundle)) return [{ path: "bundle", message: "not an object" }];
  if (bundle.resourceType !== "Bundle") problems.push({ path: "resourceType", message: "must be Bundle" });
  if (bundle.type !== "collection") problems.push({ path: "type", message: "must be collection" });
  if (typeof bundle.timestamp !== "string" || Number.isNaN(Date.parse(bundle.timestamp))) {
    problems.push({ path: "timestamp", message: "must be an instant" });
  }
  if (!Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    problems.push({ path: "entry", message: "needs at least one entry" });
    return problems;
  }
  const auditIds = new Set<string>();
  bundle.entry.forEach((entry, index) => {
    const path = `entry[${index}]`;
    if (!isRecord(entry)) {
      problems.push({ path, message: "not an object" });
      return;
    }
    if (typeof entry.fullUrl === "string" && !URN_UUID.test(entry.fullUrl)) {
      problems.push({ path: `${path}.fullUrl`, message: "urn:uuid fullUrl must be a valid lowercase UUID" });
    }
    const resource = entry.resource;
    if (!isRecord(resource)) {
      problems.push({ path: `${path}.resource`, message: "missing resource" });
      return;
    }
    if (resource.resourceType === "AuditEvent") {
      if (typeof resource.id !== "string" || resource.id.length === 0) {
        problems.push({ path: `${path}.resource.id`, message: "missing" });
      } else {
        auditIds.add(resource.id);
      }
      if (!isRecord(resource.type)) problems.push({ path: `${path}.resource.type`, message: "missing" });
      if (typeof resource.recorded !== "string" || Number.isNaN(Date.parse(resource.recorded))) {
        problems.push({ path: `${path}.resource.recorded`, message: "must be an instant" });
      }
      if (
        !Array.isArray(resource.agent) ||
        resource.agent.length === 0 ||
        !resource.agent.every((agent) => isRecord(agent) && hasReference(agent.who))
      ) {
        problems.push({ path: `${path}.resource.agent`, message: "missing agent reference" });
      }
      if (!isRecord(resource.source) || !hasReference(resource.source.observer)) {
        problems.push({ path: `${path}.resource.source`, message: "missing source observer" });
      }
    } else if (resource.resourceType === "Provenance") {
      if (!Array.isArray(resource.target) || resource.target.length === 0) {
        problems.push({ path: `${path}.resource.target`, message: "missing target" });
      }
      if (typeof resource.recorded !== "string" || Number.isNaN(Date.parse(resource.recorded))) {
        problems.push({ path: `${path}.resource.recorded`, message: "must be an instant" });
      }
      if (!Array.isArray(resource.agent) || resource.agent.length === 0) {
        problems.push({ path: `${path}.resource.agent`, message: "missing agent" });
      }
      if (Array.isArray(resource.entity)) {
        resource.entity.forEach((entity, entityIndex) => {
          if (!isRecord(entity) || !hasReference(entity.what)) {
            problems.push({ path: `${path}.resource.entity[${entityIndex}].what`, message: "missing reference" });
          }
        });
      }
    } else {
      problems.push({ path: `${path}.resource.resourceType`, message: "must be AuditEvent or Provenance" });
    }
  });
  bundle.entry.forEach((entry, index) => {
    if (!isRecord(entry) || !isRecord(entry.resource) || entry.resource.resourceType !== "Provenance") return;
    const targets = Array.isArray(entry.resource.target) ? entry.resource.target : [];
    for (const target of targets) {
      if (isRecord(target) && typeof target.reference === "string" && target.reference.startsWith("AuditEvent/")) {
        const id = target.reference.slice("AuditEvent/".length);
        if (!auditIds.has(id)) {
          problems.push({ path: `entry[${index}].resource.target`, message: "target AuditEvent is missing" });
        }
      }
    }
  });
  return problems;
}
