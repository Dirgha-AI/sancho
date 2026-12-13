import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAuditId } from "@sancho/core";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  JsonFileAuditLedgerStore,
  verifyAuditLedger,
  type AuditLedgerDraft,
} from "../src/audit/audit-ledger.js";
import {
  auditLedgerBlankWarning,
  resolveAuditLedger,
  resolveAuditLedgerPath,
} from "../src/audit/audit-ledger-resolution.js";
import type { CaseStoreKind } from "../src/config.js";
import { signJwtForTests } from "../src/middleware/auth.js";

// Synthetic values only. Resolution is pure / in-process — no server, no network.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const TS = "2026-12-13T09:00:00.000Z";
const ALL_KINDS: readonly CaseStoreKind[] = ["json", "file", "memory", "sqlite", "postgres"];

const tmpDirs: string[] = [];
const savedEnv: Partial<Record<string, string | undefined>> = {};

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "audit-ledger-resolution-"));
  tmpDirs.push(dir);
  return dir;
}

function setEnv(key: string, value: string): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  process.env[key] = value;
}

afterEach(() => {
  if ("SANCHO_AUDIT_LEDGER_PATH" in savedEnv) {
    const prior = savedEnv.SANCHO_AUDIT_LEDGER_PATH;
    if (prior === undefined) delete process.env.SANCHO_AUDIT_LEDGER_PATH;
    else process.env.SANCHO_AUDIT_LEDGER_PATH = prior;
    delete savedEnv.SANCHO_AUDIT_LEDGER_PATH;
  }
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function draft(overrides: Partial<AuditLedgerDraft> = {}): AuditLedgerDraft {
  return {
    eventId: createAuditId(),
    atISO: TS,
    actorType: "patient",
    actorId: "synthetic-patient-subject",
    action: "case_created",
    organizationId: "org-a",
    metadata: { created: true },
    ...overrides,
  };
}

describe("resolveAuditLedgerPath (W13)", () => {
  it.each(ALL_KINDS)(
    "non-blank SANCHO_AUDIT_LEDGER_PATH selects the env file for case store %s",
    (caseStore) => {
      const resolution = resolveAuditLedgerPath({
        caseStore,
        auditLedgerPath: "  /synthetic/data/custom-ledger.json  ",
        dataDir: "/synthetic/data",
      });
      expect(resolution).toEqual({
        kind: "file",
        fileUrl: pathToFileURL("/synthetic/data/custom-ledger.json"),
        source: "env",
      });
    },
  );

  it.each([undefined, "", "   "])("blank env (%j) keeps the data-dir sibling ledger for json/file", (raw) => {
    for (const caseStore of ["json", "file"] as const) {
      expect(
        resolveAuditLedgerPath({ caseStore, auditLedgerPath: raw, dataDir: "/synthetic/data" }),
      ).toEqual({
        kind: "file",
        fileUrl: pathToFileURL(join("/synthetic/data", "audit-ledger.json")),
        source: "data-dir",
      });
    }
  });

  it.each([undefined, "", "   "])(
    "blank env (%j) resolves memory/sqlite/postgres to the in-memory ledger",
    (raw) => {
      for (const caseStore of ["memory", "sqlite", "postgres"] as const) {
        expect(
          resolveAuditLedgerPath({ caseStore, auditLedgerPath: raw, dataDir: "/synthetic/data" }),
        ).toEqual({ kind: "memory" });
      }
    },
  );
});

describe("resolveAuditLedger (W13)", () => {
  it("env path for postgres builds a durable file ledger that survives reload", async () => {
    const dir = tempDir();
    const file = join(dir, "ledger.json");
    const warnings: string[] = [];
    const store = resolveAuditLedger(
      { caseStore: "postgres", auditLedgerPath: file, dataDir: dir },
      { warn: (line) => warnings.push(line) },
    );
    expect(warnings).toEqual([]);
    expect(store).toBeInstanceOf(JsonFileAuditLedgerStore);
    expect(fileURLToPath((store as JsonFileAuditLedgerStore).fileUrl)).toBe(file);

    await store!.append(draft());
    const reloaded = new JsonFileAuditLedgerStore(pathToFileURL(file));
    expect(await reloaded.entriesFor("org-a")).toHaveLength(1);
    expect(await verifyAuditLedger(reloaded, "org-a")).toEqual(expect.objectContaining({ ok: true, count: 1 }));
  });

  it("env path also wins for the memory case store (any kind)", () => {
    const dir = tempDir();
    const file = join(dir, "ledger.json");
    const store = resolveAuditLedger(
      { caseStore: "memory", auditLedgerPath: file, dataDir: join(dir, "data") },
      { warn: () => undefined },
    );
    expect(store).toBeInstanceOf(JsonFileAuditLedgerStore);
    expect(fileURLToPath((store as JsonFileAuditLedgerStore).fileUrl)).toBe(file);
  });

  it("blank env for json keeps the sibling data-dir ledger file", () => {
    const dir = tempDir();
    const store = resolveAuditLedger(
      { caseStore: "json", auditLedgerPath: undefined, dataDir: dir },
      { warn: () => undefined },
    );
    expect(store).toBeInstanceOf(JsonFileAuditLedgerStore);
    expect(fileURLToPath((store as JsonFileAuditLedgerStore).fileUrl)).toBe(
      join(dir, "audit-ledger.json"),
    );
  });

  it("blank env for memory returns undefined with no warning", () => {
    const warnings: string[] = [];
    const store = resolveAuditLedger(
      { caseStore: "memory", auditLedgerPath: "  ", dataDir: "/synthetic/data" },
      { warn: (line) => warnings.push(line) },
    );
    expect(store).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it.each(["sqlite", "postgres"] as const)(
    "blank env for %s returns undefined with exactly one loud warning",
    (caseStore) => {
      const warnings: string[] = [];
      const store = resolveAuditLedger(
        { caseStore, auditLedgerPath: undefined, dataDir: "/synthetic/data" },
        { warn: (line) => warnings.push(line) },
      );
      expect(store).toBeUndefined();
      expect(warnings).toEqual([auditLedgerBlankWarning(caseStore)]);
      expect(warnings[0]).toContain("WARNING");
      expect(warnings[0]).toContain("SANCHO_AUDIT_LEDGER_PATH");
      expect(warnings[0]).toContain(`CASE_STORE=${caseStore}`);
      expect(warnings[0]).not.toContain("\n");
    },
  );

  it("non-blank env for postgres warns never", () => {
    const dir = tempDir();
    const warnings: string[] = [];
    const store = resolveAuditLedger(
      { caseStore: "postgres", auditLedgerPath: join(dir, "ledger.json"), dataDir: dir },
      { warn: (line) => warnings.push(line) },
    );
    expect(store).toBeInstanceOf(JsonFileAuditLedgerStore);
    expect(warnings).toEqual([]);
  });
});

describe("createApp env ledger path vs explicit file ledger (W13)", () => {
  function authHeaders(): HeadersInit {
    return {
      "content-type": "application/json",
      authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId: "org-a", roles: ["developer"] })}`,
    };
  }

  async function postModeEntered(app: ReturnType<typeof createApp>): Promise<number> {
    const response = await app.request("/v1/audit/events", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ type: "mode_entered", surface: "developer", ts: TS }),
    });
    return response.status;
  }

  it("same file: only the JSON ledger is written and it stays loadable across events", async () => {
    const dir = tempDir();
    const file = join(dir, "audit-ledger.json");
    setEnv("SANCHO_AUDIT_LEDGER_PATH", file);
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { auditLedger: new JsonFileAuditLedgerStore(pathToFileURL(file)) },
    );

    expect(await postModeEntered(app)).toBe(200);
    expect(await postModeEntered(app)).toBe(200);

    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      version: number;
      entries: unknown[];
    };
    expect(parsed.version).toBe(1);
    expect(parsed.entries).toHaveLength(2);
    const reloaded = new JsonFileAuditLedgerStore(pathToFileURL(file));
    expect(await verifyAuditLedger(reloaded, "org-a")).toEqual(expect.objectContaining({ ok: true, count: 2 }));
  });

  it("distinct env path: legacy JSONL journal still lands beside the file ledger", async () => {
    const dir = tempDir();
    const ledgerFile = join(dir, "audit-ledger.json");
    const journalFile = join(dir, "audit.jsonl");
    setEnv("SANCHO_AUDIT_LEDGER_PATH", journalFile);
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { auditLedger: new JsonFileAuditLedgerStore(pathToFileURL(ledgerFile)) },
    );

    expect(await postModeEntered(app)).toBe(200);

    const parsed = JSON.parse(readFileSync(ledgerFile, "utf8")) as { entries: unknown[] };
    expect(parsed.entries).toHaveLength(1);
    const lines = readFileSync(journalFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toEqual([expect.objectContaining({ type: "mode_entered", role: "developer" })]);
  });
});
