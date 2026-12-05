import type { FhirResource } from "../fhir.js";
import {
  FhirStoreError,
  assertFhirResource,
  fhirResourceKey,
  parseFhirWriteContext,
  stampWriteContext,
  type FhirResourceVersion,
  type FhirSearchParams,
  type FhirStore,
  type FhirTransactionEntry,
  type FhirWriteContext,
  type StoredFhirResource,
} from "./port.js";
import { matchesFhirSearch } from "./search.js";

/**
 * Deterministic in-memory FHIR store for tests and the offline demo path.
 * It implements the real filter and versioning semantics of the port —
 * search actually filters, updates append versions and never mutate
 * history — so tests against it prove behaviour, not just round-trips.
 * Every read returns a deep copy: mutating a returned resource cannot
 * alter stored history. It performs no I/O.
 */
export class InMemoryFhirStore implements FhirStore {
  readonly storeId = "inmemory" as const;
  private readonly versions = new Map<string, FhirResourceVersion[]>();

  private clone(resource: FhirResource): FhirResource {
    return JSON.parse(JSON.stringify(resource)) as FhirResource;
  }

  private latest(key: string): FhirResourceVersion | undefined {
    const list = this.versions.get(key);
    return list?.[list.length - 1];
  }

  private append(
    key: string,
    resource: FhirResource,
    context: FhirWriteContext,
  ): StoredFhirResource {
    const list = this.versions.get(key) ?? [];
    const seq = list.length + 1;
    const versionId = String(seq);
    const stored: FhirResourceVersion = {
      resource: stampWriteContext(this.clone(resource), context, versionId),
      versionId,
      lastUpdated: context.atISO,
      seq,
    };
    this.versions.set(key, [...list, stored]);
    return { resource: this.clone(stored.resource), versionId, lastUpdated: stored.lastUpdated };
  }

  async create(resource: FhirResource, context: FhirWriteContext): Promise<StoredFhirResource> {
    const ctx = parseFhirWriteContext(context);
    assertFhirResource(resource);
    const key = fhirResourceKey(resource.resourceType, resource.id);
    if (this.versions.has(key)) {
      throw new FhirStoreError("already_exists", `${resource.resourceType}/${resource.id} already exists`);
    }
    return this.append(key, resource, ctx);
  }

  async read(resourceType: string, id: string): Promise<StoredFhirResource | null> {
    const found = this.latest(fhirResourceKey(resourceType, id));
    if (found === undefined) {
      return null;
    }
    return { resource: this.clone(found.resource), versionId: found.versionId, lastUpdated: found.lastUpdated };
  }

  async vread(resourceType: string, id: string, versionId: string): Promise<StoredFhirResource | null> {
    const list = this.versions.get(fhirResourceKey(resourceType, id)) ?? [];
    const found = list.find((version) => version.versionId === versionId);
    if (found === undefined) {
      return null;
    }
    return { resource: this.clone(found.resource), versionId: found.versionId, lastUpdated: found.lastUpdated };
  }

  async update(
    resourceType: string,
    id: string,
    resource: FhirResource,
    context: FhirWriteContext,
  ): Promise<StoredFhirResource> {
    const ctx = parseFhirWriteContext(context);
    assertFhirResource(resource);
    if (resource.resourceType !== resourceType || resource.id !== id) {
      throw new FhirStoreError("id_mismatch", "update resource id does not match the target id");
    }
    const key = fhirResourceKey(resourceType, id);
    if (!this.versions.has(key)) {
      throw new FhirStoreError("not_found", `${resourceType}/${id} does not exist`);
    }
    return this.append(key, resource, ctx);
  }

  async search(params: FhirSearchParams): Promise<readonly StoredFhirResource[]> {
    const results: StoredFhirResource[] = [];
    for (const list of this.versions.values()) {
      const latest = list[list.length - 1];
      if (latest === undefined) {
        continue;
      }
      if (!matchesFhirSearch(latest.resource, params)) {
        continue;
      }
      results.push({
        resource: this.clone(latest.resource),
        versionId: latest.versionId,
        lastUpdated: latest.lastUpdated,
      });
    }
    results.sort((a, b) => {
      const left = `${a.resource.resourceType}/${a.resource.id}`;
      const right = `${b.resource.resourceType}/${b.resource.id}`;
      return left < right ? -1 : left > right ? 1 : 0;
    });
    return results;
  }

  async submitTransaction(
    entries: readonly FhirTransactionEntry[],
    context: FhirWriteContext,
  ): Promise<readonly StoredFhirResource[]> {
    const ctx = parseFhirWriteContext(context);
    // Validate every entry before applying any: a transaction either
    // lands whole or not at all.
    const seen = new Set<string>();
    for (const entry of entries) {
      assertFhirResource(entry.resource);
      const key = fhirResourceKey(entry.resource.resourceType, entry.resource.id);
      if (seen.has(key)) {
        throw new FhirStoreError("already_exists", `${key} appears twice in one transaction`);
      }
      seen.add(key);
      const exists = this.versions.has(key);
      if (entry.method === "create" && exists) {
        throw new FhirStoreError("already_exists", `${key} already exists`);
      }
      if (entry.method === "update" && !exists) {
        throw new FhirStoreError("not_found", `${key} does not exist`);
      }
    }
    return entries.map((entry) =>
      this.append(fhirResourceKey(entry.resource.resourceType, entry.resource.id), entry.resource, ctx),
    );
  }

  async history(resourceType: string, id: string): Promise<readonly FhirResourceVersion[]> {
    const list = this.versions.get(fhirResourceKey(resourceType, id));
    if (list === undefined || list.length === 0) {
      throw new FhirStoreError("not_found", `${resourceType}/${id} does not exist`);
    }
    return list.map((version) => ({
      resource: this.clone(version.resource),
      versionId: version.versionId,
      lastUpdated: version.lastUpdated,
      seq: version.seq,
    }));
  }
}
