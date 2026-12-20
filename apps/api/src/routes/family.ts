import {
  CONSULTANT_GRANT_TTL_MS,
  FamilyMember,
  ShareGrant,
  consultantExpiresAtISO,
  createUuidV4,
  parseFamilyVault,
  type ContributeTier,
  type TenantAction,
  type TenantContext,
} from "@sancho/core";
import type { Hono } from "hono";
import type { Context } from "hono";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { FamilyScope, FamilyStore } from "../family/store.js";
import {
  buildFamilyAuditEvent,
  noopFamilyAuditEmit,
  subjectRefHash,
  type FamilyAuditEmit,
  type FamilyAuditEvent,
} from "../family/audit.js";
import { signOptInReceipt, type OptInReceiptSigning } from "../family/receipts.js";

export interface FamilyRouteDeps {
  /** Audit emit seam (PR-5). Default no-op; production injects the ledger sink. */
  readonly auditEmit?: FamilyAuditEmit;
  /** Opt-in receipt signing seam. Default: ephemeral-dev pair generated at registration. */
  readonly optInSigning?: OptInReceiptSigning;
}

/**
 * Family/Share routes (PR-2). Subject binding follows this scratch's
 * existing pattern: `readTenantContext` (demo synthetic subject, or verified
 * JWT `sub` + organization) — every handler scopes by that subject, and
 * cross-subject resources surface as typed `not_found` (never leaked).
 * NOTE: P0 subject binding (sancho-public, later) is NOT backported here;
 * PR-3 must align `FamilyScope` derivation with P0's session subject.
 */

