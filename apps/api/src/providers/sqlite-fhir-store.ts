import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  FhirStoreError,
  assertFhirResource,
  fhirResourceKey,
  matchesFhirSearch,
  parseFhirWriteContext,
  stampWriteContext,
  type FhirResource,
  type FhirResourceVersion,
  type FhirSearchParams,
  type FhirStore,
  type FhirTransactionEntry,
  type FhirWriteContext,
  type StoredFhirResource,
} from "@sancho/core";

/**
 * Durable FHIR store for the clinic box (sancho-M8, rehearsal finding F3).
 *
 * Integrated, not built (POLICY.md): this is the `FhirStore` port pointed at
 * SQLite, which is part of Node itself (`node:sqlite`) and already backs the
 * box's case store — no new dependency, no new licence row. It is not a FHIR
 * server: no REST surface, no terminology service, no search implementation
 * beyond the port's patient/date filters, which it shares with the in-memory
 * store (`matchesFhirSearch`) so the two cannot disagree. Medplum and HAPI FHIR
 * remain the hosted-server candidates in docs/fhir-store-decision.md; the
 * clinic box runs this adapter until that decision lands.
 *
 * Updates append a version and never mutate history. A corrupt file refuses to
 * open with `store_corrupt` rather than serving partial data.
 */

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS fhir_resources (
    resource_type TEXT NOT NULL,
    id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq > 0),
    version_id TEXT NOT NULL,
    last_updated TEXT NOT NULL,
    resource_json TEXT NOT NULL,
    PRIMARY KEY (resource_type, id, seq),
    UNIQUE (resource_type, id, version_id)
  );
  CREATE INDEX IF NOT EXISTS fhir_resources_key_idx ON fhir_resources (resource_type, id, seq DESC);
`;

type Row = Record<string, SQLInputValue> | undefined;

function corrupt(message: string): FhirStoreError {
  return new FhirStoreError("store_corrupt", message);
}

function storedResource(row: Record<string, SQLInputValue>): StoredFhirResource & { seq: number } {
  const json = row.resource_json;
  const versionId = row.version_id;
  const lastUpdated = row.last_updated;
  if (typeof json !== "string" || typeof versionId !== "string" || typeof lastUpdated !== "string") {
    throw corrupt("a stored FHIR resource row is not text");
  }
  let resource: FhirResource;
  try {
    resource = JSON.parse(json) as FhirResource;
  } catch {
    throw corrupt("a stored FHIR resource is not valid JSON");
  }
  return { resource, versionId, lastUpdated, seq: Number(row.seq) };
}

function publicCopy(stored: StoredFhirResource): StoredFhirResource {
  return { resource: stored.resource, versionId: stored.versionId, lastUpdated: stored.lastUpdated };
}

const LATEST_SQL = `
  SELECT resource_type, id, seq, version_id, last_updated, resource_json
  FROM fhir_resources AS r
  WHERE seq = (
    SELECT MAX(seq) FROM fhir_resources AS latest
    WHERE latest.resource_type = r.resource_type AND latest.id = r.id
  )
