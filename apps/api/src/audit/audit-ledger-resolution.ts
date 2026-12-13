import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CaseStoreKind } from "../config.js";
import { JsonFileAuditLedgerStore, type AuditLedgerStore } from "./audit-ledger.js";

/**
 * Audit-ledger durability resolution (W13).
 *
 * A non-blank `SANCHO_AUDIT_LEDGER_PATH` selects a durable
 * `JsonFileAuditLedgerStore` at that path for ANY case-store kind
 * (json/file/memory/sqlite/postgres) — previously only json/file got a
 * file ledger, so a Postgres case store silently ran an in-memory audit
 * ledger that was lost on restart. When the variable is blank, the
 * historical behaviour is kept: json/file use a sibling
 * `audit-ledger.json` in the data dir, memory stays in-memory silently,
 * and sqlite/postgres stay in-memory but emit one loud warning line.
 * The warning names only the case-store kind, never a configured value.
 */

export type AuditLedgerResolution =
  | { readonly kind: "file"; readonly fileUrl: URL; readonly source: "env" | "data-dir" }
  | { readonly kind: "memory" };

export interface AuditLedgerResolutionInput {
  readonly caseStore: CaseStoreKind;
  /** Raw `SANCHO_AUDIT_LEDGER_PATH` value; trimmed here. Blank/unset = not selected. */
  readonly auditLedgerPath: string | undefined;
  /** JSON case-store data directory (sibling-ledger location for json/file). */
  readonly dataDir: string;
}

export interface AuditLedgerEffects {
  readonly warn: (line: string) => void;
}

/** One-line loud warning for a durable case store with no ledger path (sqlite/postgres, blank env). */
export function auditLedgerBlankWarning(caseStore: CaseStoreKind): string {
  return `WARNING: SANCHO_AUDIT_LEDGER_PATH is unset with CASE_STORE=${caseStore}; the audit ledger is in-memory only and will be lost on restart. Set SANCHO_AUDIT_LEDGER_PATH to a durable file path.`;
}

/** Pure resolution (no filesystem access, no warning side effect) so every kind/env shape is testable. */
export function resolveAuditLedgerPath(input: AuditLedgerResolutionInput): AuditLedgerResolution {
  const envPath = input.auditLedgerPath?.trim() ?? "";
  if (envPath !== "") {
    return { kind: "file", fileUrl: pathToFileURL(resolve(envPath)), source: "env" };
  }
  if (input.caseStore === "json" || input.caseStore === "file") {
    return {
      kind: "file",
      fileUrl: pathToFileURL(join(input.dataDir, "audit-ledger.json")),
      source: "data-dir",
    };
  }
  return { kind: "memory" };
}

/**
 * Resolves the store for `server.ts`: a `JsonFileAuditLedgerStore` when the
 * resolution is a file, otherwise `undefined` (createApp then wires its
 * in-memory ledger). Warns exactly once for sqlite/postgres with a blank env.
 */
export function resolveAuditLedger(
  input: AuditLedgerResolutionInput,
  effects: AuditLedgerEffects,
): AuditLedgerStore | undefined {
  const resolution = resolveAuditLedgerPath(input);
  if (resolution.kind === "file") {
    return new JsonFileAuditLedgerStore(resolution.fileUrl);
  }
  if (input.caseStore === "sqlite" || input.caseStore === "postgres") {
    effects.warn(auditLedgerBlankWarning(input.caseStore));
  }
  return undefined;
}
