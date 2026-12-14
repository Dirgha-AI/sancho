import {
  DeletionReasonCode,
  DeletionRequestState,
  PseudonymisedSubjectRef,
  type DeletionRequest,
  type TenantContext,
} from "@sancho/core";
import type { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { clientAddress, type RateLimiter } from "../middleware/rate-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { CaseStore } from "../store/case-store.js";
import type { SignedDeletionCertificate } from "../store/deletion-certificate.js";
import { pseudonymisedSubjectRef, type DeletionRequestStore } from "../store/deletion-store.js";
import {
  actorForContext,
  emitCatalogueEvent,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute } from "../audit/platform-audit.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIST_QUERY_KEYS: ReadonlySet<string> = new Set(["state"]);

const CreateDeletionRequestBody = z.strictObject({
  /** Already pseudonymised by the caller (`digest:sha256:…`); raw identifiers are refused. */
  subjectRef: PseudonymisedSubjectRef.optional(),
  /** Raw subject identifier accepted only at this boundary: it is hashed and never stored or returned. */
  subjectId: z
    .string()
    .refine((value) => value.trim().length > 0, "must not be blank")
    .optional(),
  reasonCode: DeletionReasonCode.optional(),
});

const VerifyDeletionRequestBody = z.strictObject({
  verifiedByRef: PseudonymisedSubjectRef.optional(),
  verifiedById: z
    .string()
    .refine((value) => value.trim().length > 0, "must not be blank")
    .optional(),
  subjectId: z
    .string()
    .refine((value) => value.trim().length > 0, "must not be blank")
    .optional(),
});

function requireUuid(value: string, field: string): string {
  if (!UUID_V4.test(value)) {
    throw new ApiError("invalid_request", [field]);
  }
  return value;
}

/**
 * The register record plus its design name (`deletionId`, design §3.1) for the same id, so pollers can use either.
 * Every other field keeps the PR0 register name (`deadlineAtISO`, `backupExpiresAtISO`, `state`, …).
 * PR3 additive field: once the purge worker has issued the signed deletion certificate, the exact stored
 * certificate rides along as `certificate`; pre-purge responses are byte-identical to PR1/PR2.
 */
async function present(
  deletionStore: DeletionRequestStore,
  record: DeletionRequest,
): Promise<DeletionRequest & { readonly deletionId: string; readonly certificate?: SignedDeletionCertificate }> {
  const certificate = await deletionStore.getCertificate(record.organizationId, record.id);
  return { ...record, deletionId: record.id, ...(certificate === undefined ? {} : { certificate }) };
}

function parseStateQuery(c: Context): DeletionRequestState | undefined {
  const queries = c.req.queries();
  if (Object.keys(queries).some((key) => !LIST_QUERY_KEYS.has(key))) {
    throw new ApiError("invalid_request", ["query"]);
  }
  const values = queries.state ?? [];
  if (values.length > 1) {
    throw new ApiError("invalid_request", ["query"]);
  }
  const raw = values[0];
  if (raw === undefined) {
    return undefined;
  }
  const parsed = DeletionRequestState.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError("invalid_request", ["state"]);
  }
  return parsed.data;
}

/**
 * Registers the register-first deletion-request routes (E5-T4 PR1): create/idempotent replay under a case, tenant
 * list/detail reads, and the stage-2 `requested -> verified` transition only. Nothing here calls `CaseStore.delete`,
 * begins a purge, places a hold, or issues a certificate (the PR2 worker issues it; PR3 surfaces the
 * stored certificate additively). The case `DELETE /v1/cases/:id -> 204` route separately drives this
 * register (create/verify/purge synchronously, X13) — these routes themselves never purge.
 *
 * Auth mirrors `DELETE /v1/cases/:id` (`routes/cases.ts` `requireCase(c, id, "delete")`): the case's organization is
 * resolved with `organizationFor`, the `delete` tenant action is required, and demo mode follows the same
 * unowned-case branch. One deliberate divergence, from design §2.1(c)/§3.1 and the PR0 store's no-oracle reads: a
 * case owned by another tenant answers `not_found` here (never `tenant_access_denied`), so a cross-tenant caller
 * cannot tell "exists elsewhere" from "does not exist". A same-tenant caller without the `delete` role still gets
 * `tenant_access_denied`, exactly as `requireTenantAction` behaves for the case delete route.
 */