`;

export class SqliteFhirStore implements FhirStore {
  readonly storeId = "sqlite" as const;
  private readonly db: DatabaseSync;

  constructor(path: string) {
    const location = path === ":memory:" ? path : resolve(path);
    if (location !== ":memory:") mkdirSync(dirname(location), { recursive: true });
    try {
      this.db = new DatabaseSync(location, { enableForeignKeyConstraints: true });
    } catch (error) {
      throw corrupt(`the FHIR store database could not be opened (${error instanceof Error ? error.message : "unknown"})`);
    }
    try {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA synchronous = FULL");
      this.db.exec("PRAGMA busy_timeout = 5000");
      this.db.exec(SCHEMA);
      if (this.integrityCheck() !== "ok") {
        throw corrupt("the FHIR store database failed its integrity check");
      }
    } catch (error) {
      this.db.close();
      throw error instanceof FhirStoreError ? error : corrupt("the FHIR store database is unusable");
    }
    if (location !== ":memory:") chmodSync(location, 0o600);
  }

  close(): void {
    this.db.close();
  }

  /** SQLite's integrity report for the whole database, or "ok". */
  integrityCheck(): string {
    try {
      const row = this.db.prepare("PRAGMA integrity_check").get();
      if (row === undefined) return "invalid";
      return String(Object.values(row)[0] ?? "invalid");
    } catch {
      return "invalid";
    }
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Preserve the original failure.
      }
      throw error;
    }
  }

  private latestRow(resourceType: string, id: string): Row {
    return this.db
      .prepare(
        `SELECT seq, version_id, last_updated, resource_json FROM fhir_resources
         WHERE resource_type = ? AND id = ? ORDER BY seq DESC LIMIT 1`,
      )
      .get(resourceType, id);
  }

  private exists(resourceType: string, id: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM fhir_resources WHERE resource_type = ? AND id = ? LIMIT 1")
        .get(resourceType, id) !== undefined
    );
  }

  private append(resource: FhirResource, context: FhirWriteContext): StoredFhirResource {
    const row = this.latestRow(resource.resourceType, resource.id);
    const seq = row === undefined ? 1 : Number(row.seq) + 1;
    const versionId = String(seq);
    const stamped = stampWriteContext(resource, context, versionId);
    this.db
      .prepare(
        `INSERT INTO fhir_resources (resource_type, id, seq, version_id, last_updated, resource_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(resource.resourceType, resource.id, seq, versionId, context.atISO, JSON.stringify(stamped));
    return { resource: stamped, versionId, lastUpdated: context.atISO };
  }

  async create(resource: FhirResource, context: FhirWriteContext): Promise<StoredFhirResource> {
    const ctx = parseFhirWriteContext(context);
    assertFhirResource(resource);
    return this.transaction(() => {
      if (this.exists(resource.resourceType, resource.id)) {
        throw new FhirStoreError(
          "already_exists",
          `${resource.resourceType}/${resource.id} already exists`,
        );
      }
      return this.append(resource, ctx);
    });
  }

  async read(resourceType: string, id: string): Promise<StoredFhirResource | null> {
    const row = this.latestRow(resourceType, id);
    return row === undefined ? null : publicCopy(storedResource(row));
  }

  async vread(resourceType: string, id: string, versionId: string): Promise<StoredFhirResource | null> {
    const row = this.db
      .prepare(
        `SELECT seq, version_id, last_updated, resource_json FROM fhir_resources
         WHERE resource_type = ? AND id = ? AND version_id = ?`,
      )
      .get(resourceType, id, versionId);
    return row === undefined ? null : publicCopy(storedResource(row));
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
    return this.transaction(() => {
      if (!this.exists(resourceType, id)) {
        throw new FhirStoreError("not_found", `${resourceType}/${id} does not exist`);
      }
      return this.append(resource, ctx);
    });
  }

  async search(params: FhirSearchParams): Promise<readonly StoredFhirResource[]> {
    const rows = this.db.prepare(LATEST_SQL).all();
    const results: StoredFhirResource[] = [];
    for (const row of rows) {
      const stored = storedResource(row);
      if (!matchesFhirSearch(stored.resource, params)) {
        continue;
      }
      results.push(publicCopy(stored));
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
    return this.transaction(() => {
      const seen = new Set<string>();
      for (const entry of entries) {
        assertFhirResource(entry.resource);
        const key = fhirResourceKey(entry.resource.resourceType, entry.resource.id);
        if (seen.has(key)) {
          throw new FhirStoreError("already_exists", `${key} appears twice in one transaction`);
        }
        seen.add(key);
        const exists = this.exists(entry.resource.resourceType, entry.resource.id);
        if (entry.method === "create" && exists) {
          throw new FhirStoreError("already_exists", `${key} already exists`);
        }
        if (entry.method === "update" && !exists) {
          throw new FhirStoreError("not_found", `${key} does not exist`);
        }
      }
      return entries.map((entry) => this.append(entry.resource, ctx));
    });
  }

  async history(resourceType: string, id: string): Promise<readonly FhirResourceVersion[]> {
    const rows = this.db
      .prepare(
        `SELECT seq, version_id, last_updated, resource_json FROM fhir_resources
         WHERE resource_type = ? AND id = ? ORDER BY seq ASC`,
      )
      .all(resourceType, id);
    if (rows.length === 0) {
      throw new FhirStoreError("not_found", `${resourceType}/${id} does not exist`);
    }
    return rows.map((row) => storedResource(row));
  }
}

export function createSqliteFhirStore(path: string): SqliteFhirStore {
  return new SqliteFhirStore(path);
}
