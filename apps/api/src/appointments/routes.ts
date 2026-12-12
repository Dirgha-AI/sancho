/**
 * Tenant-scoped appointments API, mounted at `/v1/appointments`.
 *
 * Routes: `POST /v1/appointments` (book), `GET /v1/appointments` (list by window/status),
 * `GET /v1/appointments/:id`, `POST /v1/appointments/:id/reschedule`,
 * `POST /v1/appointments/:id/cancel`. Auth mirrors `routes/cases.ts`: bounded JSON, the
 * tenant reader, then `requireTenantAction` with `case_read`/`case_write` (appointments have
 * no tenant actions of their own), then the subject binding below.
 *
 * Auth adaptation, documented: this tree's tenant reader is the synchronous HS256 one
 * (`readTenantContext`) — there is no async OIDC reader and no demo-clinician context here.
 * Demo mode and verified-JWT callers work unchanged; restoring an async OIDC path is a
 * separate identity-port decision and must not be assumed by clients of these routes.
 *
 * Access rule (documented, fail-closed):
 * 1. Tenant outer boundary: the record's `tenantId` must equal the caller's organization.
 *    An unknown id is 404; an id owned by another tenant is 403 (matching the cases
 *    routes' tenant layer). Integrated P0-1 alignment: a same-tenant record the caller
 *    is not subject-bound to is **404** (fail-closed, no existence oracle), exactly
 *    like `requireSubjectAccess` in the cases routes.
 * 2. Inside the tenant, subject binding — not role alone:
 *    - a patient/caregiver may only touch appointments whose `patientSubjectId` is themselves;
 *    - a clinician may touch appointments assigned to them (`clinicianSubjectId` is themselves)
 *      and unassigned appointments (the department pool: `TenantContext` carries no department
 *      claim, so this port cannot evaluate department membership and treats unassigned as the
 *      pool — recorded here as an honest limitation, not a silent widening);
 *    - `org_admin` may read any appointment in the tenant and book/reschedule/cancel when bound
 *      as patient or clinician above, except list/read where any-in-tenant is allowed;
 *    - `support_readonly` may read any appointment in the tenant, never write (the
 *      `case_write` tenant action denies it before binding is consulted);
 *    - the synthetic demo context may touch appointments bound by patient, clinician or
 *      creator subject.
 * 3. Booking: a patient/caregiver may book only for themselves; a clinician or org_admin may
 *    book for any patient in the tenant.
 *
 * Server-owned on create: `id`, `tenantId`, `status` (always `scheduled`), `createdBy` and the
 * timestamps. A body carrying them fails the strict schema. `caseId` is an opaque same-tenant
 * link: this port does not validate it against the case store (no case-store dependency here).
 * Terminal appointments (`cancelled`/`completed`/`no_show`) cannot be rescheduled or cancelled
 * again: 409 `conflict`.
 *
 * Honest slots: booking or rescheduling onto a slot already held by another active
 * appointment for the same patient or assigned clinician is a 409 `conflict` (enforced by
 * the store). The requested time is never silently moved to a nearby free slot; the caller
 * must choose again explicitly.
 */
import {
  AppointmentStatus,
  canCancelAppointment,
  canRescheduleAppointment,
  createUuidV4,
  type AppointmentRecordV1 as AppointmentRecordV1Document,
  type AppointmentSource,
  type TenantContext as TenantContextType,
} from "@sancho/core";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import {
  actorForContext,
  emitCatalogueEvent,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute } from "../audit/platform-audit.js";
import type { AppointmentStore } from "./store.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIST_QUERY_KEYS: ReadonlySet<string> = new Set(["from", "to", "status", "limit"]);
const MAX_LIST_LIMIT = 200;
const DEFAULT_LIST_LIMIT = 100;

const subjectId = z.string().trim().min(1).max(256);
const instant = z.iso.datetime();

