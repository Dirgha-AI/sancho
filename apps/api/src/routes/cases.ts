import {
  CaseRecord,
  CaseStatus,
  Prescription,
  createApprovedInstruction,
  createAuditId,
  toFhirR4Bundle,
  type AuditEvent,
} from "@sancho/core";
import { generateSigningKeyPair, type SigningKeyPair } from "@sancho/governance";
import type { Hono } from "hono";
import type { Context } from "hono";
import { ApiError, issuePaths } from "../errors.js";
import { approvalSignatureValid } from "../governance/approval-signature.js";
import { issueApprovalReceipt } from "../governance/receipt-issuance.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import type { CaseStore } from "../store/case-store.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIST_PAGE_SIZE = 20;
const QUERY_KEYS: ReadonlySet<string> = new Set(["status", "cursor"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireUuid(value: string, field: string): string {
  if (!UUID_V4.test(value)) {
    throw new ApiError("invalid_request", [field]);
  }
  return value;
}

/**
 * Registers the case routes: create or update, read, review queue, and approval. Every stored case is checked with
 * core's `CaseRecord` schema, and every approval goes through core's `createApprovedInstruction`.
 */
export function registerCaseRoutes(
  app: Hono,
  store: CaseStore,
  demoMode: boolean,
  auth: TenantAuthOptions,
  trustedClinicianKeys: readonly string[] = [],
  receiptSigningKeys: SigningKeyPair = generateSigningKeyPair(),
): void {
  function contextFor(c: Context) {
    return readTenantContext(c, demoMode, auth);
  }

  async function requireCase(
    c: Context,
    id: string,
    action: "case_read" | "case_write" | "clinician_approval" | "delete" | "export",
  ) {
    const context = contextFor(c);
    const organizationId = await store.organizationFor(id);
    if (organizationId === undefined) {
      if (!demoMode || (await store.get(id)) === undefined) throw new ApiError("not_found");
      requireTenantAction(context, action, context.organizationId);
      return context;
    }
    requireTenantAction(context, action, organizationId);
    return context;
  }
  app.post("/v1/cases", async (c) => {
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = CaseRecord.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const idempotencyKey = c.req.header("Idempotency-Key");
    if (idempotencyKey !== undefined && idempotencyKey !== parsed.data.id) {
      throw new ApiError("invalid_request", ["Idempotency-Key"]);
    }
    if (
      parsed.data.clinicianStatus !== "needs_review" ||
      parsed.data.prescriptions.length > 0 ||
      parsed.data.auditEvents.length > 0
    ) {
      throw new ApiError("invalid_request", ["clinicianStatus", "prescriptions", "auditEvents"]);
    }
    const context = contextFor(c);
    requireTenantAction(context, "case_write", context.organizationId);
    const owner = await store.organizationFor(parsed.data.id);
    if (owner === undefined && !demoMode && (await store.get(parsed.data.id)) !== undefined) {
      throw new ApiError("not_found");
    }
    if (owner !== undefined) requireTenantAction(context, "case_write", owner);
    const { created } = await store.upsert(parsed.data, context.organizationId);
    return c.json(parsed.data, created ? 201 : 200);
  });

  app.get("/v1/cases/:id", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    await requireCase(c, id, "case_read");
    const record = await store.get(id);
    if (record === undefined) {
      throw new ApiError("not_found");
    }
    return c.json(record);
  });

  app.get("/v1/cases/:id/receipt", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    await requireCase(c, id, "case_read");
    const receipt = await store.receiptFor(id);
    if (receipt === undefined) {
      throw new ApiError("not_found");
    }
    return c.json(receipt);
  });

  app.get("/v1/cases/:id/fhir", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    await requireCase(c, id, "export");
    const record = await store.get(id);
    if (record === undefined) throw new ApiError("not_found");
    return c.body(JSON.stringify(toFhirR4Bundle(record)), 200, { "content-type": "application/fhir+json" });
  });

  app.get("/v1/cases", async (c) => {
    const queries = c.req.queries();
    if (Object.keys(queries).some((key) => !QUERY_KEYS.has(key))) {
      throw new ApiError("invalid_request", ["query"]);
    }
    const statusValues = queries.status ?? [];
    const cursorValues = queries.cursor ?? [];
    if (statusValues.length > 1 || cursorValues.length > 1) {
      throw new ApiError("invalid_request", ["query"]);
    }

    let status: CaseStatus | undefined;
    const rawStatus = statusValues[0];
    if (rawStatus !== undefined) {
      const parsed = CaseStatus.safeParse(rawStatus);
      if (!parsed.success) {
        throw new ApiError("invalid_request", ["status"]);
      }
      status = parsed.data;
    }

    const rawCursor = cursorValues[0];
    const cursor = rawCursor === undefined ? undefined : requireUuid(rawCursor, "cursor");
    const context = contextFor(c);
    requireTenantAction(context, "case_read", context.organizationId);
    const page = await store.list({
      status,
      cursor,
      limit: LIST_PAGE_SIZE,
      organizationId: context.organizationId,
      includeUnowned: demoMode,
    });
    return c.json({ items: page.items, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) });
  });

  app.delete("/v1/cases/:id", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    await requireCase(c, id, "delete");
    await store.delete(id);
    return c.body(null, 204);
  });

  app.post("/v1/cases/:id/approve", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    const context = await requireCase(c, id, "clinician_approval");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const input = isRecord(body) ? body.prescription : undefined;
    if (!isRecord(input)) {
      throw new ApiError("invalid_request", ["prescription"]);
    }
    if ((await store.get(id)) === undefined) {
      throw new ApiError("not_found");
    }

    // With trusted clinician keys configured, the approval must be signed. Stripping
    // the signature is refused before any prescription is stored.
    if (trustedClinicianKeys.length > 0) {
      const signature = isRecord(body) ? body.signature : undefined;
      if (!approvalSignatureValid(signature, { caseId: id, prescription: input }, trustedClinicianKeys)) {
        throw new ApiError("approval_signature_invalid");
      }
    }

    const approval = createApprovedInstruction({
      ...input,
      clinicianId: context.subjectId,
      approvedAtISO: new Date((auth.now ?? Date.now)()).toISOString(),
    });
    if (!approval.ok) {
      throw new ApiError("incomplete_approval", approval.missing);
    }

    const { prescriptionId, ...fields } = approval.value;
    const prescription = Prescription.safeParse({ id: prescriptionId, ...fields });
    if (!prescription.success) {
      throw new ApiError("incomplete_approval", ["prescription"]);
    }

    const event: AuditEvent = {
      id: createAuditId(),
      atISO: prescription.data.approvedAtISO,
      actorType: "clinician",
      actorId: approval.value.clinicianId,
      action: "approve_instruction",
      caseId: id,
    };
    // Signed before the store write, so a signing failure stores no approval and no receipt.
    const receipt = issueApprovalReceipt({
      receiptId: event.id,
      caseId: id,
      prescription: prescription.data,
      keys: receiptSigningKeys,
    });
    await store.approve(id, prescription.data, event, receipt);
    return c.json({ ...approval.value, receipt });
  });
}
