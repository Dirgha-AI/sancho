import type { FhirResource } from "../fhir.js";
import { ABHA_IDENTIFIER_SYSTEM, fhirReferenceId, type FhirSearchParams } from "./port.js";

/**
 * The port's search semantics, written once and shared by every concrete
 * store (sancho-M8). A store that filters differently from this function is
 * not a second opinion; it is a bug. Keep it pure: no I/O, no ordering.
 */

export function matchesFhirSearch(resource: FhirResource, params: FhirSearchParams): boolean {
  if (params.resourceType !== undefined && resource.resourceType !== params.resourceType) {
    return false;
  }
  if (params.abhaNumber !== undefined && params.abhaNumber.trim().length > 0) {
    if (!hasAbhaNumber(resource, params.abhaNumber)) {
      return false;
    }
  }
  if (params.patientId !== undefined && !belongsToPatient(resource, params.patientId)) {
    return false;
  }
  if (params.dateFrom !== undefined || params.dateTo !== undefined) {
    const at = resourceDate(resource);
    if (at === undefined) {
      return false;
    }
    if (params.dateFrom !== undefined && at < boundStart(params.dateFrom)) {
      return false;
    }
    if (params.dateTo !== undefined && at > boundEnd(params.dateTo)) {
      return false;
    }
  }
  return true;
}

function referenceOf(value: unknown): string | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const reference = (value as Record<string, unknown>).reference;
    return typeof reference === "string" ? reference : undefined;
  }
  return undefined;
}

function belongsToPatient(resource: FhirResource, patientId: string): boolean {
  if (resource.resourceType === "Patient") {
    return resource.id === patientId;
  }
  for (const field of ["subject", "patient"] as const) {
    const reference = referenceOf(resource[field]);
    if (reference !== undefined && fhirReferenceId(reference) === patientId) {
      return true;
    }
  }
  return false;
}

function hasAbhaNumber(resource: FhirResource, abhaNumber: string): boolean {
  if (resource.resourceType !== "Patient" || !Array.isArray(resource.identifier)) {
    return false;
  }
  return resource.identifier.some((identifier) => {
    if (typeof identifier !== "object" || identifier === null || Array.isArray(identifier)) {
      return false;
    }
    const entry = identifier as Record<string, unknown>;
    return entry.system === ABHA_IDENTIFIER_SYSTEM && entry.value === abhaNumber;
  });
}

function resourceDate(resource: FhirResource): string | undefined {
  const period = resource.period;
  if (typeof period === "object" && period !== null && !Array.isArray(period)) {
    const start = (period as Record<string, unknown>).start;
    if (typeof start === "string") {
      return start;
    }
  }
  for (const field of ["effectiveDateTime", "authoredOn", "recorded", "date", "dateTime"] as const) {
    const value = resource[field];
    if (typeof value === "string") {
      return value;
    }
  }
  const meta = resource.meta;
  if (typeof meta === "object" && meta !== null && !Array.isArray(meta)) {
    const lastUpdated = (meta as Record<string, unknown>).lastUpdated;
    if (typeof lastUpdated === "string") {
      return lastUpdated;
    }
  }
  return undefined;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function boundStart(bound: string): string {
  return DATE_ONLY.test(bound) ? `${bound}T00:00:00.000Z` : bound;
}

function boundEnd(bound: string): string {
  return DATE_ONLY.test(bound) ? `${bound}T23:59:59.999Z` : bound;
}
