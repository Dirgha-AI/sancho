import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { CaseRecord, ConsentRecord, type AuditEvent, type Prescription } from "@sancho/core";
import { SignedReceipt, type SignedReceipt as SignedReceiptType } from "@sancho/governance";
import { ApiError } from "../errors.js";
import {
  approvalReceiptValidFor,
  type ApprovalReceiptTrustOptions,
} from "../governance/receipt-issuance.js";
import type { Provenance } from "../provenance.js";
import {
  appendApprovalToRecord,
  consentRecordMatches,
  mediaBlobIds,
  mergeCaseRecord,
  parseCaseTombstoneStub,
  type CaseListFilter,
  type CaseListPage,
  type CaseStoreOptions,
  type CaseStore,
  type CaseTombstoneStub,
  type ConsentCheckOptions,
  type TombstoneCaseInput,
  type TombstoneCaseResult,
  type TombstoneShreddedCounts,
} from "./case-store.js";

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS cases (
    id TEXT PRIMARY KEY,
    record_json TEXT NOT NULL,
    organization_id TEXT,
    subject_id TEXT,
    created_at TEXT NOT NULL,
    clinician_status TEXT NOT NULL CHECK (clinician_status IN ('draft', 'needs_review', 'approved'))
  );
  CREATE INDEX IF NOT EXISTS cases_created_at_idx ON cases (created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS cases_organization_idx ON cases (organization_id);
  CREATE TABLE IF NOT EXISTS prescriptions (
    case_id TEXT NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    record_json TEXT NOT NULL,
    PRIMARY KEY (case_id, id)
  );
  CREATE TABLE IF NOT EXISTS audit_events (
    case_id TEXT NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    record_json TEXT NOT NULL,
    PRIMARY KEY (case_id, id)
  );
  CREATE TABLE IF NOT EXISTS provenance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    case_id TEXT NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
    record_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS provenance_case_idx ON provenance (case_id, id);
  CREATE TABLE IF NOT EXISTS consents (
    case_id TEXT NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('microphone', 'camera', 'cloud_processing')),
    granted INTEGER NOT NULL CHECK (granted IN (0, 1)),
    record_json TEXT NOT NULL,
    PRIMARY KEY (case_id, id)
  );
  CREATE INDEX IF NOT EXISTS consents_id_idx ON consents (id, kind, granted);
  CREATE TABLE IF NOT EXISTS receipts (
    case_id TEXT PRIMARY KEY REFERENCES cases (id) ON DELETE CASCADE,
    record_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS case_tombstones (
    case_id TEXT PRIMARY KEY,
    organization_id TEXT,
    stub_json TEXT NOT NULL,
    deleted_at TEXT NOT NULL
  );
`;

function invalidDatabase(): Error {
  return new Error("case store database is invalid");
}

function storedRecord(row: Record<string, SQLInputValue> | undefined): CaseRecord | undefined {
  if (row === undefined) return undefined;
  const json = row.record_json;
  if (typeof json !== "string") throw invalidDatabase();
  try {
    return CaseRecord.parse(JSON.parse(json) as unknown);
  } catch {
    throw invalidDatabase();
  }
}

function storedOrganization(row: Record<string, SQLInputValue> | undefined): string | undefined {
  const organization = row?.organization_id;
  if (organization === undefined || organization === null) return undefined;
  if (typeof organization !== "string") throw invalidDatabase();
  return organization;
}

function storedSubject(row: Record<string, SQLInputValue> | undefined): string | undefined {
  const subject = row?.subject_id;
  if (subject === undefined || subject === null) return undefined;
  if (typeof subject !== "string" || subject.length === 0) throw invalidDatabase();
  return subject;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE constraint failed");
}

const ZERO_SHREDDED: TombstoneShreddedCounts = {
  facts: 0,
  answers: 0,
  ocrCandidates: 0,
  prescriptions: 0,
  consents: 0,
  auditEvents: 0,
  provenanceEntries: 0,
  mediaBlobs: 0,
  receiptPresent: false,
};

/**
 * Parses one tombstone side row strictly: the stored stub must be a valid minimal stub for this
 * case id, and the denormalised organisation/deletion columns must agree with it. Anything else
 * is an invalid database (fail closed, like an unparsable case row).
 */
function storedTombstone(row: Record<string, SQLInputValue> | undefined): CaseTombstoneStub | undefined {
  if (row === undefined) return undefined;
  const json = row.stub_json;
  const caseId = row.case_id;
  if (typeof json !== "string" || typeof caseId !== "string") throw invalidDatabase();
  let stub: CaseTombstoneStub | undefined;
  try {
    stub = parseCaseTombstoneStub(JSON.parse(json) as unknown);
  } catch {
    throw invalidDatabase();
  }
  if (stub === undefined || stub.caseId !== caseId) throw invalidDatabase();
  const organizationId = row.organization_id;
  if (organizationId !== undefined && organizationId !== null) {
    if (typeof organizationId !== "string" || organizationId !== stub.organizationId) throw invalidDatabase();
  }
  const deletedAt = row.deleted_at;
  if (typeof deletedAt !== "string" || deletedAt !== stub.deletedAtISO) throw invalidDatabase();
  return stub;
}

/** Durable WAL-backed case storage. Each mutation is one SQLite transaction. */
export class SqliteCaseStore implements CaseStore {
  private readonly db: DatabaseSync;
  private readonly receiptTrust: ApprovalReceiptTrustOptions;

  constructor(path: string, options: CaseStoreOptions = {}) {
    this.receiptTrust = options.receiptTrust ?? {};
    const location = path === ":memory:" ? path : resolve(path);
    if (location !== ":memory:") mkdirSync(dirname(location), { recursive: true });
    this.db = new DatabaseSync(location, { enableForeignKeyConstraints: true });
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = FULL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec(SCHEMA);
    // Databases created before subject binding have no `subject_id` column; add it (existing rows stay unbound).
    const columns = this.db.prepare("PRAGMA table_info(cases)").all() as Record<string, SQLInputValue>[];
    if (!columns.some((column) => column.name === "subject_id")) {
      this.db.exec("ALTER TABLE cases ADD COLUMN subject_id TEXT");
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS cases_subject_idx ON cases (organization_id, subject_id);");
    if (location !== ":memory:") chmodSync(location, 0o600);
  }

  close(): void {
    this.db.close();
  }

  /**
   * X3 readiness probe: insert a throwaway probe row inside an immediate
   * transaction and roll it back, proving the database file accepts writes
   * while leaving contents unchanged. Resolves false instead of throwing.
   */
  async probeWritable(): Promise<boolean> {
    let began = false;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      began = true;
      this.db
        .prepare(
          "INSERT INTO cases (id, record_json, organization_id, subject_id, created_at, clinician_status) VALUES (?, ?, NULL, NULL, ?, 'draft')",
        )
        .run(`sancho-readiness-probe-${randomUUID()}`, "{}", new Date().toISOString());
      this.db.exec("ROLLBACK");
      began = false;
      return true;
    } catch {
      if (began) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // Preserve the original failure as `false`.
        }
      }
      return false;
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

  private caseRow(id: string): Record<string, SQLInputValue> | undefined {
    return this.db.prepare("SELECT record_json, organization_id, subject_id FROM cases WHERE id = ?").get(id);
  }

  private tombstoneRow(id: string): Record<string, SQLInputValue> | undefined {
    return this.db
      .prepare("SELECT case_id, organization_id, stub_json, deleted_at FROM case_tombstones WHERE case_id = ?")
      .get(id);
  }

  async get(id: string): Promise<CaseRecord | undefined> {
    return storedRecord(this.caseRow(id));
  }

  async list(filter: CaseListFilter): Promise<CaseListPage> {
    const parameters: SQLInputValue[] = [];
    const conditions: string[] = [];
    if (filter.status !== undefined) {
      conditions.push("clinician_status = ?");
      parameters.push(filter.status);
    }
    if (filter.organizationId !== undefined) {
      conditions.push(
        filter.includeUnowned === true
          ? "(organization_id = ? OR organization_id IS NULL)"
          : "organization_id = ?",
      );
      parameters.push(filter.organizationId);
    }
    if (filter.subjectId !== undefined) {
      conditions.push("subject_id = ?");
      parameters.push(filter.subjectId);
    }
    const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
    const rows = this.db
      .prepare(`SELECT record_json FROM cases ${where} ORDER BY created_at DESC, id DESC`)
      .all(...parameters);
    const sorted = rows.map((row) => storedRecord(row)).filter((record): record is CaseRecord => record !== undefined);
    let start = 0;
    if (filter.cursor !== undefined) {
      const index = sorted.findIndex((record) => record.id === filter.cursor);
      if (index < 0) throw new ApiError("invalid_request", ["cursor"]);
      start = index + 1;
    }
    const limit = Math.max(1, Math.trunc(filter.limit));
    const items = sorted.slice(start, start + limit);
    const last = items[items.length - 1];
    return start + limit < sorted.length && last !== undefined
      ? { items, nextCursor: last.id }
      : { items };
  }

  async upsert(
    record: CaseRecord,
    organizationId?: string,
    subjectId?: string,
  ): Promise<{ readonly created: boolean }> {
    return this.transaction(() => {
        // A tombstoned id is retired forever: re-upserting it can never resurrect the case.
        const tombstone = this.tombstoneRow(record.id);
        if (tombstone !== undefined) {
          storedTombstone(tombstone);
          throw new ApiError("conflict");
        }
        const row = this.caseRow(record.id);
        const existing = storedRecord(row);
        const owner = storedOrganization(row);
        if (organizationId !== undefined && owner !== undefined && owner !== organizationId) {
          throw new ApiError("tenant_access_denied", ["tenant"]);
        }
        const merged = mergeCaseRecord(existing, record);
        const json = JSON.stringify(merged);
        if (existing === undefined) {
          // Subject binding is written only here, in the creating transaction; updates below never touch it.
          this.db
            .prepare(
              "INSERT INTO cases (id, record_json, organization_id, subject_id, created_at, clinician_status) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .run(record.id, json, organizationId ?? null, subjectId ?? null, record.createdAtISO, record.clinicianStatus);
        } else {
          this.db
            .prepare("UPDATE cases SET record_json = ?, organization_id = ?, clinician_status = ? WHERE id = ?")
            .run(json, organizationId ?? owner ?? null, record.clinicianStatus, record.id);
        }
        const prescription = this.db.prepare(
          "INSERT OR IGNORE INTO prescriptions (case_id, id, record_json) VALUES (?, ?, ?)",
        );
        const audit = this.db.prepare(
          "INSERT OR IGNORE INTO audit_events (case_id, id, record_json) VALUES (?, ?, ?)",
        );
        for (const item of merged.prescriptions) prescription.run(record.id, item.id, JSON.stringify(item));
        for (const event of merged.auditEvents) audit.run(record.id, event.id, JSON.stringify(event));
        this.db.prepare("DELETE FROM consents WHERE case_id = ?").run(record.id);
        const consent = this.db.prepare(
          "INSERT INTO consents (case_id, id, kind, granted, record_json) VALUES (?, ?, ?, ?, ?)",
        );
        for (const item of merged.consents) {
          consent.run(record.id, item.id, item.kind, item.granted ? 1 : 0, JSON.stringify(item));
        }
        return { created: existing === undefined };
      });
  }

  async organizationFor(id: string): Promise<string | undefined> {
    const live = storedOrganization(this.caseRow(id));
    if (live !== undefined) return live;
    // A tombstone still resolves its organisation so the deletion register can route by tenant.
    return storedTombstone(this.tombstoneRow(id))?.organizationId;
  }

  async organizationIds(): Promise<readonly string[]> {
    const rows = this.db
      .prepare(
        "SELECT organization_id FROM cases WHERE organization_id IS NOT NULL " +
          "UNION SELECT organization_id FROM case_tombstones WHERE organization_id IS NOT NULL",
      )
      .all();
    const organizations = new Set<string>();
    for (const row of rows) {
      const organizationId = (row as Record<string, SQLInputValue>).organization_id;
      if (typeof organizationId !== "string" || organizationId.length === 0) throw invalidDatabase();
      organizations.add(organizationId);
    }
    return [...organizations].sort();
  }

  async subjectFor(id: string): Promise<string | undefined> {
    return storedSubject(this.caseRow(id));
  }

  async appendAudit(id: string, event: AuditEvent): Promise<void> {
    return this.transaction(() => {
      const existing = storedRecord(this.caseRow(id));
      const merged = appendApprovalToRecord(existing, undefined, event);
      try {
        this.db
          .prepare("INSERT INTO audit_events (case_id, id, record_json) VALUES (?, ?, ?)")
          .run(id, event.id, JSON.stringify(event));
      } catch (error) {
        if (isUniqueViolation(error)) throw new ApiError("conflict");
        throw error;
      }
      this.db.prepare("UPDATE cases SET record_json = ? WHERE id = ?").run(JSON.stringify(merged), id);
    });
  }

  async approve(id: string, prescription: Prescription, event: AuditEvent, receipt?: SignedReceiptType): Promise<void> {
    return this.transaction(() => {
      if (receipt !== undefined && !approvalReceiptValidFor(receipt, id, prescription, this.receiptTrust)) {
        throw new ApiError("conflict", ["receipt"]);
      }
      const existing = storedRecord(this.caseRow(id));
      const merged = appendApprovalToRecord(existing, prescription, event);
      try {
        this.db
          .prepare("INSERT OR IGNORE INTO prescriptions (case_id, id, record_json) VALUES (?, ?, ?)")
          .run(id, prescription.id, JSON.stringify(prescription));
        this.db
          .prepare("INSERT INTO audit_events (case_id, id, record_json) VALUES (?, ?, ?)")
          .run(id, event.id, JSON.stringify(event));
        if (receipt !== undefined) {
          this.db
            .prepare(
              `INSERT INTO receipts (case_id, record_json) VALUES (?, ?)
               ON CONFLICT (case_id) DO UPDATE SET record_json = excluded.record_json`,
            )
            .run(id, JSON.stringify(receipt));
        }
      } catch (error) {
        if (isUniqueViolation(error)) throw new ApiError("conflict");
        throw error;
      }
      this.db.prepare("UPDATE cases SET record_json = ? WHERE id = ?").run(JSON.stringify(merged), id);
    });
  }

  async receiptFor(id: string): Promise<SignedReceiptType | undefined> {
    const row = this.db.prepare("SELECT record_json FROM receipts WHERE case_id = ?").get(id);
    if (row === undefined) return undefined;
    const json = row.record_json;
    if (typeof json !== "string") throw invalidDatabase();
    let receipt: SignedReceiptType;
    try {
      receipt = SignedReceipt.parse(JSON.parse(json) as unknown);
    } catch {
      throw invalidDatabase();
    }
    const record = storedRecord(this.caseRow(id));
    if (
      record === undefined ||
      !record.prescriptions.some((item) => approvalReceiptValidFor(receipt, id, item, this.receiptTrust))
    ) {
      throw invalidDatabase();
    }
    return receipt;
  }

  async appendProvenance(id: string, entry: Provenance): Promise<void> {
    return this.transaction(() => {
      if (this.caseRow(id) === undefined) throw new ApiError("not_found");
      this.db
        .prepare("INSERT INTO provenance (case_id, record_json) VALUES (?, ?)")
        .run(id, JSON.stringify(entry));
    });
  }

  async provenanceFor(id: string): Promise<readonly Provenance[]> {
    if (this.caseRow(id) === undefined) throw new ApiError("not_found");
    const rows = this.db.prepare("SELECT record_json FROM provenance WHERE case_id = ? ORDER BY id").all(id);
    return rows.map((row) => {
      const json = row.record_json;
      if (typeof json !== "string") throw invalidDatabase();
      try {
        return JSON.parse(json) as Provenance;
      } catch {
        throw invalidDatabase();
      }
    });
  }

  async delete(id: string): Promise<void> {
    return this.transaction(() => {
      const removedCase = this.db.prepare("DELETE FROM cases WHERE id = ?").run(id);
      const removedTombstone = this.db.prepare("DELETE FROM case_tombstones WHERE case_id = ?").run(id);
      if (Number(removedCase.changes) + Number(removedTombstone.changes) === 0) {
        throw new ApiError("not_found");
      }
    });
  }

  async tombstoneFor(id: string): Promise<CaseTombstoneStub | undefined> {
    const stub = storedTombstone(this.tombstoneRow(id));
    return stub === undefined ? undefined : structuredClone(stub);
  }

  async tombstoneCase(id: string, input: TombstoneCaseInput): Promise<TombstoneCaseResult> {
    return this.transaction(() => {
      const existingTombstone = storedTombstone(this.tombstoneRow(id));
      if (existingTombstone !== undefined) {
        // Idempotent: the stub (and its single case_deleted entry) is returned unchanged.
        return {
          stub: structuredClone(existingTombstone),
          alreadyTombstoned: true,
          shredded: { ...ZERO_SHREDDED },
        };
      }
      const row = this.caseRow(id);
      if (row === undefined) throw new ApiError("not_found");
      const record = storedRecord(row);
      if (record === undefined) throw new ApiError("not_found");
      const organizationId = storedOrganization(row);
      const provenanceCount = this.db.prepare("SELECT COUNT(*) AS count FROM provenance WHERE case_id = ?").get(id);
      const rawProvenanceEntries = provenanceCount?.count;
      const provenanceEntries =
        typeof rawProvenanceEntries === "bigint" ? Number(rawProvenanceEntries) : rawProvenanceEntries;
      if (typeof provenanceEntries !== "number" || !Number.isSafeInteger(provenanceEntries) || provenanceEntries < 0) {
        throw invalidDatabase();
      }
      const receipt = this.db.prepare("SELECT 1 AS present FROM receipts WHERE case_id = ?").get(id);
      const shredded: TombstoneShreddedCounts = {
        facts: record.facts.length,
        answers: record.answers.length,
        ocrCandidates: record.ocrCandidates.length,
        prescriptions: record.prescriptions.length,
        consents: record.consents.length,
        auditEvents: record.auditEvents.length,
        provenanceEntries,
        mediaBlobs: mediaBlobIds(record).size,
        receiptPresent: receipt !== undefined,
      };
      const stub: CaseTombstoneStub = {
        caseId: id,
        ...(organizationId === undefined ? {} : { organizationId }),
        deletedAtISO: input.deletedAtISO,
        ...(input.deletionId === undefined ? {} : { deletionId: input.deletionId }),
        audit: [
          {
            action: "case_deleted",
            atISO: input.deletedAtISO,
            ...(input.deletionId === undefined ? {} : { deletionId: input.deletionId }),
            ...(input.actorRef === undefined ? {} : { actorRef: input.actorRef }),
          },
        ],
      };
      // Shred every child row explicitly (the case row delete cascades as backstop), then retire
      // the id behind its stub in the same transaction: a restored backup carrying the live case
      // is re-tombstoned by certificate replay, never silently served.
      for (const table of ["prescriptions", "audit_events", "provenance", "consents", "receipts"] as const) {
        this.db.prepare(`DELETE FROM ${table} WHERE case_id = ?`).run(id);
      }
      this.db.prepare("DELETE FROM cases WHERE id = ?").run(id);
      this.db
        .prepare(
          "INSERT INTO case_tombstones (case_id, organization_id, stub_json, deleted_at) VALUES (?, ?, ?, ?)",
        )
        .run(id, organizationId ?? null, JSON.stringify(stub), input.deletedAtISO);
      return { stub: structuredClone(stub), alreadyTombstoned: false, shredded };
    });
  }

  hasConsent(
    consentId: string,
    kind: "microphone" | "camera" | "cloud_processing",
    organizationId?: string,
    options: ConsentCheckOptions = {},
  ): Promise<boolean> {
    const parameters: SQLInputValue[] = [consentId, kind, 1];
    let owner = "";
    if (organizationId !== undefined) {
      owner = "AND cases.organization_id = ?";
      parameters.push(organizationId);
    }
    if (options.caseId !== undefined) {
      owner += " AND consents.case_id = ?";
      parameters.push(options.caseId);
    }
    const rows = this.db
      .prepare(
        `SELECT consents.record_json AS record_json FROM consents JOIN cases ON cases.id = consents.case_id
         WHERE consents.id = ? AND consents.kind = ? AND consents.granted = ? ${owner}`,
      )
      .all(...parameters);
    const matched = rows.some((row) => {
      const json = (row as Record<string, SQLInputValue>).record_json;
      if (typeof json !== "string") throw invalidDatabase();
      let consent;
      try {
        consent = ConsentRecord.parse(JSON.parse(json) as unknown);
      } catch {
        throw invalidDatabase();
      }
      return consentRecordMatches(consent, kind, options);
    });
    return Promise.resolve(matched);
  }

  hasCloudConsent(consentId: string, organizationId?: string, options: ConsentCheckOptions = {}): Promise<boolean> {
    return this.hasConsent(consentId, "cloud_processing", organizationId, options);
  }
}
