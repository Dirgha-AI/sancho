import { compileBrief } from "@sancho/core";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { guardAction } from "@sancho/governance";
import { ApiError, issuePaths } from "../errors.js";
import type { AuditLedgerStore } from "../audit/audit-ledger.js";
import {
  actorForContext,
  emitCatalogueEvent,
  guardrailReasonMetadata,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute, type PlatformAuditSink } from "../audit/platform-audit.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { CaseStore } from "../store/case-store.js";

/**
 * Server-side research-brief gate (E5 PR3, design §1.4–§1.5).
 *
 * This is the first API-enforced `guardAction` call site: until now the guard
 * ran only in the browser (`ResearchPlanScreen`), whose emitted rows would be
 * worthless. The guard inputs are derived server-side, never from the body:
 * the red-flag state comes from the stored case, and source/pack-review come
 * from the verified caller's role (clinician/org_admin → `clinician`/
 * `reviewed`, anyone else → `model_draft`/`machine_draft`, which the guard
 * always holds at clinician review for this consequential action). The only
 * body fields are the case reference and the research-consent assertion for
 * this request — research consent has no persisted consent kind yet (core
 * `ConsentKind` is microphone/camera/cloud_processing), so the assertion is
 * recorded as a boolean, not as a stored grant; the client-side toggle in
 * the web screen still emits nothing, by design.
 *
 * Outcomes (catalogue lifecycle created / released / withheld / denied):
 * - `refuse` → 403 `guardrail_refused` with fixed reason codes in `fields`;
 *   `guardrail_refused` + `research_brief_refused` rows (fail-open).
 * - `clinician_review` → the brief is compiled behind the review and
 *   **withheld**: 202 `{status:"withheld", decision, reasons}`, no brief
 *   content leaves; `guardrail_clinician_review` + withheld
 *   `research_brief_created` rows (fail-open degradation).
 * - `allow`/`clamp` → brief compiled and **released** to the verified caller;
 *   `guardrail_allowed`/`guardrail_clamped`, `research_brief_created`
 *   (released), then `research_brief_exported` rows before the response
 *   (fail-closed disclosure: a throwing sink returns 500 and no brief).
 *
 * Audit rows carry reason *booleans* over the fixed short-key vocabulary
 * (`guardrailReasonMetadata`) — never brief content, facts, or transcript.
 */

const ResearchBriefRequestSchema = z.strictObject({
  caseId: z.uuid({ version: "v4" }),
  researchConsent: z.boolean(),
});
export type ResearchBriefRequest = z.infer<typeof ResearchBriefRequestSchema>;

export interface ResearchRouteDeps {
  readonly store: CaseStore;
  readonly demoMode: boolean;
  readonly auth: TenantAuthOptions;
  readonly platformAudit?: PlatformAuditSink;
  readonly auditLedger?: AuditLedgerStore;
  readonly now?: () => number;
}

/** Registers `POST /v1/research/briefs`. */
export function registerResearchRoutes(app: Hono, deps: ResearchRouteDeps): void {
  const auditDeps: CatalogueAuditDeps = deps;

  app.post("/v1/research/briefs", async (c: Context) => {
    const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = ResearchBriefRequestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const body = parsed.data;

    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    const organizationId = await deps.store.organizationFor(body.caseId);
    if (organizationId === undefined) {
      if (!deps.demoMode || (await deps.store.get(body.caseId)) === undefined) {
        throw new ApiError("not_found");
      }
      requireTenantAction(context, "case_read", context.organizationId);
    } else {
      requireTenantAction(context, "case_read", organizationId);
    }
    const record = await deps.store.get(body.caseId);
    if (record === undefined) throw new ApiError("not_found");

    const isClinician = context.roles.some((role) => role === "clinician" || role === "org_admin");
    const decision = guardAction({
      action: "create_research_brief",
      // Only research consent gates this action; mic/camera/cloud capabilities
      // are not exercised by compiling a stored case server-side.
      consent: { mic: true, camera: true, cloud: true, research: body.researchConsent },
      redFlagState: record.redFlagState,
      packReview: isClinician ? "reviewed" : "machine_draft",
      asrConfidence: null,
      source: isClinician ? "clinician" : "model_draft",
    });
    const actor = actorForContext(context);
    const route = sanitizeRoute(c.req.method, c.req.path);
    const base = {
      ...actor,
      organizationId: context.organizationId,
      caseId: body.caseId,
      route,
    } as const;

    if (decision.decision === "refuse") {
      await emitCatalogueEvent(auditDeps, {
        ...base,
        action: "guardrail_refused",
        metadata: guardrailReasonMetadata(decision.reasons, { refused: true }),
        posture: "fail_open",
      });
      await emitCatalogueEvent(auditDeps, {
        ...base,
        action: "research_brief_refused",
        metadata: guardrailReasonMetadata(decision.reasons, { research: true, refused: true }),
        posture: "fail_open",
      });
      throw new ApiError("guardrail_refused", [...decision.reasons]);
    }

    if (decision.decision === "clinician_review") {
      // Compiled behind the review (design §1.5 `research_brief_created`) but
      // withheld: the response carries the decision only, no brief content.
      compileBrief(record, []);
      await emitCatalogueEvent(auditDeps, {
        ...base,
        action: "guardrail_clinician_review",
        metadata: guardrailReasonMetadata(decision.reasons, {
          clinician_review: true,
          withheld: true,
        }),
        posture: "fail_open",
      });
      await emitCatalogueEvent(auditDeps, {
        ...base,
        action: "research_brief_created",
        metadata: {
          research: true,
          clamped: false,
          clinician_review: true,
          withheld: true,
          released: false,
        },
        posture: "fail_open",
      });
      return c.json({ status: "withheld", decision: decision.decision, reasons: [...decision.reasons] }, 202);
    }

    const brief = compileBrief(record, []);
    const clamped = decision.decision === "clamp";
    await emitCatalogueEvent(auditDeps, {
      ...base,
      action: clamped ? "guardrail_clamped" : "guardrail_allowed",
      metadata: guardrailReasonMetadata(decision.reasons, {
        allowed: !clamped,
        clamped,
      }),
      posture: "fail_closed",
    });
    await emitCatalogueEvent(auditDeps, {
      ...base,
      action: "research_brief_created",
      metadata: {
        research: true,
        clamped,
        clinician_review: false,
        withheld: false,
        released: true,
      },
      posture: "fail_closed",
    });
    await emitCatalogueEvent(auditDeps, {
      ...base,
      action: "research_brief_exported",
      metadata: { research: true, exported: true, released: true },
      posture: "fail_closed",
    });
    return c.json({ brief, decision: decision.decision, reasons: [...decision.reasons] }, 200);
  });
}
