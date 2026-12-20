import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  bundledRuleSet,
  createUuidV4,
  evaluateRules,
  ruleFingerprint,
  sha256Hex,
  type CaseRecord,
  type RuleHook,
  type RuleTrace,
  type TenantContext as TenantContextType,
} from "@sancho/core";
import type { AuditLedgerStore } from "../audit/audit-ledger.js";
import {
  actorForContext,
  emitCatalogueEvent,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute } from "../audit/platform-audit.js";
import { cardsForFiredTraces, type CdsCard } from "../cds/cards.js";
import {
  MemoryRuleOverrideLogStore,
  type RuleOverrideLogStore,
  type RuleOverrideRecord,
} from "../cds/override-log.js";
import {
  orderSelectSignalsForDraft,
  parseDraftMedicationRequest,
  patientViewSignalsForRecord,
  type DraftMedicationSummary,
} from "../cds/signals.js";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { CaseStore } from "../store/case-store.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FINGERPRINT = /^sha256:[0-9a-f]{64}$/;
const MAX_SELECTED_ORDERS = 20;

const HookInstance = z.string().min(1).max(256);
const UserSchema = z
  .object({
    fhirUser: z.string().min(1).max(512).optional(),
    id: z.string().min(1).max(256).optional(),
    resourceType: z.string().min(1).max(64).optional(),
    display: z.string().min(1).max(256).optional(),
  })
  .strict();

const PatientViewRequest = z
  .strictObject({
    hook: z.literal("patient-view"),
    hookInstance: HookInstance,
    fhirServer: z.string().min(1).max(2048).optional(),
    fhirAuthorization: z.record(z.string(), z.unknown()).optional(),
    user: UserSchema.optional(),
    context: z
      .strictObject({
        userId: z.string().min(1).max(256).optional(),
        patientId: z.string().min(1).max(256),
        encounterId: z.string().min(1).max(256).optional(),
      }),
    prefetch: z.record(z.string(), z.unknown()).optional(),
  });

const DraftOrdersBundle = z
  .object({
    resourceType: z.literal("Bundle"),
    entry: z
      .array(
        z
          .object({
            fullUrl: z.string().min(1).max(1024).optional(),
            resource: z.record(z.string(), z.unknown()),
          })
          .passthrough(),
      )
      .min(1)
      .max(200),
  })
  .passthrough();

const OrderSelectRequest = z.strictObject({
  hook: z.literal("order-select"),
  hookInstance: HookInstance,
  fhirServer: z.string().min(1).max(2048).optional(),
  fhirAuthorization: z.record(z.string(), z.unknown()).optional(),
  user: UserSchema.optional(),
  context: z.strictObject({
    userId: z.string().min(1).max(256).optional(),
    patientId: z.string().min(1).max(256),
    encounterId: z.string().min(1).max(256).optional(),
    draftOrders: DraftOrdersBundle,
    selections: z.array(z.string().min(1).max(512)).max(200).optional(),
  }),
  prefetch: z.record(z.string(), z.unknown()).optional(),
});

const OverrideRequest = z.strictObject({
  caseId: z.string().regex(UUID_V4),
  hook: z.enum(["patient-view", "order-select"]),
  ruleId: z.string().min(1).max(128),
  ruleVersion: z.string().min(1).max(64),
  ruleFingerprint: z.string().regex(FINGERPRINT),
  traceFingerprint: z.string().regex(FINGERPRINT),
  reasonCode: z.enum(["clinically_not_applicable", "already_addressed", "data_entry_error", "patient_preference", "other"]),
  reasonNote: z.string().max(500).optional(),
});

const OVERRIDE_QUERY_KEYS: ReadonlySet<string> = new Set(["caseId"]);

export interface CdsRouteDeps extends CatalogueAuditDeps {
  readonly overrideLog?: RuleOverrideLogStore;
  readonly auditLedger?: AuditLedgerStore;
}

function requireUuid(value: string, field: string): string {
  if (!UUID_V4.test(value)) throw new ApiError("invalid_request", [field]);
  return value;
}

function isSubjectScoped(context: TenantContextType, demoMode: boolean): boolean {
  return !demoMode && !context.roles.includes("clinician") && !context.roles.includes("org_admin");
}

async function requireCdsCase(
  c: Context,
  store: CaseStore,
  demoMode: boolean,
  auth: TenantAuthOptions,
  caseId: string,
): Promise<{ readonly context: TenantContextType; readonly record: CaseRecord }> {
  const context = await readTenantContext(c, demoMode, auth);
  const organizationId = await store.organizationFor(caseId);
  if (organizationId === undefined) {
    if (!demoMode || (await store.get(caseId)) === undefined) throw new ApiError("not_found");
    requireTenantAction(context, "case_read", context.organizationId);
  } else {
    requireTenantAction(context, "case_read", organizationId);
    if (isSubjectScoped(context, demoMode) && (await store.subjectFor(caseId)) !== context.subjectId) {
      throw new ApiError("not_found");
    }
  }
  const record = await store.get(caseId);
  if (record === undefined) throw new ApiError("not_found");
  return { context, record };
}