const BookAppointmentRequest = z
  .strictObject({
    caseId: z.string().regex(UUID_V4).optional(),
    patientSubjectId: subjectId,
    clinicianSubjectId: subjectId.optional(),
    department: z.string().trim().min(1).max(128).optional(),
    serviceType: z.string().trim().min(1).max(200).optional(),
    notes: z.string().max(2000).optional(),
    startsAt: instant,
    endsAt: instant,
    source: z.enum(["voice", "walkin", "api"]).optional(),
  })
  .superRefine((body, context) => {
    if (Date.parse(body.endsAt) <= Date.parse(body.startsAt)) {
      context.addIssue({ code: "custom", message: "endsAt must be after startsAt", path: ["endsAt"] });
    }
  });

const RescheduleAppointmentRequest = z
  .strictObject({ startsAt: instant, endsAt: instant })
  .superRefine((body, context) => {
    if (Date.parse(body.endsAt) <= Date.parse(body.startsAt)) {
      context.addIssue({ code: "custom", message: "endsAt must be after startsAt", path: ["endsAt"] });
    }
  });

/** Cancel accepts an optional free-text reason, validated then discarded (never stored or logged). */
const CancelAppointmentRequest = z.strictObject({ reason: z.string().max(500).optional() });

function requireUuid(value: string, field: string): string {
  if (!UUID_V4.test(value)) {
    throw new ApiError("invalid_request", [field]);
  }
  return value;
}

function isClinicianLike(context: TenantContextType): boolean {
  return context.roles.includes("clinician");
}

function isPatientLike(context: TenantContextType): boolean {
  return context.roles.includes("patient") || context.roles.includes("caregiver");
}

/**
 * The subject binding from the module header. `write` additionally requires an assigned or
 * pool clinician for clinician callers (an unassigned appointment may be claimed by the first
 * clinician who reschedules/cancels it, which the update records as assigned).
 */
export function canAccessAppointment(
  context: TenantContextType,
  record: AppointmentRecordV1Document,
  access: "read" | "write",
): boolean {
  if (context.organizationId !== record.tenantId) return false;
  if (context.demo) {
    return (
      record.patientSubjectId === context.subjectId ||
      record.clinicianSubjectId === context.subjectId ||
      record.createdBy === context.subjectId
    );
  }
  if (isPatientLike(context) && record.patientSubjectId === context.subjectId) return true;
  if (isClinicianLike(context)) {
    if (record.clinicianSubjectId === context.subjectId) return true;
    if (record.clinicianSubjectId === undefined) return true;
    return false;
  }
  if (context.roles.includes("org_admin")) {
    if (access === "read") return true;
    return record.patientSubjectId === context.subjectId || record.clinicianSubjectId === context.subjectId;
  }
  if (context.roles.includes("support_readonly")) return access === "read";
  return false;
}

function canBookFor(context: TenantContextType, patientSubjectId: string): boolean {
  if (context.demo) return true;
  if (isClinicianLike(context) || context.roles.includes("org_admin")) return true;
  if (isPatientLike(context)) return patientSubjectId === context.subjectId;
  return false;
}

/**
 * Registers the appointment routes on the app at their full `/v1/appointments` paths,
 * following `registerCaseRoutes`. The caller guarantees `requireTenantContext` covers these
 * paths (see `createApp`); each handler still reads the verified context itself.
 */
