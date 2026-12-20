import { readFileSync } from "node:fs";
import { createAuditId, createCaseId } from "@sancho/core";
import { describe, expect, it } from "vitest";
import {
  AUDIT_LEDGER_GENESIS_HASH,
  hashAuditLedgerEntry,
  verifyAuditLedgerEntries,
  type AuditLedgerDraft,
  type AuditLedgerEntry,
} from "../src/audit/audit-ledger.js";
import {
  AUDIT_LEDGER_POSTGRES_SCHEMA,
  PostgresAuditLedgerStore,
  applyAuditLedgerPostgresSchema,
} from "../src/store/postgres-audit-ledger-store.js";
import type { PostgresPool, PostgresQueryResult } from "../src/store/postgres-rls-store.js";

// Synthetic values only. Mocked pool assertions: no live Postgres, no containers.
const ORG = "org-a";
const TS = "2026-12-19T12:00:00.000Z";
const SUBJECT = "synthetic-subject";

function draft(overrides: Partial<AuditLedgerDraft> = {}): AuditLedgerDraft {
  return {
    eventId: createAuditId(),
    atISO: TS,
    actorType: "clinician",
    actorId: SUBJECT,
    action: "cds_hook_invoked",
    organizationId: ORG,
    metadata: { rules_fired: 1 },
    ...overrides,
  };
}

function entryFor(item: AuditLedgerDraft, seq: number, prevHash: string, organizationId = ORG): AuditLedgerEntry {
  const body: Omit<AuditLedgerEntry, "hash"> = {
    seq,
    organizationId,
    eventId: item.eventId,
    prevHash,
    actorType: item.actorType,
    actorId: item.actorId,
    action: item.action,
    ...(item.caseId === undefined ? {} : { caseId: item.caseId }),
    ...(item.route === undefined ? {} : { route: item.route }),
    atISO: item.atISO,
    metadata: { ...item.metadata },
  };
  return { ...body, hash: hashAuditLedgerEntry(body) };
}

function rowFromEntry(entry: AuditLedgerEntry): Record<string, unknown> {
  return {
    organization_id: entry.organizationId,
    seq: String(entry.seq),
    event_id: entry.eventId,
    prev_hash: entry.prevHash,
    hash: entry.hash,
    actor_type: entry.actorType,
    actor_id: entry.actorId,
    action: entry.action,
    case_id: entry.caseId ?? null,
    route: entry.route ?? null,
    at_iso: entry.atISO,
    metadata: entry.metadata,
  };
}

type Scripted = PostgresQueryResult<Record<string, unknown>> | Error;

interface RecordedQuery {
  readonly sql: string;
  readonly params?: readonly unknown[];
}

class FakePool implements PostgresPool {
  readonly script: Scripted[] = [];
  readonly queries: RecordedQuery[] = [];

  enqueue(...items: Scripted[]): void {
    this.script.push(...items);
  }

  async connect(): Promise<{
    query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<PostgresQueryResult<R>>;
    release(): void;
  }> {
    return {
      query: async <R = Record<string, unknown>>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<PostgresQueryResult<R>> => {
        this.queries.push({ sql, params });
        if (
          sql === "BEGIN" ||
          sql === "COMMIT" ||
          sql === "ROLLBACK" ||
          sql.startsWith("SELECT set_config") ||
          sql.startsWith("SELECT pg_advisory_xact_lock")
        ) {
          return { rows: [], rowCount: 0 };
        }
        const next = this.script.shift();
        if (next === undefined) throw new Error(`unexpected query: ${sql}`);
        if (next instanceof Error) throw next;
        return next as PostgresQueryResult<R>;
      },
      release: (): void => undefined,
    };
  }

  async query<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<PostgresQueryResult<R>> {
    this.queries.push({ sql, params });
    return { rows: [], rowCount: 0 };
  }

  workQueries(): RecordedQuery[] {
    return this.queries.filter(
      (query) =>
        query.sql !== "BEGIN" &&
        query.sql !== "COMMIT" &&
        query.sql !== "ROLLBACK" &&
        !query.sql.startsWith("SELECT set_config") &&
        !query.sql.startsWith("SELECT pg_advisory_xact_lock"),
    );
  }
}

