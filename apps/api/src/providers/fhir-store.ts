import {
  ABHA_IDENTIFIER_SYSTEM,
  FhirStoreError,
  parseFhirWriteContext,
  type FhirResource,
  type FhirSearchParams,
  type FhirStore,
  type FhirTransactionEntry,
  type FhirWriteContext,
  type StoredFhirResource,
} from "@sancho/core";
import { createSqliteFhirStore } from "./sqlite-fhir-store.js";

/**
 * HTTP implementation of the FHIR store port (sancho-M6). This module is
 * the only place Sancho code speaks FHIR REST; the port in @sancho/core
 * never imports it. The adapter is a client skeleton for a maintained
 * open-source FHIR R4 server (Medplum or HAPI FHIR — deployment decision
 * drafted in docs/fhir-store-decision.md, not executed): it is constructed
 * only with an explicit base URL, and no live server is contacted by this
 * milestone. Contract tests run against a local fake fetch handler.
 *
 * Integrated, not built (POLICY.md): the FHIR server, its storage, search
 * and terminology services stay upstream. Sancho owns the mapping,
 * provenance and versioning rules around the port. The transport here is
 * the platform fetch behind an injected seam — no vendor SDK is adopted
 * until the deployment decision lands, because an SDK would bind the port
 * to one server's shape before that decision exists. With no server
 * configured, `createFhirStoreFromEnv` can hand back the box's durable
 * SQLite store instead (sancho-M8, finding F3) — same port, no REST.
 */

export class HttpFhirStoreConfigError extends Error {
  readonly missing: readonly string[];

  constructor(missing: readonly string[], detail?: string) {
    super(detail ?? `FHIR store config missing: ${missing.join(", ")}`);
    this.name = "HttpFhirStoreConfigError";
    this.missing = missing;
  }
}

export interface HttpFhirStoreConfig {
  readonly baseUrl: string;
  readonly accessToken?: string;
}

const ENV_NAMES = {
  baseUrl: "FHIR_STORE_BASE_URL",
  accessToken: "FHIR_STORE_ACCESS_TOKEN",
} as const;

export interface FhirFetchResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export type FhirFetch = (
  url: string,
  init: { readonly method: string; readonly headers: Record<string, string>; readonly body?: string },
) => Promise<FhirFetchResponse>;

function defaultFetch(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<FhirFetchResponse> {
  return globalThis.fetch(url, init);
}

function isFhirBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.search.length === 0 &&
      url.hash.length === 0
    );
  } catch {
    return false;
  }
}

/**
 * Resolves FHIR store config from an env record. No variables set means no
 * HTTP store (`null`; the caller may then open the box's SQLite store or
 * fall back to InMemoryFhirStore). A token
 * without a base URL, or an invalid base URL, fails closed by variable
 * name: the error lists variable names and never any value.
 */