export function registerAppointmentRoutes(
  app: Hono,
  store: AppointmentStore,
  demoMode: boolean,
  auth: TenantAuthOptions,
  auditDeps?: CatalogueAuditDeps,
): void {
  const audit: CatalogueAuditDeps = auditDeps ?? {};
  const nowIso = (): string => new Date((auth.now ?? Date.now)()).toISOString();

  // E5 audit at the route layer: create/reschedule/cancel/read are state
  // changes/disclosures (fail-closed before the response); tenant refusals
  // are fail-open rows. Subject mismatches answer bare 404 and emit nothing.
  async function emitAppointment(
    c: Context,
    context: TenantContextType,
    action: "appointment_created" | "appointment_rescheduled" | "appointment_cancelled" | "appointment_read" | "appointment_refused",
    metadata: Readonly<Record<string, number | boolean>>,
    posture: "fail_closed" | "fail_open",
    caseId?: string,
  ): Promise<void> {
    await emitCatalogueEvent(audit, {
      ...actorForContext(context),
      action,
      organizationId: context.organizationId,
      ...(caseId === undefined ? {} : { caseId }),
      route: sanitizeRoute(c.req.method, c.req.path),
      metadata,
      posture,
    });
  }

  async function requireTenantOrRefused(
    c: Context,
    context: TenantContextType,
    action: "case_read" | "case_write",
    organizationId: string,
  ): Promise<void> {
    try {
      requireTenantAction(context, action, organizationId);
    } catch (error) {
      if (error instanceof ApiError && error.code === "tenant_access_denied") {
        await emitAppointment(c, context, "appointment_refused", { refused: true }, "fail_open");
      }
      throw error;
    }
  }

  async function loadForAccess(
    c: Context,
    id: string,
    action: "case_read" | "case_write",
    access: "read" | "write",
  ): Promise<{ readonly context: TenantContextType; readonly record: AppointmentRecordV1Document }> {
    const context = readTenantContext(c, demoMode, auth);
    const tenantId = await store.tenantFor(id);
    if (tenantId === undefined) throw new ApiError("not_found");
    await requireTenantOrRefused(c, context, action, tenantId);
    const record = await store.get(id, tenantId);
    if (record === undefined) throw new ApiError("not_found");
    if (!canAccessAppointment(context, record, access)) {
      // P0-1: cross-subject is indistinguishable from unknown id (404, no row).
      throw new ApiError("not_found");
    }
    return { context, record };
  }

  app.post("/v1/appointments", async (c) => {
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = BookAppointmentRequest.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const context = readTenantContext(c, demoMode, auth);
    await requireTenantOrRefused(c, context, "case_write", context.organizationId);
    if (!canBookFor(context, parsed.data.patientSubjectId)) {
      await emitAppointment(c, context, "appointment_refused", { refused: true }, "fail_open");
      throw new ApiError("tenant_access_denied", ["patientSubjectId"]);
    }
    const at = nowIso();
    const source: AppointmentSource = parsed.data.source ?? "api";
    const record: AppointmentRecordV1Document = {
      id: createUuidV4(),
      tenantId: context.organizationId,
      ...(parsed.data.caseId === undefined ? {} : { caseId: parsed.data.caseId }),
      patientSubjectId: parsed.data.patientSubjectId,
      ...(parsed.data.clinicianSubjectId === undefined
        ? isClinicianLike(context) && !context.demo
          ? { clinicianSubjectId: context.subjectId }
          : {}
        : { clinicianSubjectId: parsed.data.clinicianSubjectId }),
      ...(parsed.data.department === undefined ? {} : { department: parsed.data.department }),
      ...(parsed.data.serviceType === undefined ? {} : { serviceType: parsed.data.serviceType }),
      ...(parsed.data.notes === undefined ? {} : { notes: parsed.data.notes }),
      startsAt: new Date(parsed.data.startsAt).toISOString(),
      endsAt: new Date(parsed.data.endsAt).toISOString(),
      status: "scheduled",
      source,
      createdBy: context.subjectId,
      createdAt: at,
      updatedAt: at,
    };
    const created = await store.create(record);
    await emitAppointment(c, context, "appointment_created", { created: true }, "fail_closed", created.caseId);
    return c.json(created, 201);
  });

  app.get("/v1/appointments", async (c) => {
    const queries = c.req.queries();
    if (Object.keys(queries).some((key) => !LIST_QUERY_KEYS.has(key))) {
      throw new ApiError("invalid_request", ["query"]);
    }
    for (const key of LIST_QUERY_KEYS) {
      if ((queries[key] ?? []).length > 1) throw new ApiError("invalid_request", ["query"]);
    }
    let status: AppointmentRecordV1Document["status"] | undefined;
    const rawStatus = queries.status?.[0];
    if (rawStatus !== undefined) {
      const parsed = AppointmentStatus.safeParse(rawStatus);
      if (!parsed.success) throw new ApiError("invalid_request", ["status"]);
      status = parsed.data;
    }
    const from = queries.from?.[0];
    const to = queries.to?.[0];
    for (const [value, field] of [
      [from, "from"],
      [to, "to"],
    ] as const) {
      if (value !== undefined && !instant.safeParse(value).success) {
        throw new ApiError("invalid_request", [field]);
      }
    }
    if (from !== undefined && to !== undefined && Date.parse(from) > Date.parse(to)) {
      throw new ApiError("invalid_request", ["from", "to"]);
    }
    let limit = DEFAULT_LIST_LIMIT;
    const rawLimit = queries.limit?.[0];
    if (rawLimit !== undefined) {
      if (!/^[1-9][0-9]*$/.test(rawLimit)) throw new ApiError("invalid_request", ["limit"]);
      limit = Number(rawLimit);
      if (limit > MAX_LIST_LIMIT) throw new ApiError("invalid_request", ["limit"]);
    }

    const context = readTenantContext(c, demoMode, auth);
    await requireTenantOrRefused(c, context, "case_read", context.organizationId);
    const rows = await store.list({
      tenantId: context.organizationId,
      ...(from === undefined ? {} : { from: new Date(from).toISOString() }),
      ...(to === undefined ? {} : { to: new Date(to).toISOString() }),
      ...(status === undefined ? {} : { status }),
    });
    const items = rows
      .filter((record) => canAccessAppointment(context, record, "read"))
      .slice(0, limit);
    return c.json({ items });
  });

  app.get("/v1/appointments/:id", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    const { context, record } = await loadForAccess(c, id, "case_read", "read");
    await emitAppointment(c, context, "appointment_read", { read: true }, "fail_closed", record.caseId);
    return c.json(record);
  });

  app.post("/v1/appointments/:id/reschedule", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = RescheduleAppointmentRequest.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const { context, record } = await loadForAccess(c, id, "case_write", "write");
    if (!canRescheduleAppointment(record)) {
      throw new ApiError("conflict", ["status"]);
    }
    const updated: AppointmentRecordV1Document = {
      ...record,
      startsAt: new Date(parsed.data.startsAt).toISOString(),
      endsAt: new Date(parsed.data.endsAt).toISOString(),
      // A pool clinician acting on an unassigned appointment becomes its assignee.
      ...(record.clinicianSubjectId === undefined && isClinicianLike(context) && !context.demo
        ? { clinicianSubjectId: context.subjectId }
        : {}),
      updatedAt: nowIso(),
    };
    const rescheduled = await store.update(updated);
    await emitAppointment(c, context, "appointment_rescheduled", { rescheduled: true }, "fail_closed", rescheduled.caseId);
    return c.json(rescheduled);
  });

  app.post("/v1/appointments/:id/cancel", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    // Empty body is a valid cancel (the reason is optional and discarded either way).
    const rawBody: unknown =
      c.req.raw.body === null || c.req.raw.headers.get("content-length") === "0"
        ? {}
        : await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = CancelAppointmentRequest.safeParse(rawBody);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const { context, record } = await loadForAccess(c, id, "case_write", "write");
    if (!canCancelAppointment(record)) {
      throw new ApiError("conflict", ["status"]);
    }
    const updated: AppointmentRecordV1Document = {
      ...record,
      status: "cancelled",
      // A pool clinician acting on an unassigned appointment becomes its assignee.
      ...(record.clinicianSubjectId === undefined && isClinicianLike(context) && !context.demo
        ? { clinicianSubjectId: context.subjectId }
        : {}),
      updatedAt: nowIso(),
    };
    const cancelled = await store.update(updated);
    await emitAppointment(c, context, "appointment_cancelled", { cancelled: true }, "fail_closed", cancelled.caseId);
    return c.json(cancelled);
  });
}