describe("PostgresAuditLedgerStore", () => {
  it("appends the first entry in the tenant transaction with genesis prevHash and linked hash", async () => {
    const pool = new FakePool();
    pool.enqueue({ rows: [], rowCount: 0 }, { rows: [], rowCount: 1 });
    const store = new PostgresAuditLedgerStore(pool);
    const item = draft({ caseId: createCaseId(), route: "POST /v1/cds-services/patient-view" });
    const entry = await store.append(item);

    expect(entry).toMatchObject({
      seq: 1,
      organizationId: ORG,
      eventId: item.eventId,
      prevHash: AUDIT_LEDGER_GENESIS_HASH,
      action: "cds_hook_invoked",
      metadata: { rules_fired: 1 },
    });
    expect(entry.hash).toBe(hashAuditLedgerEntry(entry));
    expect(pool.queries[0]?.sql).toBe("BEGIN");
    expect(pool.queries[1]).toEqual({
      sql: "SELECT set_config('app.tenant_id', $1, true)",
      params: [ORG],
    });
    expect(pool.queries[2]?.sql).toContain("pg_advisory_xact_lock");
    const insert = pool.queries.find((query) => query.sql.startsWith("INSERT INTO audit_ledger_events"));
    expect(insert?.params).toEqual([
      ORG,
      1,
      entry.eventId,
      AUDIT_LEDGER_GENESIS_HASH,
      entry.hash,
      "clinician",
      SUBJECT,
      "cds_hook_invoked",
      item.caseId,
      "POST /v1/cds-services/patient-view",
      TS,
      JSON.stringify({ rules_fired: 1 }),
    ]);
    expect(pool.queries.at(-1)?.sql).toBe("COMMIT");
  });

  it("links a second append to the stored head and verifies a read chain", async () => {
    const firstDraft = draft();
    const first = entryFor(firstDraft, 1, AUDIT_LEDGER_GENESIS_HASH);
    const secondDraft = draft({ action: "audit_exported", metadata: { fhir: true, count: 1 } });
    const pool = new FakePool();
    pool.enqueue(
      { rows: [rowFromEntry(first)], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [rowFromEntry(first)], rowCount: 1 },
      { rows: [rowFromEntry(first)], rowCount: 1 },
    );
    const store = new PostgresAuditLedgerStore(pool);
    const second = await store.append(secondDraft);
    expect(second.seq).toBe(2);
    expect(second.prevHash).toBe(first.hash);
    expect(second.hash).toBe(hashAuditLedgerEntry(second));

    const entries = await store.entriesFor(ORG);
    expect(entries).toEqual([first]);
    expect(await store.verify(ORG)).toEqual(
      expect.objectContaining({ ok: true, organizationId: ORG, count: 1, headHash: first.hash }),
    );
  });

  it("uses the pre-auth sentinel partition when organizationId is omitted", async () => {
    const pool = new FakePool();
    pool.enqueue({ rows: [], rowCount: 0 }, { rows: [], rowCount: 1 });
    const store = new PostgresAuditLedgerStore(pool);
    const entry = await store.append(
      draft({
        organizationId: undefined,
        actorType: "system",
        actorId: "unauthenticated",
        action: "authn_failed",
        metadata: { malformed: true },
      }),
    );
    expect(entry.organizationId).toBe("__unauthenticated__");
    expect(pool.queries[1]?.params).toEqual(["__unauthenticated__"]);
  });

  it("detects a tampered stored row as hash_mismatch and refuses to extend a broken chain", async () => {
    const item = draft();
    const good = entryFor(item, 1, AUDIT_LEDGER_GENESIS_HASH);
    const tamperedRow = { ...rowFromEntry(good), metadata: { rules_fired: 999 } };
    const pool = new FakePool();
    pool.enqueue({ rows: [tamperedRow], rowCount: 1 }, { rows: [tamperedRow], rowCount: 1 });
    const store = new PostgresAuditLedgerStore(pool);

    expect(await store.verify(ORG)).toEqual(
      expect.objectContaining({ ok: false, reason: "hash_mismatch", atSeq: 1 }),
    );
    await expect(store.append(draft())).rejects.toThrowError(/^audit ledger chain is broken$/);
    expect(pool.workQueries().some((query) => query.sql.startsWith("INSERT"))).toBe(false);
  });

  it("rejects duplicate event ids and invalid drafts before insert", async () => {
    const item = draft();
    const existing = entryFor(item, 1, AUDIT_LEDGER_GENESIS_HASH);
    const pool = new FakePool();
    pool.enqueue({ rows: [rowFromEntry(existing)], rowCount: 1 });
    const store = new PostgresAuditLedgerStore(pool);
    await expect(store.append(item)).rejects.toThrowError(/^audit ledger entry is invalid$/);
    await expect(
      store.append({ ...draft(), metadata: { note: "SYNTHETIC-MARKER" } } as unknown as AuditLedgerDraft),
    ).rejects.toThrowError(/^audit ledger entry is invalid$/);
    expect(pool.workQueries().some((query) => query.sql.startsWith("INSERT"))).toBe(false);
  });

  it("rolls back when the insert fails", async () => {
    const pool = new FakePool();
    pool.enqueue({ rows: [], rowCount: 0 }, new Error("insert failed"));
    const store = new PostgresAuditLedgerStore(pool);
    await expect(store.append(draft())).rejects.toThrowError("insert failed");
    expect(pool.queries.at(-1)?.sql).toBe("ROLLBACK");
  });
});

describe("Postgres audit ledger schema", () => {
  it("keeps deploy/db/audit-ledger.sql and the embedded schema identical (parity)", () => {
    const file = readFileSync(new URL("../../../deploy/db/audit-ledger.sql", import.meta.url), "utf8");
    const ddl = file.slice(file.indexOf("CREATE TABLE IF NOT EXISTS audit_ledger_events")).trim();
    expect(ddl).toBe(AUDIT_LEDGER_POSTGRES_SCHEMA);
    expect(AUDIT_LEDGER_POSTGRES_SCHEMA).toContain("FORCE ROW LEVEL SECURITY");
    expect(AUDIT_LEDGER_POSTGRES_SCHEMA).toContain("current_setting('app.tenant_id', true)");
    expect(AUDIT_LEDGER_POSTGRES_SCHEMA).toContain("BEFORE UPDATE OR DELETE ON audit_ledger_events");
    expect(AUDIT_LEDGER_POSTGRES_SCHEMA).toContain("GRANT SELECT, INSERT ON audit_ledger_events TO sancho_app");
  });

  it("applies the embedded DDL through the pool once", async () => {
    const pool = new FakePool();
    await applyAuditLedgerPostgresSchema(pool);
    expect(pool.queries).toEqual([{ sql: AUDIT_LEDGER_POSTGRES_SCHEMA, params: undefined }]);
  });

  it("row verifier stays pure and validates chain shape", () => {
    const first = entryFor(draft(), 1, AUDIT_LEDGER_GENESIS_HASH);
    expect(verifyAuditLedgerEntries([first], ORG).ok).toBe(true);
  });
});
