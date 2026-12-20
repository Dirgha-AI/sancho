import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { OrganizationId, RuleHook, RuleOverrideReasonCode } from "@sancho/core";

/**
 * Clinician override log for CDS cards.
 *
 * The closed reason code is stored; an optional free-text note is hashed
 * (`reasonNoteDigest`) and never stored or logged verbatim, so the log stays
 * PHI-free by construction. Backends: in-memory and JSON file (atomic
 * temp+rename, mode 0600, same durability pattern as the audit ledger).
 */

const UuidV4 = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const Fingerprint = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const RuleOverrideRecordSchema = z.strictObject({
  id: UuidV4,
  atISO: z.iso.datetime(),
  organizationId: OrganizationId,
  caseId: UuidV4,
  hook: RuleHook,
  ruleId: z.string().min(1),
  ruleVersion: z.string().min(1),
  ruleFingerprint: Fingerprint,
  traceFingerprint: Fingerprint,
  reasonCode: RuleOverrideReasonCode,
  hasReasonNote: z.boolean(),
  reasonNoteDigest: Fingerprint.optional(),
  actorId: z.string().min(1),
  actorType: z.enum(["clinician", "patient", "system"]),
});
export type RuleOverrideRecord = z.infer<typeof RuleOverrideRecordSchema>;

export interface RuleOverrideLogStore {
  append(record: RuleOverrideRecord): Promise<void>;
  entriesFor(organizationId: string): Promise<readonly RuleOverrideRecord[]>;
}

function copyRecord(record: RuleOverrideRecord): RuleOverrideRecord {
  return structuredClone(record);
}

/** In-memory override log (tests/hosted demos). Does not survive restart. */
export class MemoryRuleOverrideLogStore implements RuleOverrideLogStore {
  private readonly records: RuleOverrideRecord[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  append(record: RuleOverrideRecord): Promise<void> {
    return this.serial(async () => {
      const parsed = RuleOverrideRecordSchema.parse(record);
      this.records.push(copyRecord(parsed));
    });
  }

  entriesFor(organizationId: string): Promise<readonly RuleOverrideRecord[]> {
    return this.serial(async () =>
      this.records.filter((record) => record.organizationId === organizationId).map(copyRecord),
    );
  }
}

interface StoredOverrideFile {
  readonly version: 1;
  readonly entries: readonly unknown[];
}

function loadOverrideFile(file: URL): RuleOverrideRecord[] {
  const path = fileURLToPath(file);
  if (!existsSync(path)) return [];
  const unreadable = (): Error => new Error("override log file is unreadable");
  let parsed: StoredOverrideFile;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as StoredOverrideFile;
  } catch {
    throw unreadable();
  }
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) throw unreadable();
  const records: RuleOverrideRecord[] = [];
  for (const raw of parsed.entries) {
    const result = RuleOverrideRecordSchema.safeParse(raw);
    if (!result.success) throw unreadable();
    records.push(result.data);
  }
  return records;
}

/** Durable JSON file override log: atomic whole-file rewrite, mode 0600. */
export class JsonFileRuleOverrideLogStore implements RuleOverrideLogStore {
  private readonly file: URL;
  private records: RuleOverrideRecord[];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(file: URL) {
    this.file = file;
    this.records = loadOverrideFile(file);
  }

  get fileUrl(): URL {
    return this.file;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  append(record: RuleOverrideRecord): Promise<void> {
    return this.serial(async () => {
      const parsed = RuleOverrideRecordSchema.parse(record);
      const next = [...this.records, copyRecord(parsed)];
      const path = fileURLToPath(this.file);
      const temporary = `${path}.${randomUUID()}.tmp`;
      const body: StoredOverrideFile = { version: 1, entries: next };
      await mkdir(dirname(path), { recursive: true });
      await writeFile(temporary, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, path);
      this.records = next;
    });
  }

  entriesFor(organizationId: string): Promise<readonly RuleOverrideRecord[]> {
    return this.serial(async () =>
      this.records.filter((record) => record.organizationId === organizationId).map(copyRecord),
    );
  }
}