export function registerDeletionRoutes(
  app: Hono,
  caseStore: CaseStore,
  deletionStore: DeletionRequestStore,
  demoMode: boolean,
  auth: TenantAuthOptions,
  auditDeps?: CatalogueAuditDeps,
  /**
   * W6 write limiter for the deletion mutation routes (create/verify), keyed by `clientAddress`.
   * Trailing and optional so direct registrations (tests) keep working unlimited.
   */
  rateLimitOptions?: { readonly rateLimit?: RateLimiter; readonly trustProxy?: boolean },
): void {
  const audit: CatalogueAuditDeps = auditDeps ?? {};
  async function contextFor(c: Context) {
    return readTenantContext(c, demoMode, auth);
  }

  /** W6: refuse over-limit deletion writes before any tenant check or store access. */
  function enforceDeletionRateLimit(c: Context): void {
    if (
      rateLimitOptions?.rateLimit !== undefined &&
      !rateLimitOptions.rateLimit(clientAddress(c, rateLimitOptions.trustProxy))
    ) {
      throw new ApiError("rate_limited");
    }
  }

  // E5 audit at the route layer (service/store have no sink): register
  // transitions are state changes (fail-closed before the response) and
  // tenant refusals are rejections (fail-open, original 403 stands).
  // Case references attach only once the same-tenant check has passed.
  async function emitDeletion(
    c: Context,
    context: TenantContext,
    organizationId: string,
    caseId: string | undefined,
    action: "deletion_requested" | "deletion_verified" | "deletion_refused",
    metadata: Readonly<Record<string, number | boolean>>,
    posture: "fail_closed" | "fail_open",
  ): Promise<void> {
    await emitCatalogueEvent(audit, {
      ...actorForContext(context),
      action,
      organizationId,
      ...(caseId === undefined ? {} : { caseId }),
      route: sanitizeRoute(c.req.method, c.req.path),
      metadata,
      posture,
    });
  }

  async function requireDeleteAction(
    c: Context,
    context: TenantContext,
    organizationId: string,
    caseId?: string,
  ): Promise<void> {
    try {
      requireTenantAction(context, "delete", organizationId);
    } catch (error) {
      if (error instanceof ApiError && error.code === "tenant_access_denied") {
        await emitDeletion(c, context, organizationId, caseId, "deletion_refused", { refused: true }, "fail_open");
      }
      throw error;
    }
  }

  async function requireCaseForDeletion(c: Context, caseId: string) {
    const context = await contextFor(c);
    const organizationId = await caseStore.organizationFor(caseId);
    if (organizationId === undefined) {
      if (!demoMode || (await caseStore.get(caseId)) === undefined) throw new ApiError("not_found");
      await requireDeleteAction(c, context, context.organizationId, caseId);
      return { context, organizationId: context.organizationId };
    }
    if (organizationId !== context.organizationId) throw new ApiError("not_found");
    await requireDeleteAction(c, context, organizationId, caseId);
    return { context, organizationId };
  }

  async function requireTenantForDeletion(c: Context) {
    const context = await contextFor(c);
    await requireDeleteAction(c, context, context.organizationId);
    return context;
  }

  async function verifyForTenant(
    c: Context,
    organizationId: string,
    context: TenantContext,
    deletionId: string,
    body: unknown,
  ): Promise<DeletionRequest> {
    const parsed = VerifyDeletionRequestBody.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const verifiedByRef =
      parsed.data.verifiedByRef ??
      pseudonymisedSubjectRef(parsed.data.verifiedById ?? parsed.data.subjectId ?? context.subjectId);
    const record = await deletionStore.verify(organizationId, deletionId, { verifiedByRef });
    await emitDeletion(c, context, organizationId, record.caseId, "deletion_verified", { verified: true }, "fail_closed");
    return record;
  }

  app.post("/v1/cases/:id/deletion-requests", async (c) => {
    enforceDeletionRateLimit(c);
    const caseId = requireUuid(c.req.param("id"), "id");
    const { context, organizationId } = await requireCaseForDeletion(c, caseId);
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = CreateDeletionRequestBody.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const subjectRef =
      parsed.data.subjectRef ?? pseudonymisedSubjectRef(parsed.data.subjectId ?? context.subjectId);
    const existing = await deletionStore.getForCase(organizationId, caseId);
    if (existing !== undefined) {
      return c.json(await present(deletionStore, existing), 200);
    }
    const record = await deletionStore.create({
      organizationId,
      caseId,
      subjectRef,
      reasonCode: parsed.data.reasonCode ?? "subject_request",
    });
    await emitDeletion(c, context, organizationId, caseId, "deletion_requested", { created: true }, "fail_closed");
    return c.json(await present(deletionStore, record), 201);
  });

  app.get("/v1/cases/:id/deletion-requests", async (c) => {
    const caseId = requireUuid(c.req.param("id"), "id");
    const { organizationId } = await requireCaseForDeletion(c, caseId);
    const state = parseStateQuery(c);
    const record = await deletionStore.getForCase(organizationId, caseId);
    const items =
      record !== undefined && (state === undefined || record.state === state)
      ? [await present(deletionStore, record)]
      : [];
    return c.json({ items });
  });

  app.get("/v1/cases/:id/deletion-requests/:deletionId", async (c) => {
    const caseId = requireUuid(c.req.param("id"), "id");
    const deletionId = requireUuid(c.req.param("deletionId"), "deletionId");
    const { organizationId } = await requireCaseForDeletion(c, caseId);
    const record = await deletionStore.get(organizationId, deletionId);
    if (record === undefined || record.caseId !== caseId) {
      throw new ApiError("not_found");
    }
    return c.json(await present(deletionStore, record));
  });

  app.post("/v1/cases/:id/deletion-requests/:deletionId/verify", async (c) => {
    enforceDeletionRateLimit(c);
    const caseId = requireUuid(c.req.param("id"), "id");
    const deletionId = requireUuid(c.req.param("deletionId"), "deletionId");
    const { context, organizationId } = await requireCaseForDeletion(c, caseId);
    const existing = await deletionStore.get(organizationId, deletionId);
    if (existing === undefined || existing.caseId !== caseId) {
      throw new ApiError("not_found");
    }
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const record = await verifyForTenant(c, organizationId, context, deletionId, body);
    return c.json(await present(deletionStore, record));
  });

  // Tenant-level reads. `/v1/deletions/:id` is the design §3.1 status handle; `/v1/deletion-requests` is the
  // register's own name. Both are scoped by the verified tenant context alone — the store's tenant check makes a
  // cross-tenant id indistinguishable from an unknown one (`not_found`).
  for (const base of ["/v1/deletion-requests", "/v1/deletions"] as const) {
    app.get(base, async (c) => {
      const context = await requireTenantForDeletion(c);
      const state = parseStateQuery(c);
      const records = await deletionStore.listForTenant(context.organizationId, state);
      return c.json({ items: await Promise.all(records.map((item) => present(deletionStore, item))) });
    });

    app.get(`${base}/:deletionId`, async (c) => {
      const deletionId = requireUuid(c.req.param("deletionId"), "deletionId");
      const context = await requireTenantForDeletion(c);
      const record = await deletionStore.get(context.organizationId, deletionId);
      if (record === undefined) {
        throw new ApiError("not_found");
      }
      return c.json(await present(deletionStore, record));
    });

    app.post(`${base}/:deletionId/verify`, async (c) => {
      enforceDeletionRateLimit(c);
      const deletionId = requireUuid(c.req.param("deletionId"), "deletionId");
      const context = await requireTenantForDeletion(c);
      const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
      const record = await verifyForTenant(c, context.organizationId, context, deletionId, body);
      return c.json(await present(deletionStore, record));
    });
  }
}
