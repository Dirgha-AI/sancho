import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ClinicianReviewRecordSchema,
  loadClinicianReviewRecord,
  type ClinicianReviewRecord,
} from "@sancho/core";
import { ApiError } from "../errors.js";

export interface ReviewListFilter {
  readonly packKind?: ClinicianReviewRecord["packKind"];
  readonly packId?: string;
  readonly locale?: string;
}

/**
 * Append-only store of clinician pack sign-off records. Records are immutable:
 * re-appending the same id with identical content is idempotent, while an edit
 * or deletion attempt conflicts. Both backends validate every record on read.
 */
export interface ReviewStore {
  append(record: ClinicianReviewRecord): Promise<{ readonly created: boolean }>;
  get(id: string): Promise<ClinicianReviewRecord | undefined>;
  list(filter?: ReviewListFilter): Promise<readonly ClinicianReviewRecord[]>;
}

interface StoredReviewFile {
  readonly version: 1;
  readonly records: readonly ClinicianReviewRecord[];
}

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
    }
    return item;
  });
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

function matchesFilter(record: ClinicianReviewRecord, filter: ReviewListFilter | undefined): boolean {
  if (filter === undefined) return true;
  if (filter.packKind !== undefined && record.packKind !== filter.packKind) return false;
  if (filter.packId !== undefined && record.packId !== filter.packId) return false;
  if (filter.locale !== undefined && record.locale !== filter.locale) return false;
  return true;
}

function loadRecords(file: URL): ClinicianReviewRecord[] {
  if (!existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("review store file is invalid");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("review store file is invalid");
  }
  const body = parsed as Record<string, unknown>;
  if (body.version !== 1 || !Array.isArray(body.records)) {
    throw new Error("review store file is invalid");
  }
  const seen = new Set<string>();
  return body.records.map((raw) => {
    let record: ClinicianReviewRecord;
    try {
      record = loadClinicianReviewRecord(raw);
    } catch {
      throw new Error("review store file is invalid");
    }
    if (seen.has(record.id)) throw new Error("review store file is invalid");
    seen.add(record.id);
    return record;
  });
}

abstract class BaseReviewStore implements ReviewStore {
  protected records: readonly ClinicianReviewRecord[] = [];
  private writeChain: Promise<void> = Promise.resolve();

  protected abstract persist(next: readonly ClinicianReviewRecord[]): Promise<void>;

  async append(record: ClinicianReviewRecord): Promise<{ readonly created: boolean }> {
    const parsed = loadClinicianReviewRecord(record);
    const existing = this.records.find((item) => item.id === parsed.id);
    if (existing !== undefined) {
      if (stable(existing) === stable(parsed)) return { created: false };
      throw new ApiError("conflict");
    }
    const next = [...this.records, copy(parsed)];
    await this.persistSerialised(next);
    this.records = next;
    return { created: true };
  }

  private persistSerialised(next: readonly ClinicianReviewRecord[]): Promise<void> {
    const run = this.writeChain.then(() => this.persist(next));
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  async get(id: string): Promise<ClinicianReviewRecord | undefined> {
    const found = this.records.find((item) => item.id === id);
    return found === undefined ? undefined : copy(found);
  }

  async list(filter?: ReviewListFilter): Promise<readonly ClinicianReviewRecord[]> {
    return this.records.filter((record) => matchesFilter(record, filter)).map((record) => copy(record));
  }
}

export class MemoryReviewStore extends BaseReviewStore {
  protected async persist(_next: readonly ClinicianReviewRecord[]): Promise<void> {
    // In-memory backend: the caller swaps `this.records` after persistence resolves.
  }
}

/** JSON file backend; writes atomically (temp file + rename) with owner-only permissions. */
export class JsonFileReviewStore extends BaseReviewStore {
  private readonly file: URL;

  constructor(file: URL) {
    super();
    this.file = file;
    this.records = loadRecords(file);
  }

  get fileUrl(): URL {
    return this.file;
  }

  protected async persist(next: readonly ClinicianReviewRecord[]): Promise<void> {
    const path = fileURLToPath(this.file);
    const body: StoredReviewFile = { version: 1, records: next };
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  }
}

/** Validates one untrusted review record before it enters a store or route. */
export function parseReviewRecord(raw: unknown): ClinicianReviewRecord {
  const parsed = ClinicianReviewRecordSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError("invalid_request", ["review"]);
  return parsed.data;
}
