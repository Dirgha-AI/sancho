import {
  CaregiverProxyConsent,
  DateOnly,
  MinorConsent,
  createUuidV4,
  evaluateMinorConsent,
  type CaseRecord,
  type TenantContext,
} from "@sancho/core";
import type { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { CaseStore } from "../store/case-store.js";
import { pseudonymisedSubjectRef, type DeletionRequestStore } from "../store/deletion-store.js";
import { purgeDeletionRequest } from "../store/deletion-purge-worker.js";
import { actorForContext, emitCatalogueEvent, type CatalogueAuditDeps } from "../audit/catalogue-audit.js";
import { sanitizeRoute } from "../audit/platform-audit.js";
import { MemoryProxyConsentStore } from "../shared-device/proxy-store.js";

const PAGE_LIMIT = 100;

const HandoverBody = z.strictObject({
  locked: z.literal(true),
  previousSubjectCleared: z.literal(true),
});

const CaregiverProxyBody = z.strictObject({
  kind: z.literal("caregiver_proxy"),
  caregiverId: z.string().refine((value) => value.trim().length > 0, "must not be blank"),
  explicitConsent: z.boolean(),
  grantedBySubject: z.boolean(),
  expiresAtISO: z.iso.datetime().optional(),
});

const MinorGuardianBody = z.strictObject({
  kind: z.literal("minor_guardian"),
  subjectId: z.string().refine((value) => value.trim().length > 0, "must not be blank"),
  dateOfBirth: DateOnly,
  guardianConsent: z.boolean(),
  minorAssent: z.boolean(),
  explicitConsent: z.boolean(),
});

const ProxyConsentBody = z.discriminatedUnion("kind", [CaregiverProxyBody, MinorGuardianBody]);

export interface SharedDeviceRouteDeps {
  readonly store: CaseStore;
  readonly deletionStore?: DeletionRequestStore;
  readonly demoMode: boolean;
  readonly auth: TenantAuthOptions;
  readonly platformAudit?: CatalogueAuditDeps["platformAudit"];
  readonly auditLedger?: CatalogueAuditDeps["auditLedger"];
  readonly now: () => number;
  readonly proxyStore?: MemoryProxyConsentStore;
}

function isSubjectScoped(context: TenantContext, demoMode: boolean): boolean {
  return !demoMode && !context.roles.includes("clinician") && !context.roles.includes("org_admin");
}

/** Lists every live case bound to the caller's own subject (paginated store reads). */
async function listOwnCases(
  store: CaseStore,
  context: TenantContext,
  demoMode: boolean,
): Promise<readonly CaseRecord[]> {
  const scoped = isSubjectScoped(context, demoMode);
  const items: CaseRecord[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await store.list({
      limit: PAGE_LIMIT,
      organizationId: context.organizationId,
      includeUnowned: demoMode,
      ...(scoped ? { subjectId: context.subjectId } : {}),
      ...(cursor === undefined ? {} : { cursor }),
    });
    items.push(...page.items);
    if (page.nextCursor === undefined) break;
    cursor = page.nextCursor;
  }
  // Defence in depth: never return a record whose stored subject differs from the caller's.
  if (scoped) {
    const own: CaseRecord[] = [];
    for (const record of items) {
      if ((await store.subjectFor(record.id)) === context.subjectId) own.push(record);
    }
    return own;
  }
  // Even a tenant-wide role calling the self-export endpoint gets only its own subject's bound cases.
  const own: CaseRecord[] = [];
  for (const record of items) {
    if ((await store.subjectFor(record.id)) === context.subjectId) own.push(record);
  }
  return own;
}

export function registerSharedDeviceRoutes(app: Hono, deps: SharedDeviceRouteDeps): void {
  const { store, deletionStore, demoMode, auth, now } = deps;
  const proxyStore = deps.proxyStore ?? new MemoryProxyConsentStore();
  const auditDeps: CatalogueAuditDeps = {
    platformAudit: deps.platformAudit,
    auditLedger: deps.auditLedger,
    now,
  };

  async function contextFor(c: Context): Promise<TenantContext> {
    return readTenantContext(c, demoMode, auth);
  }

  function nowISO(): string {
    return new Date(now()).toISOString();
  }

  async function emit(
    c: Context,
    context: TenantContext,
    action: Parameters<typeof emitCatalogueEvent>[1]["action"],
    metadata: Readonly<Record<string, number | boolean>>,
  ): Promise<void> {
    await emitCatalogueEvent(auditDeps, {
      ...actorForContext(context),
      action,
      organizationId: context.organizationId,
      route: sanitizeRoute(c.req.method, c.req.path),
      metadata,
      posture: "fail_closed",
    });
  }

  app.post("/v1/device/lock", async (c) => {
    const context = await contextFor(c);
    await emit(c, context, "device_lock", { locked: true });
    return c.body(null, 204);
  });

  app.post("/v1/device/handover", async (c) => {
    const context = await contextFor(c);
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = HandoverBody.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    await emit(c, context, "device_handover", {
      locked: true,
      previous_subject_cleared: true,
    });
    return c.body(null, 204);
  });

  app.get("/v1/me/export", async (c) => {
    const context = await contextFor(c);
    requireTenantAction(context, "export", context.organizationId);
    const cases = await listOwnCases(store, context, demoMode);
    await emit(c, context, "subject_access", { case_count: cases.length, exported: true });
    return c.json({ exportedAtISO: nowISO(), cases });
  });

  app.delete("/v1/me/data", async (c) => {
    const context = await contextFor(c);
    requireTenantAction(context, "delete", context.organizationId);
    const cases = await listOwnCases(store, context, demoMode);
    const atISO = nowISO();
    if (deletionStore !== undefined) {
      // Fail closed before any emission or shred if a case is under legal hold / rejected.
      for (const record of cases) {
        const organizationId = (await store.organizationFor(record.id)) ?? context.organizationId;
        const entry = await deletionStore.getForCase(organizationId, record.id);
        if (entry?.state === "legal_hold_paused" || entry?.legalHold || entry?.state === "rejected") {
          throw new ApiError("conflict", ["state"]);
        }
      }
    }
    await emit(c, context, "subject_wipe", { case_count: cases.length, started: true });
    for (const record of cases) {
      if (deletionStore === undefined) {
        await store.delete(record.id);
        continue;
      }
      if (store.tombstoneCase === undefined) {
        throw new Error("case store does not support tombstone deletion");
      }
      const organizationId = (await store.organizationFor(record.id)) ?? context.organizationId;
      let entry = await deletionStore.getForCase(organizationId, record.id);
      if (entry === undefined) {
        entry = await deletionStore.create({
          organizationId,
          caseId: record.id,
          subjectRef: pseudonymisedSubjectRef(context.subjectId),
          reasonCode: "subject_request",
          requestedAtISO: atISO,
        });
      }
      if (entry.state === "requested") {
        entry = await deletionStore.verify(organizationId, entry.id, {
          atISO,
          verifiedByRef: pseudonymisedSubjectRef(context.subjectId),
        });
      }
      if (entry.state === "purged") {
        await store.tombstoneCase(record.id, { deletedAtISO: atISO, deletionId: entry.id });
        continue;
      }
      const outcome = await purgeDeletionRequest(
        {
          caseStore: store,
          deletionStore,
          now: () => new Date(atISO),
        },
        { organizationId, deletionId: entry.id, atISO },
      );
      if (outcome.kind !== "purged") {
        if (outcome.reason === "legal_hold_paused" || outcome.reason === "rejected" || outcome.reason === "not_verified") {
          throw new ApiError("conflict", ["state"]);
        }
        throw new Error("deletion purge could not complete");
      }
    }
    return c.json({ deletedCount: cases.length });
  });

  app.get("/v1/me/proxy-consent", async (c) => {
    const context = await contextFor(c);
    return c.json({
      caregiver: await proxyStore.listCaregiver(context.organizationId, context.subjectId),
      minor: await proxyStore.listMinor(context.organizationId, context.subjectId),
    });
  });

  app.post("/v1/me/proxy-consent", async (c) => {
    const context = await contextFor(c);
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = ProxyConsentBody.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    if (parsed.data.kind === "caregiver_proxy") {
      if (!parsed.data.explicitConsent) throw new ApiError("invalid_request", ["explicitConsent"]);
      if (!parsed.data.grantedBySubject) throw new ApiError("invalid_request", ["grantedBySubject"]);
      const consent = CaregiverProxyConsent.safeParse({
        consentId: createUuidV4(),
        caregiverId: parsed.data.caregiverId,
        subjectId: context.subjectId,
        scope: "care_proxy",
        explicitConsent: true,
        grantedBySubject: true,
        grantedAtISO: nowISO(),
        ...(parsed.data.expiresAtISO === undefined ? {} : { expiresAtISO: parsed.data.expiresAtISO }),
      });
      if (!consent.success) throw new ApiError("invalid_request", issuePaths(consent.error.issues));
      await proxyStore.addCaregiver(context.organizationId, context.subjectId, consent.data);
      await emit(c, context, "caregiver_proxy_consent", {
        explicit: true,
        granted_by_subject: true,
        has_expiry: consent.data.expiresAtISO !== undefined,
      });
      return c.json({ consent: consent.data }, 201);
    }
    if (!parsed.data.explicitConsent) throw new ApiError("invalid_request", ["explicitConsent"]);
    if (!parsed.data.guardianConsent) throw new ApiError("invalid_request", ["guardianConsent"]);
    if (!parsed.data.minorAssent) throw new ApiError("invalid_request", ["minorAssent"]);
    const atISO = nowISO();
    const consent = MinorConsent.safeParse({
      consentId: createUuidV4(),
      subjectId: parsed.data.subjectId,
      guardianId: context.subjectId,
      dateOfBirth: parsed.data.dateOfBirth,
      guardianConsent: true,
      minorAssent: true,
      explicitConsent: true,
      recordedAtISO: atISO,
    });
    if (!consent.success) throw new ApiError("invalid_request", issuePaths(consent.error.issues));
    const decision = evaluateMinorConsent(consent.data, {
      guardianId: context.subjectId,
      subjectId: parsed.data.subjectId,
      atISO,
    });
    if (!decision.allowed) {
      throw new ApiError("invalid_request", [decision.reason === "adult_self_only" ? "dateOfBirth" : "subjectId"]);
    }
    await proxyStore.addMinor(context.organizationId, context.subjectId, consent.data);
    await emit(c, context, "minor_guardian_consent", {
      explicit: true,
      guardian_consent: true,
      minor_assent: true,
    });
    return c.json({ consent: consent.data }, 201);
  });
}