function hookMetadata(hook: RuleHook): Record<string, boolean> {
  return {
    hook_patient_view: hook === "patient-view",
    hook_order_select: hook === "order-select",
  };
}

interface SelectedOrder {
  readonly summary: DraftMedicationSummary;
  readonly resourceId?: string;
  readonly fullUrl?: string;
}

function selectedOrders(body: z.infer<typeof OrderSelectRequest>): SelectedOrder[] {
  const orders: SelectedOrder[] = [];
  const entries: { readonly fullUrl?: string; readonly resource: Record<string, unknown> }[] = body.context.draftOrders.entry;
  for (const entry of entries) {
    const summary = parseDraftMedicationRequest(entry.resource);
    if (summary === undefined) continue;
    orders.push({
      summary,
      ...(summary.resourceId === undefined ? {} : { resourceId: summary.resourceId }),
      ...(entry.fullUrl === undefined ? {} : { fullUrl: entry.fullUrl }),
    });
  }
  if (orders.length === 0) {
    throw new ApiError("invalid_request", ["context.draftOrders"]);
  }
  const selections = body.context.selections;
  if (selections === undefined) return orders.slice(0, MAX_SELECTED_ORDERS);
  const picked: SelectedOrder[] = [];
  for (const selection of selections) {
    const match = orders.find(
      (order) =>
        (order.resourceId !== undefined && selection === `MedicationRequest/${order.resourceId}`) ||
        (order.resourceId !== undefined && selection === order.resourceId) ||
        (order.fullUrl !== undefined && selection === order.fullUrl),
    );
    if (match === undefined) throw new ApiError("invalid_request", ["context.selections"]);
    if (!picked.includes(match)) picked.push(match);
  }
  if (picked.length === 0) throw new ApiError("invalid_request", ["context.selections"]);
  return picked.slice(0, MAX_SELECTED_ORDERS);
}

function overrideReasonMetadata(reasonCode: RuleOverrideRecord["reasonCode"]): Record<string, boolean> {
  return {
    reason_clinically_not_applicable: reasonCode === "clinically_not_applicable",
    reason_already_addressed: reasonCode === "already_addressed",
    reason_data_entry_error: reasonCode === "data_entry_error",
    reason_patient_preference: reasonCode === "patient_preference",
    reason_other: reasonCode === "other",
  };
}

/**
 * CDS Hooks v2 contract surface plus clinician override log.
 *
 * - `GET /v1/cds-services` — discovery (auth required).
 * - `POST /v1/cds-services/patient-view` — red-flag rule cards for a stored case.
 * - `POST /v1/cds-services/order-select` — medication order safety cards.
 * - `POST /v1/cds/overrides` — clinician override with closed reason code.
 * - `GET /v1/cds/overrides` — tenant-scoped override log (audit access).
 *
 * Every rule trace, card, override record and audit row carries structural
 * values only (booleans, counts, closed enums, rule/citation refs). Patient
 * transcripts, medication names, instructions and free-text override notes
 * never reach a response, audit row or log line.
 */
