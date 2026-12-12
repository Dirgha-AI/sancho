import { createHash } from "node:crypto";
import type { ContributeTier, ShareScope } from "@sancho/core";

/**
 * Family/Share audit seam (PR-5).
 *
 * Events are catalogue-typed: `FAMILY_AUDIT_ACTIONS` is the allowlist and
 * the builder refuses unknown internal types. Payloads are PHI-free by
 * construction — opaque sha256 refs (never names, subjects, or content),
 * an enum scope/toggle, and an outcome boolean. This mirrors the E5
 * catalogue naming/posture (fail-closed disclosures, fail-open own-list
 * reads) without backporting the E5 platform sink into this scratch;
 * production wiring injects the real ledger emitter via AppDeps.
 */

export const FAMILY_AUDIT_ACTIONS = [
  "member_added",
  "grant_created",
  "grant_revoked",
  "grant_revoke_all",
  "optin_changed",
  "projection_shown",
] as const;

export type FamilyAuditAction = (typeof FAMILY_AUDIT_ACTIONS)[number];

export interface FamilyAuditEvent {
  readonly action: FamilyAuditAction;
  /** Hash of the acting subject ref (org:subject) — never the raw id. */
  readonly actorRefHash: string;
  /** Hash of the data subject ref — never the raw id. */
  readonly subjectRefHash: string;
  /** Verified tenant when the emit site knows it (ledger partition key). */
  readonly organizationId?: string;
  readonly outcome: boolean;
  readonly scope?: ShareScope;
  readonly toggle?: ContributeTier;
  readonly atISO: string;
}

export type FamilyAuditEmit = (event: FamilyAuditEvent) => void | Promise<void>;

export const noopFamilyAuditEmit: FamilyAuditEmit = () => undefined;

/** Opaque subject reference for audit/receipts: sha256("org:subject") hex. */
export function subjectRefHash(organizationId: string, subjectId: string): string {
  return createHash("sha256").update(`${organizationId}:${subjectId}`).digest("hex");
}

const SCOPES: readonly ShareScope[] = ["caregiver", "friend", "consultant"];
const TOGGLES: readonly ContributeTier[] = ["careResearch", "screeningTest", "familyCascadeInvite"];

export function buildFamilyAuditEvent(input: {
  readonly action: string;
  readonly actorRefHash: string;
  readonly subjectRefHash: string;
  readonly organizationId?: string;
  readonly outcome: boolean;
  readonly scope?: string;
  readonly toggle?: string;
  readonly atISO: string;
}): FamilyAuditEvent {
  if (!(FAMILY_AUDIT_ACTIONS as readonly string[]).includes(input.action)) {
    throw new TypeError(`unknown family audit action: ${input.action}`);
  }
  if (input.scope !== undefined && !SCOPES.includes(input.scope as ShareScope)) {
    throw new TypeError(`unknown family audit scope: ${input.scope}`);
  }
  if (input.toggle !== undefined && !TOGGLES.includes(input.toggle as ContributeTier)) {
    throw new TypeError(`unknown family audit toggle: ${input.toggle}`);
  }
  return {
    action: input.action as FamilyAuditAction,
    actorRefHash: input.actorRefHash,
    subjectRefHash: input.subjectRefHash,
    ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
    outcome: input.outcome,
    ...(input.scope !== undefined ? { scope: input.scope as ShareScope } : {}),
    ...(input.toggle !== undefined ? { toggle: input.toggle as ContributeTier } : {}),
    atISO: input.atISO,
  };
}