export function resolveHttpFhirStoreConfig(
  env: Readonly<Record<string, string | undefined>>,
): HttpFhirStoreConfig | null {
  const baseUrl = (env[ENV_NAMES.baseUrl] ?? "").trim();
  const accessToken = (env[ENV_NAMES.accessToken] ?? "").trim();
  if (baseUrl.length === 0 && accessToken.length === 0) {
    return null;
  }
  if (baseUrl.length === 0) {
    throw new HttpFhirStoreConfigError([ENV_NAMES.baseUrl]);
  }
  if (!isFhirBaseUrl(baseUrl)) {
    throw new HttpFhirStoreConfigError(
      [ENV_NAMES.baseUrl],
      `${ENV_NAMES.baseUrl} must be an http(s) base URL without credentials, query or fragment`,
    );
  }
  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    ...(accessToken.length > 0 ? { accessToken } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorForStatus(status: number, operation: string): FhirStoreError {
  if (status === 404) {
    return new FhirStoreError("not_found", `${operation} was not found on the FHIR server`);
  }
  if (status === 409 || status === 412) {
    return new FhirStoreError("already_exists", `${operation} conflicts with the version on the FHIR server`);
  }
  if (status === 400 || status === 422) {
    return new FhirStoreError("validation_failed", `${operation} was rejected by the FHIR server`);
  }
  return new FhirStoreError("transport_failed", `${operation} failed with status ${status}`);
}

function parseLocation(location: string | null): { id?: string; versionId?: string } {
  if (location === null || location.trim().length === 0) {
    return {};
  }
  const segments = location.replace(/^https?:\/\/[^/]+/, "").split("/").filter((part) => part.length > 0);
  const historyIndex = segments.indexOf("_history");
  if (historyIndex >= 2) {
    return { id: segments[historyIndex - 1], versionId: segments[historyIndex + 1] };
  }
  if (segments.length >= 2) {
    return { id: segments[segments.length - 1] };
  }
  return {};
}

function versionFrom(response: FhirFetchResponse, resource: FhirResource): string {
  const etag = response.headers.get("etag");
  if (etag !== null) {
    const match = /"([^"]+)"/.exec(etag);
    if (match?.[1] !== undefined) {
      return match[1].replace(/^W\//, "");
    }
  }
  const meta = resource.meta;
  if (isRecord(meta) && typeof meta.versionId === "string") {
    return meta.versionId;
  }
  return parseLocation(response.headers.get("location")).versionId ?? "1";
}

function lastUpdatedOf(resource: FhirResource, fallbackISO: string): string {
  const meta = resource.meta;
  return isRecord(meta) && typeof meta.lastUpdated === "string" ? meta.lastUpdated : fallbackISO;
}

export class HttpFhirStore implements FhirStore {
  readonly storeId = "http-fhir" as const;
  private readonly config: HttpFhirStoreConfig;
  private readonly fetchFn: FhirFetch;

  constructor(config: HttpFhirStoreConfig, fetchFn: FhirFetch = defaultFetch) {
    const baseUrl = config.baseUrl.trim();
    if (baseUrl.length === 0 || !isFhirBaseUrl(baseUrl)) {
      throw new HttpFhirStoreConfigError(
        [ENV_NAMES.baseUrl],
        `${ENV_NAMES.baseUrl} must be an http(s) base URL without credentials, query or fragment`,
      );
    }
    this.config = { baseUrl: baseUrl.replace(/\/+$/, ""), ...(config.accessToken?.trim() ? { accessToken: config.accessToken.trim() } : {}) };
    this.fetchFn = fetchFn;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ response: FhirFetchResponse; payload: unknown }> {
    const headers: Record<string, string> = { accept: "application/fhir+json" };
    if (this.config.accessToken !== undefined) {
      headers.authorization = `Bearer ${this.config.accessToken}`;
    }
    if (body !== undefined) {
      headers["content-type"] = "application/fhir+json";
    }
    let response: FhirFetchResponse;
    try {
      response = await this.fetchFn(`${this.config.baseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new FhirStoreError("transport_failed", "the FHIR server could not be reached");
    }
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    return { response, payload };
  }

  private storedFrom(
    response: FhirFetchResponse,
    payload: unknown,
    fallback: FhirResource,
    context: FhirWriteContext,
  ): StoredFhirResource {
    const fromBody =
      isRecord(payload) && typeof payload.resourceType === "string" && typeof payload.id === "string"
        ? (payload as unknown as FhirResource)
        : undefined;
    const located = parseLocation(response.headers.get("location"));
    const resource: FhirResource =
      fromBody ??
      { ...fallback, id: located.id ?? fallback.id };
    return {
      resource,
      versionId: versionFrom(response, resource),
      lastUpdated: lastUpdatedOf(resource, context.atISO),
    };
  }

  async create(resource: FhirResource, context: FhirWriteContext): Promise<StoredFhirResource> {
    const ctx = parseFhirWriteContext(context);
    const { response, payload } = await this.request("POST", `/${resource.resourceType}`, resource);
    if (!(response.status >= 200 && response.status < 300)) {
      throw errorForStatus(response.status, "create");
    }
    return this.storedFrom(response, payload, resource, ctx);
  }

  async read(resourceType: string, id: string): Promise<StoredFhirResource | null> {
    const { response, payload } = await this.request("GET", `/${resourceType}/${id}`);
    if (response.status === 404) {
      return null;
    }
    if (!(response.status >= 200 && response.status < 300)) {
      throw errorForStatus(response.status, "read");
    }
    const resource = payload as FhirResource;
    return {
      resource,
      versionId: versionFrom(response, resource),
      lastUpdated: lastUpdatedOf(resource, "1970-01-01T00:00:00.000Z"),
    };
  }

  async vread(resourceType: string, id: string, versionId: string): Promise<StoredFhirResource | null> {
    const { response, payload } = await this.request("GET", `/${resourceType}/${id}/_history/${versionId}`);
    if (response.status === 404) {
      return null;
    }
    if (!(response.status >= 200 && response.status < 300)) {
      throw errorForStatus(response.status, "vread");
    }
    const resource = payload as FhirResource;
    return {
      resource,
      versionId: versionFrom(response, resource),
      lastUpdated: lastUpdatedOf(resource, "1970-01-01T00:00:00.000Z"),
    };
  }

  async update(
    resourceType: string,
    id: string,
    resource: FhirResource,
    context: FhirWriteContext,
  ): Promise<StoredFhirResource> {
    const ctx = parseFhirWriteContext(context);
    if (resource.resourceType !== resourceType || resource.id !== id) {
      throw new FhirStoreError("id_mismatch", "update resource id does not match the target id");
    }
    const { response, payload } = await this.request("PUT", `/${resourceType}/${id}`, resource);
    if (!(response.status >= 200 && response.status < 300)) {
      throw errorForStatus(response.status, "update");
    }
    return this.storedFrom(response, payload, resource, ctx);
  }

  async search(params: FhirSearchParams): Promise<readonly StoredFhirResource[]> {
    if (
      params.abhaNumber !== undefined &&
      params.abhaNumber.trim().length > 0 &&
      params.resourceType !== undefined &&
      params.resourceType !== "Patient"
    ) {
      // The ABHA identifier only exists on Patient; asking another type
      // for it can only return nothing, whatever the server does.
      return [];
    }
    const query = new URLSearchParams();
    if (params.abhaNumber !== undefined && params.abhaNumber.trim().length > 0) {
      query.set("identifier", `${ABHA_IDENTIFIER_SYSTEM}|${params.abhaNumber}`);
    }
    if (params.patientId !== undefined) {
      query.set(params.resourceType === "Patient" ? "_id" : "patient", params.patientId);
    }
    if (params.dateFrom !== undefined) {
      query.append("date", `ge${params.dateFrom}`);
    }
    if (params.dateTo !== undefined) {
      query.append("date", `le${params.dateTo}`);
    }
    const path = `${params.resourceType === undefined ? "/" : `/${params.resourceType}`}?${query.toString()}`;
    const { response, payload } = await this.request("GET", path);
    if (!(response.status >= 200 && response.status < 300)) {
      throw errorForStatus(response.status, "search");
    }
    const entries =
      isRecord(payload) && Array.isArray(payload.entry) ? (payload.entry as Record<string, unknown>[]) : [];
    const results: StoredFhirResource[] = [];
    for (const entry of entries) {
      if (!isRecord(entry.resource) || typeof entry.resource.resourceType !== "string") {
        continue;
      }
      const resource = entry.resource as unknown as FhirResource;
      const meta = isRecord(resource.meta) ? resource.meta : {};
      results.push({
        resource,
        versionId: typeof meta.versionId === "string" ? meta.versionId : "1",
        lastUpdated: typeof meta.lastUpdated === "string" ? meta.lastUpdated : "1970-01-01T00:00:00.000Z",
      });
    }
    return results;
  }

  async submitTransaction(
    entries: readonly FhirTransactionEntry[],
    context: FhirWriteContext,
  ): Promise<readonly StoredFhirResource[]> {
    const ctx = parseFhirWriteContext(context);
    const bundle = {
      resourceType: "Bundle",
      type: "transaction",
      entry: entries.map((entry) => ({
        fullUrl: `urn:uuid:${entry.resource.id}`,
        resource: entry.resource,
        request:
          entry.method === "create"
            ? { method: "POST", url: `${entry.resource.resourceType}` }
            : { method: "PUT", url: `${entry.resource.resourceType}/${entry.resource.id}` },
      })),
    };
    const { response, payload } = await this.request("POST", "/", bundle);
    if (!(response.status >= 200 && response.status < 300)) {
      throw errorForStatus(response.status, "transaction");
    }
    const responseEntries =
      isRecord(payload) && Array.isArray(payload.entry) ? (payload.entry as Record<string, unknown>[]) : [];
    return entries.map((entry, index) => {
      const responseEntry = responseEntries[index];
      const resource =
        isRecord(responseEntry?.resource) && typeof responseEntry.resource.resourceType === "string"
          ? (responseEntry.resource as unknown as FhirResource)
          : entry.resource;
      const meta = isRecord(resource.meta) ? resource.meta : {};
      const located = isRecord(responseEntry?.response) && typeof responseEntry.response.location === "string"
        ? parseLocation(responseEntry.response.location)
        : {};
      return {
        resource,
        versionId: (typeof meta.versionId === "string" ? meta.versionId : undefined) ?? located.versionId ?? "1",
        lastUpdated: typeof meta.lastUpdated === "string" ? meta.lastUpdated : ctx.atISO,
      };
    });
  }

  async history(
    resourceType: string,
    id: string,
  ): Promise<readonly { resource: FhirResource; versionId: string; lastUpdated: string; seq: number }[]> {
    const { response, payload } = await this.request("GET", `/${resourceType}/${id}/_history`);
    if (response.status === 404) {
      throw new FhirStoreError("not_found", `${resourceType}/${id} does not exist`);
    }
    if (!(response.status >= 200 && response.status < 300)) {
      throw errorForStatus(response.status, "history");
    }
    const entries =
      isRecord(payload) && Array.isArray(payload.entry) ? (payload.entry as Record<string, unknown>[]) : [];
    // Servers return history newest-first; the port contract is
    // oldest-first, so reverse. Sequence numbers follow the port order.
    const versions: { resource: FhirResource; versionId: string; lastUpdated: string; seq: number }[] = [];
    for (const entry of [...entries].reverse()) {
      if (!isRecord(entry.resource) || typeof entry.resource.resourceType !== "string") {
        continue;
      }
      const resource = entry.resource as unknown as FhirResource;
      const meta = isRecord(resource.meta) ? resource.meta : {};
      versions.push({
        resource,
        versionId: typeof meta.versionId === "string" ? meta.versionId : String(versions.length + 1),
        lastUpdated: typeof meta.lastUpdated === "string" ? meta.lastUpdated : "1970-01-01T00:00:00.000Z",
        seq: versions.length + 1,
      });
    }
    return versions;
  }
}

export function createHttpFhirStore(config: HttpFhirStoreConfig, fetchFn?: FhirFetch): HttpFhirStore {
  return fetchFn === undefined ? new HttpFhirStore(config) : new HttpFhirStore(config, fetchFn);
}

export interface FhirStoreEnvOptions {
  readonly fetchFn?: FhirFetch;
  /**
   * Path to the box's durable FHIR database, used only when no HTTP FHIR
   * server is configured. This is a file path supplied by the clinic
   * runtime, not an environment variable: the runtime owns box layout.
   */
  readonly clinicDatabasePath?: string;
}

/**
 * The one selection point for the FHIR store. Full env config gives an
 * HttpFhirStore; with no HTTP config and a clinic database path, a durable
 * SqliteFhirStore for the box; with neither, `null` (the caller uses
 * InMemoryFhirStore). Partial or invalid config throws by variable name.
 * Routes must call this rather than read the environment themselves.
 */
export function createFhirStoreFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: FhirStoreEnvOptions = {},
): FhirStore | null {
  const config = resolveHttpFhirStoreConfig(env);
  if (config !== null) {
    return options.fetchFn === undefined
      ? new HttpFhirStore(config)
      : new HttpFhirStore(config, options.fetchFn);
  }
  if (options.clinicDatabasePath !== undefined) {
    return createSqliteFhirStore(options.clinicDatabasePath);
  }
  return null;
}
