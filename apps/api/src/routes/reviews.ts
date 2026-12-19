import type { Context, Hono } from "hono";
import {
  BUNDLED_RED_FLAG_PACK_ID,
  ContentPackKind,
  bundledRedFlagPack,
  redFlagPackDigest,
} from "@sancho/core";
import { verifyClinicianReviewSignature } from "@sancho/governance";
import { ApiError } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import { parseReviewRecord, type ReviewStore } from "../review/review-store.js";

export interface ReviewRouteDeps {
  readonly store: ReviewStore;
  readonly demoMode: boolean;
  readonly auth: TenantAuthOptions;
  /**
   * Ed25519 public keys trusted to sign pack-review records. Live mode fails closed
   * without a trusted key; demo mode accepts a self-consistent embedded key so the
   * synthetic harness stays runnable.
   */
  readonly trustedReviewerKeys?: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Clinician pack sign-off workflow routes.
 *
 * - `POST /v1/reviews` accepts a signed review record from a verified clinician,
 *   verifies the Ed25519 signature over the exact record fields, binds the reviewer
 *   id to the caller in live mode, checks the bundled red-flag pack hash when the
 *   record targets it, and appends it to the persisted review-state store.
 * - `GET /v1/reviews` lists records, optionally filtered by pack kind/id/locale.
 *
 * Approval enables a pack only when a stored record matches the exact content hash;
 * rejected/changes_requested records are stored for audit but never enable matching.
 */
export function registerReviewRoutes(app: Hono, deps: ReviewRouteDeps): void {
  const trusted = (deps.trustedReviewerKeys ?? []).map((key) => key.trim()).filter((key) => key.length > 0);

  function signatureValid(record: unknown): boolean {
    if (trusted.length > 0) {
      return verifyClinicianReviewSignature(record, { trustedPublicKeys: trusted });
    }
    if (!deps.demoMode) {
      return verifyClinicianReviewSignature(record, { requirePinnedKey: true });
    }
    return verifyClinicianReviewSignature(record);
  }

  app.post("/v1/reviews", async (c: Context) => {
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    requireTenantAction(context, "clinician_approval", context.organizationId);
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    if (!isRecord(body)) throw new ApiError("invalid_request", ["review"]);
    const record = parseReviewRecord(body);
    if (!deps.demoMode && record.reviewer.id !== context.subjectId) {
      throw new ApiError("tenant_access_denied", ["reviewer"]);
    }
    if (!signatureValid(record)) {
      throw new ApiError("invalid_request", ["signature"]);
    }
    if (
      record.packKind === "red_flags" &&
      record.packId === BUNDLED_RED_FLAG_PACK_ID &&
      record.packHash !== redFlagPackDigest(bundledRedFlagPack)
    ) {
      throw new ApiError("invalid_request", ["packHash"]);
    }
    const result = await deps.store.append(record);
    return c.json({ record, created: result.created }, result.created ? 201 : 200);
  });

  app.get("/v1/reviews", async (c: Context) => {
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    requireTenantAction(context, "clinician_approval", context.organizationId);
    const packKindRaw = c.req.query("packKind");
    const packKind = packKindRaw === undefined ? undefined : ContentPackKind.safeParse(packKindRaw);
    if (packKind !== undefined && !packKind.success) {
      throw new ApiError("invalid_request", ["packKind"]);
    }
    const records = await deps.store.list({
      ...(packKind === undefined ? {} : { packKind: packKind.data }),
      ...(c.req.query("packId") === undefined ? {} : { packId: c.req.query("packId") }),
      ...(c.req.query("locale") === undefined ? {} : { locale: c.req.query("locale") }),
    });
    return c.json({ records });
  });
}
