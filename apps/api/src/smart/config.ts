import { parseSmartScopes, SmartScopeError, type ParsedSmartScope } from "./scopes.js";

export interface SmartClient {
  readonly clientId: string;
  readonly redirectUris: readonly string[];
  readonly scopes?: readonly string[];
  readonly confidential: boolean;
  readonly clientSecret?: string;
  readonly organizationId?: string;
}

export interface SmartLaunchContext {
  readonly patient: string;
  readonly encounter?: string;
  readonly fhirUser?: string;
  readonly organizationId?: string;
}

export class SmartConfigError extends Error {}

function isSecureRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    const loopback =
      url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
    return (
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.hash.length === 0 &&
      (url.protocol === "https:" || (url.protocol === "http:" && loopback))
    );
  } catch {
    return false;
  }
}

const CLIENT_ID = /^[A-Za-z0-9._-]{3,128}$/u;

/** Parses owner-supplied SMART client registrations; secrets are server-side only and never echoed. */
export function parseSmartClientsJson(raw: string | undefined): readonly SmartClient[] {
  if (raw === undefined || raw.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SmartConfigError("SMART_CLIENTS_JSON is not valid JSON");
  }
  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as Record<string, unknown>).clients)
      ? ((parsed as Record<string, unknown>).clients as unknown[])
      : null;
  if (list === null || list.length === 0 || list.length > 64) {
    throw new SmartConfigError("SMART_CLIENTS_JSON must contain between 1 and 64 client registrations");
  }
  const seen = new Set<string>();
  const clients: SmartClient[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new SmartConfigError("SMART_CLIENTS_JSON contains a malformed client");
    }
    const record = entry as Record<string, unknown>;
    const clientId = typeof record.clientId === "string" ? record.clientId.trim() : "";
    if (!CLIENT_ID.test(clientId)) throw new SmartConfigError("SMART_CLIENTS_JSON has an invalid clientId");
    if (seen.has(clientId)) throw new SmartConfigError("SMART_CLIENTS_JSON has a duplicate clientId");
    seen.add(clientId);
    const redirectRaw = record.redirectUris;
    if (!Array.isArray(redirectRaw) || redirectRaw.length === 0 || redirectRaw.length > 16) {
      throw new SmartConfigError("SMART_CLIENTS_JSON client must declare 1-16 redirectUris");
    }
    const redirectUris: string[] = [];
    for (const candidate of redirectRaw) {
      if (typeof candidate !== "string" || !isSecureRedirect(candidate)) {
        throw new SmartConfigError("SMART_CLIENTS_JSON redirectUris must be absolute https (loopback http allowed)");
      }
      if (!redirectUris.includes(candidate)) redirectUris.push(candidate);
    }
    let scopes: readonly string[] | undefined;
    if (record.scopes !== undefined) {
      if (!Array.isArray(record.scopes) || record.scopes.some((scope) => typeof scope !== "string")) {
        throw new SmartConfigError("SMART_CLIENTS_JSON scopes must be an array of scope strings");
      }
      const scopeList = record.scopes as string[];
      for (const scope of scopeList) {
        try {
          parseSmartScopes(scope);
        } catch (error) {
          if (error instanceof SmartScopeError) {
            throw new SmartConfigError("SMART_CLIENTS_JSON scopes must be valid SMART scopes");
          }
          throw error;
        }
      }
      scopes = scopeList;
    }
    const clientSecret = typeof record.clientSecret === "string" && record.clientSecret.length > 0 ? record.clientSecret : undefined;
    const confidential = record.confidential === true || clientSecret !== undefined;
    if (confidential && clientSecret === undefined) {
      throw new SmartConfigError("SMART_CLIENTS_JSON confidential clients require clientSecret");
    }
    if (record.confidential === false && clientSecret !== undefined) {
      throw new SmartConfigError("SMART_CLIENTS_JSON public clients must not carry clientSecret");
    }
    const organizationId = typeof record.organizationId === "string" && record.organizationId.trim().length > 0 ? record.organizationId.trim() : undefined;
    clients.push({
      clientId,
      redirectUris,
      ...(scopes === undefined ? {} : { scopes }),
      confidential,
      ...(clientSecret === undefined ? {} : { clientSecret }),
      ...(organizationId === undefined ? {} : { organizationId }),
    });
  }
  return clients;
}

/** Parses owner-supplied EHR launch contexts (launch token -> patient/encounter/fhirUser). */
export function parseSmartLaunchContextsJson(raw: string | undefined): Readonly<Record<string, SmartLaunchContext>> {
  if (raw === undefined || raw.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SmartConfigError("SMART_LAUNCH_CONTEXT_JSON is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new SmartConfigError("SMART_LAUNCH_CONTEXT_JSON must be an object keyed by launch token");
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > 128) throw new SmartConfigError("SMART_LAUNCH_CONTEXT_JSON has too many contexts");
  const contexts: Record<string, SmartLaunchContext> = {};
  for (const [launch, value] of entries) {
    if (launch.trim().length < 8 || launch.length > 256) {
      throw new SmartConfigError("SMART_LAUNCH_CONTEXT_JSON launch tokens must be 8-256 characters");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new SmartConfigError("SMART_LAUNCH_CONTEXT_JSON contains a malformed context");
    }
    const record = value as Record<string, unknown>;
    const patient = typeof record.patient === "string" ? record.patient.trim() : "";
    if (patient.length === 0 || patient.length > 128) {
      throw new SmartConfigError("SMART_LAUNCH_CONTEXT_JSON context requires a patient id");
    }
    const optional = (field: "encounter" | "fhirUser" | "organizationId"): string | undefined => {
      const rawValue = record[field];
      if (rawValue === undefined) return undefined;
      if (typeof rawValue !== "string" || rawValue.trim().length === 0 || rawValue.length > 256) {
        throw new SmartConfigError(`SMART_LAUNCH_CONTEXT_JSON ${field} must be a non-empty string`);
      }
      return rawValue.trim();
    };
    contexts[launch] = {
      patient,
      ...(optional("encounter") === undefined ? {} : { encounter: optional("encounter")! }),
      ...(optional("fhirUser") === undefined ? {} : { fhirUser: optional("fhirUser")! }),
      ...(optional("organizationId") === undefined ? {} : { organizationId: optional("organizationId")! }),
    };
  }
  return contexts;
}

export function clientAllowsScopes(client: SmartClient, requested: readonly ParsedSmartScope[]): boolean {
  if (client.scopes === undefined) return true;
  const allowed = client.scopes.flatMap((scope) => parseSmartScopes(scope));
  return requested.every((candidate) => allowed.some((grant) => {
    if (grant.kind === "special" || candidate.kind === "special") {
      return grant.kind === "special" && candidate.kind === "special" && grant.name === candidate.name;
    }
    return (
      grant.kind === candidate.kind &&
      (grant.resource === "*" || grant.resource === candidate.resource) &&
      [...(candidate.permissions ?? "")].every((perm) => (grant.permissions ?? "").includes(perm))
    );
  }));
}