export function registerCdsRoutes(
  app: Hono,
  store: CaseStore,
  demoMode: boolean,
  auth: TenantAuthOptions,
  deps: CdsRouteDeps = {},
): void {
  const audit: CatalogueAuditDeps = {
    ...(deps.platformAudit === undefined ? {} : { platformAudit: deps.platformAudit }),
    ...(deps.auditLedger === undefined ? {} : { auditLedger: deps.auditLedger }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
  const overrideLog: RuleOverrideLogStore = deps.overrideLog ?? new MemoryRuleOverrideLogStore();
  const now = deps.now ?? Date.now;

  async function emitHookAudit(
    c: Context,
    context: TenantContextType,
    caseId: string,
    hook: RuleHook,
    counts: { readonly orders: number; readonly evaluated: number; readonly fired: number; readonly cards: number },
  ): Promise<void> {
    await emitCatalogueEvent(audit, {
      ...actorForContext(context),
      action: "cds_hook_invoked",
      organizationId: context.organizationId,
      caseId,
      route: sanitizeRoute(c.req.method, c.req.path),
      metadata: {
        ...hookMetadata(hook),
        orders_evaluated: counts.orders,
        rules_evaluated: counts.evaluated,
        rules_fired: counts.fired,
        cards_emitted: counts.cards,
      },
      posture: "fail_closed",
    });
  }

  app.get("/v1/cds-services", async (c) => {
    await readTenantContext(c, demoMode, auth);
    return c.json({
      services: [
        {
          id: "patient-view",
          hook: "patient-view",
          title: "Sancho red-flag screen",
          description: "Deterministic red-flag screening cards with explainable rule traces and citations.",
        },
        {
          id: "order-select",
          hook: "order-select",
          title: "Sancho medication order safety",
          description: "Deterministic medication order safety cards with explainable rule traces and citations.",
        },
      ],
    });
  });

  app.post("/v1/cds-services/patient-view", async (c) => {
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = PatientViewRequest.safeParse(body);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    const caseId = requireUuid(parsed.data.context.patientId, "context.patientId");
    const { context, record } = await requireCdsCase(c, store, demoMode, auth, caseId);
    const signals = patientViewSignalsForRecord(record);
    const evaluation = evaluateRules({ hook: "patient-view", signals });
    const cards = cardsForFiredTraces(evaluation.traces);
    await emitHookAudit(c, context, caseId, "patient-view", {
      orders: 0,
      evaluated: evaluation.traces.length,
      fired: evaluation.fired.length,
      cards: cards.length,
    });
    return c.json({ cards });
  });

  app.post("/v1/cds-services/order-select", async (c) => {
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = OrderSelectRequest.safeParse(body);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    const caseId = requireUuid(parsed.data.context.patientId, "context.patientId");
    const { context, record } = await requireCdsCase(c, store, demoMode, auth, caseId);
    const orders = selectedOrders(parsed.data);
    const traces: RuleTrace[] = [];
    for (const order of orders) {
      const signals = orderSelectSignalsForDraft(record, order.summary);
      const evaluation = evaluateRules({ hook: "order-select", signals });
      traces.push(...evaluation.traces);
    }
    const cardsByUuid = new Map<string, CdsCard>();
    for (const card of cardsForFiredTraces(traces)) {
      if (!cardsByUuid.has(card.uuid)) cardsByUuid.set(card.uuid, card);
    }
    const cards = [...cardsByUuid.values()];
    const fired = traces.filter((trace) => trace.fired).length;
    await emitHookAudit(c, context, caseId, "order-select", {
      orders: orders.length,
      evaluated: traces.length,
      fired,
      cards: cards.length,
    });
    return c.json({ cards });
  });

  app.post("/v1/cds/overrides", async (c) => {
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = OverrideRequest.safeParse(body);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    const input = parsed.data;
    const context = await readTenantContext(c, demoMode, auth);
    const organizationId = await store.organizationFor(input.caseId);
    if (organizationId === undefined) {
      if (!demoMode || (await store.get(input.caseId)) === undefined) throw new ApiError("not_found");
      requireTenantAction(context, "clinician_approval", context.organizationId);
    } else {
      requireTenantAction(context, "clinician_approval", organizationId);
    }
    const record = await store.get(input.caseId);
    if (record === undefined) throw new ApiError("not_found");
    const rule = bundledRuleSet.rules.find((candidate) => candidate.id === input.ruleId);
    if (
      rule === undefined ||
      rule.hook !== input.hook ||
      rule.version !== input.ruleVersion ||
      ruleFingerprint(rule) !== input.ruleFingerprint
    ) {
      throw new ApiError("invalid_request", ["ruleId", "ruleVersion", "ruleFingerprint"]);
    }
    if (input.hook === "patient-view") {
      const evaluation = evaluateRules({ hook: "patient-view", signals: patientViewSignalsForRecord(record) });
      const matches = evaluation.traces.some(
        (trace) => trace.ruleId === input.ruleId && trace.traceFingerprint === input.traceFingerprint,
      );
      if (!matches) throw new ApiError("invalid_request", ["traceFingerprint"]);
    }
    const reasonNote = input.reasonNote;
    const hasReasonNote = reasonNote !== undefined && reasonNote.trim().length > 0;
    const override: RuleOverrideRecord = {
      id: createUuidV4(),
      atISO: new Date(now()).toISOString(),
      organizationId: context.organizationId,
      caseId: input.caseId,
      hook: input.hook,
      ruleId: input.ruleId,
      ruleVersion: input.ruleVersion,
      ruleFingerprint: input.ruleFingerprint,
      traceFingerprint: input.traceFingerprint,
      reasonCode: input.reasonCode,
      hasReasonNote,
      ...(hasReasonNote ? { reasonNoteDigest: `sha256:${sha256Hex(reasonNote)}` } : {}),
      ...actorForContext(context),
    };
    await emitCatalogueEvent(audit, {
      ...actorForContext(context),
      action: "cds_override_recorded",
      organizationId: context.organizationId,
      caseId: input.caseId,
      route: sanitizeRoute(c.req.method, c.req.path),
      metadata: {
        ...hookMetadata(input.hook),
        ...overrideReasonMetadata(input.reasonCode),
        has_reason_note: hasReasonNote,
      },
      posture: "fail_closed",
    });
    await overrideLog.append(override);
    return c.json({ override }, 201);
  });

  app.get("/v1/cds/overrides", async (c) => {
    const queries = c.req.queries();
    if (Object.keys(queries).some((key) => !OVERRIDE_QUERY_KEYS.has(key))) {
      throw new ApiError("invalid_request", ["query"]);
    }
    if ((queries.caseId ?? []).length > 1) throw new ApiError("invalid_request", ["query"]);
    const rawCaseId = queries.caseId?.[0];
    const caseId = rawCaseId === undefined ? undefined : requireUuid(rawCaseId, "caseId");
    const context = await readTenantContext(c, demoMode, auth);
    requireTenantAction(context, "audit_access", context.organizationId);
    const entries = await overrideLog.entriesFor(context.organizationId);
    const overrides = caseId === undefined ? entries : entries.filter((entry) => entry.caseId === caseId);
    return c.json({ overrides });
  });
}