const CONTRIBUTIVE_TIERS: readonly ContributeTier[] = [
  "careResearch",
  "screeningTest",
  "familyCascadeInvite",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function registerFamilyRoutes(
  app: Hono,
  store: FamilyStore,
  demoMode: boolean,
  auth: TenantAuthOptions,
  deps: FamilyRouteDeps = {},
): void {
  const emit = deps.auditEmit ?? noopFamilyAuditEmit;
  const signing = deps.optInSigning;

  async function scopeFor(
    c: Context,
    action: TenantAction = "case_read",
  ): Promise<FamilyScope & { readonly context: TenantContext }> {
    const context = await readTenantContext(c, demoMode, auth);
    requireTenantAction(context, action, context.organizationId);
    return { organizationId: context.organizationId, subjectId: context.subjectId, context };
  }

  function nowISO(): string {
    return new Date(auth.now?.() ?? Date.now()).toISOString();
  }

  /** Mutation audit (PR-5): emit failure surfaces as generic 500 (fail-closed reporting). */
  async function emitOr500(event: FamilyAuditEvent): Promise<void> {
    try {
      await emit(event);
    } catch {
      throw new ApiError("internal_error");
    }
  }

  function auditFor(scope: FamilyScope, action: string, extra: { scope?: string; toggle?: string; outcome?: boolean } = {}): FamilyAuditEvent {
    const hash = subjectRefHash(scope.organizationId, scope.subjectId);
    return buildFamilyAuditEvent({
      action,
      actorRefHash: hash,
      subjectRefHash: hash,
      organizationId: scope.organizationId,
      outcome: extra.outcome ?? true,
      ...(extra.scope !== undefined ? { scope: extra.scope } : {}),
      ...(extra.toggle !== undefined ? { toggle: extra.toggle } : {}),
      atISO: nowISO(),
    });
  }

  app.post("/v1/family/members", async (c) => {
    const scope = await scopeFor(c, "case_write");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    if (!isRecord(body)) throw new ApiError("invalid_request", ["body"]);
    // The server owns the id and the subject binding: members are added as
    // separate subject references, never merged into the caller's record.
    const candidate = {
      id: createUuidV4(),
      subjectId: body["subjectId"],
      relation: body["relation"],
      displayName: body["displayName"],
      ...(body["dateOfBirth"] !== undefined ? { dateOfBirth: body["dateOfBirth"] } : {}),
    };
    const parsed = FamilyMember.safeParse(candidate);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    let vault;
    try {
      vault = await store.addMember(scope, parsed.data);
      parseFamilyVault(vault); // duplicate subject/id or owner-as-member refuses here
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("invalid_request", ["subjectId"]);
    }
    await emitOr500(auditFor(scope, "member_added"));
    return c.json({ member: parsed.data, vault }, 201);
  });

  app.get("/v1/family", async (c) => {
    const scope = await scopeFor(c);
    const vault = await store.getVault(scope);
    // No vault yet is the normal first-visit state for the caller's OWN
    // scope (like getOptIns/listGrants returning empty defaults), so it is
    // a 200 null, not a 404: a 404 puts a "Failed to load resource" error
    // in the browser console even though the UI treats it as empty.
    // Isolation is unchanged — the scope is the caller's verified subject,
    // so another subject's vault is never returned or revealed either way.
    if (vault === undefined) return c.json(null);
    return c.json(vault);
  });

  app.get("/v1/family/grants", async (c) => {
    const scope = await scopeFor(c);
    return c.json({ grants: await store.listGrants(scope) });
  });

  app.post("/v1/family/grants", async (c) => {
    const scope = await scopeFor(c, "case_write");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    if (!isRecord(body)) throw new ApiError("invalid_request", ["body"]);
    const createdAtISO = nowISO();
    const scopeValue = body["scope"];
    let expiresAtISO: string | undefined =
      typeof body["expiresAtISO"] === "string" ? body["expiresAtISO"] : undefined;
    if (scopeValue === "consultant") {
      // Server-side clamp-by-refusal: consultant grants expire within 7 days.
      if (expiresAtISO === undefined) {
        expiresAtISO = consultantExpiresAtISO(createdAtISO);
      } else if (Date.parse(expiresAtISO) > Date.parse(createdAtISO) + CONSULTANT_GRANT_TTL_MS) {
        throw new ApiError("invalid_request", ["expiresAtISO"]);
      }
    }
    const candidate = {
      id: createUuidV4(),
      subjectId: scope.subjectId,
      granteeId: body["granteeId"],
      scope: scopeValue,
      createdAtISO,
      ...(expiresAtISO !== undefined ? { expiresAtISO } : {}),
    };
    const parsed = ShareGrant.safeParse(candidate);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    await store.putGrant(scope, parsed.data);
    await emitOr500(auditFor(scope, "grant_created", { scope: parsed.data.scope }));
    return c.json({ grant: parsed.data }, 201);
  });

  app.post("/v1/family/grants/revoke-all", async (c) => {
    const scope = await scopeFor(c, "case_write");
    const atISO = nowISO();
    const { revokedIds, failedIds } = await store.revokeAllGrants(scope, atISO);
    await emitOr500(auditFor(scope, "grant_revoke_all", { outcome: failedIds.length === 0 }));
    return c.json({ revokedCount: revokedIds.length, revokedIds, failedIds });
  });

  app.post("/v1/family/grants/:id/revoke", async (c) => {
    const scope = await scopeFor(c, "case_write");
    const grant = await store.revokeGrant(scope, c.req.param("id"), nowISO());
    if (grant === undefined) throw new ApiError("not_found"); // includes other subjects' grants
    await emitOr500(auditFor(scope, "grant_revoked", { scope: grant.scope }));
    return c.json({ grant });
  });

  app.get("/v1/family/who-viewed", async (c) => {
    const scope = await scopeFor(c);
    return c.json({ entries: await store.listWhoViewed(scope) });
  });

  app.get("/v1/me/contribute-optins", async (c) => {
    const scope = await scopeFor(c);
    return c.json({ optIns: await store.getOptIns(scope) });
  });

  app.put("/v1/me/contribute-optins", async (c) => {
    const scope = await scopeFor(c, "case_write");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    if (!isRecord(body)) throw new ApiError("invalid_request", ["body"]);
    const toggle = body["toggle"];
    const value = body["value"];
    if (typeof toggle !== "string" || !(CONTRIBUTIVE_TIERS as readonly string[]).includes(toggle) || typeof value !== "boolean") {
      throw new ApiError("invalid_request", ["toggle", "value"]);
    }
    const tier = toggle as ContributeTier;
    const prevValue = (await store.getOptIns(scope))[tier];
    const atISO = nowISO();
    const receipt = await store.setOptIn(scope, tier, value, atISO);
    await emitOr500(auditFor(scope, "optin_changed", { toggle: tier }));
    const signed = signing
      ? signOptInReceipt(
          { subjectRefHash: subjectRefHash(scope.organizationId, scope.subjectId), toggle: tier, value, atISO, prevValue },
          signing)
      : null;
    return c.json(signed ? { ...receipt, signedReceipt: signed } : receipt);
  });
}
