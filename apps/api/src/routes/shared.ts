import { canPerform, grantStatus } from "@sancho/core";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import type { SharedProjectionSource } from "../family/projections.js";
import type { FamilyStore } from "../family/store.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import { buildFamilyAuditEvent, noopFamilyAuditEmit, subjectRefHash, type FamilyAuditEmit } from "../family/audit.js";

/**
 * Scoped shared projections (PR-4).
 *
 * GET /v1/shared/summary-for/:granteeId?grantId=…
 * The subject is derived from the grant record — never from caller input.
 * The caller must be the grant's grantee (authenticated subject ==
 * granteeId path param == grant.granteeId); anything else, unknown grant,
 * or a revoked/expired grant surfaces the same generic 404 (existence and
 * reason are never leaked). Scope decides the projection kind via the PR-1
 * matrix. Who-viewed is appended BEFORE content returns (fail-closed): if
 * the append fails the projection is refused with a generic 500.
 */
export function registerSharedRoutes(
  app: Hono,
  store: FamilyStore,
  source: SharedProjectionSource,
  demoMode: boolean,
  auth: TenantAuthOptions,
  deps: { readonly auditEmit?: FamilyAuditEmit } = {},
): void {
  const emit = deps.auditEmit ?? noopFamilyAuditEmit;
  function nowISO(): string {
    return new Date(auth.now?.() ?? Date.now()).toISOString();
  }

  app.get("/v1/shared/summary-for/:granteeId", async (c) => {
    const context = await readTenantContext(c, demoMode, auth);
    requireTenantAction(context, "case_read", context.organizationId);
    const granteeId = c.req.param("granteeId");
    const grantId = c.req.query("grantId");
    if (!grantId) throw new ApiError("invalid_request", ["grantId"]);

    const found = await store.findGrantById(context.organizationId, grantId);
    if (found === undefined) throw new ApiError("not_found");
    const { scope, grant } = found;
    if (grant.granteeId !== granteeId || grant.granteeId !== context.subjectId) {
      throw new ApiError("not_found");
    }
    const atISO = nowISO();
    const status = grantStatus(grant, atISO);
    if (status !== "active") throw new ApiError("not_found");

    const isConsultant = grant.scope === "consultant";
    const action = isConsultant ? "viewEvidence" : "viewSummary";
    if (!canPerform(grant.scope, status, action)) throw new ApiError("not_found");

    const projection = isConsultant
      ? await source.evidenceFor(grant.subjectId)
      : await source.summaryFor(grant.subjectId);
    if (projection === null) throw new ApiError("not_found");

    // Fail-closed who-viewed + audit: both BEFORE returning any content (PR-5).
    try {
      await store.appendWhoViewed(scope, { viewerId: context.subjectId, scope: grant.scope, atISO });
      await emit(buildFamilyAuditEvent({
        action: "projection_shown",
        actorRefHash: subjectRefHash(context.organizationId, context.subjectId),
        subjectRefHash: subjectRefHash(scope.organizationId, scope.subjectId),
        organizationId: context.organizationId,
        outcome: true,
        scope: grant.scope,
        atISO,
      }));
    } catch {
      throw new ApiError("internal_error");
    }

    if (isConsultant) {
      const evidence = projection as { claims: readonly { text: string; spanDigest: string; grade: string }[] };
      return c.json({
        kind: "evidence",
        scope: grant.scope,
        ...(grant.expiresAtISO !== undefined ? { expiresAtISO: grant.expiresAtISO } : {}),
        claims: evidence.claims.map((claim) => ({
          text: claim.text,
          spanDigest: claim.spanDigest,
          grade: claim.grade,
        })),
      });
    }
    const summary = projection as {
      patientWordsSummary: string;
      timelineLabels: readonly string[];
      watchFors: readonly string[];
      doctorQuestions: readonly string[];
    };
    return c.json({
      kind: "summary",
      scope: grant.scope,
      patientWordsSummary: summary.patientWordsSummary,
      timelineLabels: [...summary.timelineLabels],
      watchFors: [...summary.watchFors],
      doctorQuestions: [...summary.doctorQuestions],
    });
  });
}
