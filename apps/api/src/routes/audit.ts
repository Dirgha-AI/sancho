import type { Context, Hono } from "hono";
import {
  toFhirAuditExportBundle,
  validateFhirAuditExportBundle,
  type AuditExportEntry,
} from "@sancho/core";
import type { AuditLedgerStore } from "../audit/audit-ledger.js";
import {
  actorForContext,
  emitCatalogueEvent,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute } from "../audit/platform-audit.js";
import { ApiError } from "../errors.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const QUERY_KEYS: ReadonlySet<string> = new Set(["caseId"]);

export interface AuditExportRouteDeps extends CatalogueAuditDeps {
  readonly auditLedger: AuditLedgerStore;
  readonly now?: () => number;
}

function toExportEntry(entry: {
  readonly eventId: string;
  readonly atISO: string;
  readonly actorType: "clinician" | "patient" | "system";
  readonly actorId: string;
  readonly action: string;
  readonly organizationId: string;
  readonly caseId?: string;
  readonly route?: string;
  readonly metadata: Readonly<Record<string, number | boolean>>;
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
}): AuditExportEntry {
  return {
    eventId: entry.eventId,
    atISO: entry.atISO,
    actorType: entry.actorType,
    actorId: entry.actorId,
    action: entry.action,
    organizationId: entry.organizationId,
    ...(entry.caseId === undefined ? {} : { caseId: entry.caseId }),
    ...(entry.route === undefined ? {} : { route: entry.route }),
    metadata: entry.metadata,
    seq: entry.seq,
    prevHash: entry.prevHash,
    hash: entry.hash,
  };
}

/**
 * `GET /v1/audit/export` — tenant-scoped FHIR R4 interoperability export of
 * the hash-chained audit ledger (AuditEvent + Provenance per entry).
 *
 * Auth: tenant context plus `audit_access` (clinician/org_admin/regulator/
 * support_readonly/developer). Fail-closed: a broken chain refuses the export
 * (409 `conflict`) instead of laundering tampered rows into a FHIR bundle;
 * the `audit_exported` disclosure row is written before the response and a
 * sink failure returns 500 with no bundle. The bundle is built from the
 * pre-append snapshot, so it does not include its own export event.
 */
export function registerAuditExportRoutes(
  app: Hono,
  demoMode: boolean,
  auth: TenantAuthOptions,
  deps: AuditExportRouteDeps,
): void {
  const audit: CatalogueAuditDeps = {
    ...(deps.platformAudit === undefined ? {} : { platformAudit: deps.platformAudit }),
    ...(deps.auditLedger === undefined ? {} : { auditLedger: deps.auditLedger }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
  const now = deps.now ?? Date.now;

  app.get("/v1/audit/export", async (c: Context) => {
    const queries = c.req.queries();
    if (Object.keys(queries).some((key) => !QUERY_KEYS.has(key))) {
      throw new ApiError("invalid_request", ["query"]);
    }
    if ((queries.caseId ?? []).length > 1) throw new ApiError("invalid_request", ["query"]);
    const rawCaseId = queries.caseId?.[0];
    if (rawCaseId !== undefined && !UUID_V4.test(rawCaseId)) {
      throw new ApiError("invalid_request", ["caseId"]);
    }
    const context = await readTenantContext(c, demoMode, auth);
    requireTenantAction(context, "audit_access", context.organizationId);
    const verification = await deps.auditLedger.verify(context.organizationId);
    if (!verification.ok) {
      throw new ApiError("conflict", ["ledger"]);
    }
    const allEntries = await deps.auditLedger.entriesFor(context.organizationId);
    const entries =
      rawCaseId === undefined ? allEntries : allEntries.filter((entry) => entry.caseId === rawCaseId);
    const bundle = toFhirAuditExportBundle(entries.map(toExportEntry), {
      timestamp: new Date(now()).toISOString(),
    });
    if (validateFhirAuditExportBundle(bundle).length > 0) {
      throw new ApiError("internal_error");
    }
    await emitCatalogueEvent(audit, {
      ...actorForContext(context),
      action: "audit_exported",
      organizationId: context.organizationId,
      ...(rawCaseId === undefined ? {} : { caseId: rawCaseId }),
      route: sanitizeRoute(c.req.method, c.req.path),
      metadata: {
        fhir: true,
        count: entries.length,
        case_filter: rawCaseId !== undefined,
      },
      posture: "fail_closed",
    });
    return c.body(JSON.stringify(bundle), 200, { "content-type": "application/fhir+json" });
  });
}
