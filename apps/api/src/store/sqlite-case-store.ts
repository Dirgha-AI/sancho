import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { CaseRecord, ConsentRecord, type AuditEvent, type Prescription } from "@sancho/core";
import { SignedReceipt, type SignedReceipt as SignedReceiptType } from "@sancho/governance";
import { ApiError } from "../errors.js";
import { approvalReceiptValidFor } from "../governance/receipt-issuance.js";
import type { Provenance } from "../provenance.js";
import {
  appendApprovalToRecord,
  consentRecordMatches,
  mergeCaseRecord,
  type CaseListFilter,
  type CaseListPage,
  type CaseStore,
  type ConsentCheckOptions,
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

/** Durable WAL-backed case storage. Each mutation is one SQLite transaction. */
export class SqliteCaseStore implements CaseStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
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
    return storedOrganization(this.caseRow(id));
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
      if (receipt !== undefined && !approvalReceiptValidFor(receipt, id, prescription)) {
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
      !record.prescriptions.some((item) => approvalReceiptValidFor(receipt, id, item))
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
      const result = this.db.prepare("DELETE FROM cases WHERE id = ?").run(id);
      if (Number(result.changes) !== 1) throw new ApiError("not_found");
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
