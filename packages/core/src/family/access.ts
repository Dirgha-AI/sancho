import {
  ContributeOptIns,
  DateOnly,
  FamilyVault,
  ShareGrant,
  WhoViewedEntry,
  type ContributeOptIns as ContributeOptInsValue,
  type ContributeTier,
  type ShareGrant as ShareGrantValue,
  type ShareScope,
  type WhoViewedEntry as WhoViewedEntryValue,
} from "./schemas.js";

/**
 * Pure access logic for Family/Share PR-1: derived grant status, the
 * permission matrix as code, minor→adult transition derivation, contribute
 * opt-in toggling, and the who-viewed log builder. No I/O, no clock reads —
 * `nowISO` is always injected. Persistence/server enforcement is PR-2+.
 *
 * Boundary rules (tested at 1-second resolution):
 * - A grant is `expired` when `now >= expiresAtISO` (the expiry instant
 *   itself is already expired: a consultant grant dies *at* T+7d).
 * - A grant is `revoked` when `now >= revokedAtISO`; revocation outranks
 *   expiry when both apply. Server writes `revokedAtISO` at confirm time,
 *   so the very next call is refused (revoke immediacy).
 * - A minor's parental authority ends at 00:00:00 UTC on the 18th birthday
 *   date (inclusive boundary): at exactly that instant the derived state
 *   is already "adult". Feb-29 birthdays land on Mar-1 in non-leap years
 *   (Date.UTC rollover) — documented, tested.
 */

// ---------------------------------------------------------------------------
// Derived grant status
// ---------------------------------------------------------------------------

export type GrantStatus = "active" | "revoked" | "expired";

function parseNow(nowISO: string): number {
  const ms = Date.parse(nowISO);
  if (Number.isNaN(ms)) throw new Error(`family/share: invalid now instant: ${nowISO}`);
  return ms;
}

/** Derived status at `nowISO`. Expired-but-unrevoked grants are inactive, never "active". */
export function grantStatus(
  grant: Pick<ShareGrantValue, "expiresAtISO" | "revokedAtISO">,
  nowISO: string,
): GrantStatus {
  const now = parseNow(nowISO);
  if (grant.revokedAtISO !== undefined && now >= Date.parse(grant.revokedAtISO)) return "revoked";
  if (grant.expiresAtISO !== undefined && now >= Date.parse(grant.expiresAtISO)) return "expired";
  return "active";
}

/** Consultant grants hard-expire 7 days after creation (design §3), regardless of first-open. */
export const CONSULTANT_GRANT_TTL_MS = 7 * 24 * 60 * 60_000;

export function consultantExpiresAtISO(createdAtISO: string): string {
  return new Date(parseNow(createdAtISO) + CONSULTANT_GRANT_TTL_MS).toISOString();
}

// ---------------------------------------------------------------------------
// Permission matrix (the ONLY place scope×status×action is decided)
// ---------------------------------------------------------------------------

export type ShareAction = "viewSummary" | "viewEvidence" | "export" | "approve";

const PERMISSION_MATRIX: Readonly<
  Record<ShareScope, Readonly<Record<GrantStatus, Readonly<Record<ShareAction, boolean>>>>>
> = {
  // Summaries + reminders view. Never approve/edit/export (design §3).
  caregiver: {
    active: { viewSummary: true, viewEvidence: false, export: false, approve: false },
    revoked: { viewSummary: false, viewEvidence: false, export: false, approve: false },
    expired: { viewSummary: false, viewEvidence: false, export: false, approve: false },
  },
  // Released explainer/timeline only — counted as the summary view. No evidence/export.
  friend: {
    active: { viewSummary: true, viewEvidence: false, export: false, approve: false },
    revoked: { viewSummary: false, viewEvidence: false, export: false, approve: false },
    expired: { viewSummary: false, viewEvidence: false, export: false, approve: false },
  },
  // Evidence-board view only. No summary, and export has no route at all.
  consultant: {
    active: { viewSummary: false, viewEvidence: true, export: false, approve: false },
    revoked: { viewSummary: false, viewEvidence: false, export: false, approve: false },
    expired: { viewSummary: false, viewEvidence: false, export: false, approve: false },
  },
};

/** Generic matrix lookup. Unknown scope/status/action at runtime ⇒ false (fail closed). */
export function canPerform(scope: ShareScope, status: GrantStatus, action: ShareAction): boolean {
  return PERMISSION_MATRIX[scope]?.[status]?.[action] ?? false;
}

export function canViewSummary(scope: ShareScope, status: GrantStatus): boolean {
  return canPerform(scope, status, "viewSummary");
}

export function canSeeEvidence(scope: ShareScope, status: GrantStatus): boolean {
  return canPerform(scope, status, "viewEvidence");
}

/** Export is refused for every share scope at every status (route absent server-side, PR-2). */
export function canExport(scope: ShareScope, status: GrantStatus): boolean {
  return canPerform(scope, status, "export");
}

/** Shares never approve — always false, for every scope and status. */
export function canApprove(scope: ShareScope, status: GrantStatus): boolean {
  return canPerform(scope, status, "approve");
}

/** Convenience: derive status at `nowISO`, then apply the matrix. */
export function canGrantAct(
  grant: Pick<ShareGrantValue, "scope" | "expiresAtISO" | "revokedAtISO">,
  action: ShareAction,
  nowISO: string,
): boolean {
  return canPerform(grant.scope, grantStatus(grant, nowISO), action);
}

// ---------------------------------------------------------------------------
// Validators (schema parse; throw ZodError on refusal)
// ---------------------------------------------------------------------------

export function parseFamilyVault(value: unknown): import("./schemas.js").FamilyVault {
  return FamilyVault.parse(value);
}

export function parseShareGrant(value: unknown): ShareGrantValue {
  return ShareGrant.parse(value);
}

export function parseContributeOptIns(value: unknown): ContributeOptInsValue {
  return ContributeOptIns.parse(value);
}

export function parseWhoViewedEntry(value: unknown): WhoViewedEntryValue {
  return WhoViewedEntry.parse(value);
}

// ---------------------------------------------------------------------------
// Contribute opt-ins: separate toggles, default OFF, structurally independent
// ---------------------------------------------------------------------------

export const CONTRIBUTE_TIERS: readonly ContributeTier[] = [
  "careResearch",
  "screeningTest",
  "familyCascadeInvite",
];

/** Every tier OFF — the only honest starting point (design §1). */
export function defaultContributeOptIns(): ContributeOptInsValue {
  return { careResearch: false, screeningTest: false, familyCascadeInvite: false };
}

/**
 * Returns a NEW opt-ins object with exactly one tier changed. The other two
 * tiers are copied verbatim — toggling one tier can never affect another
 * (asserted structurally over all 8 combinations in tests).
 */
export function withContributeOptIn(
  optIns: ContributeOptInsValue,
  tier: ContributeTier,
  enabled: boolean,
): ContributeOptInsValue {
  return { ...optIns, [tier]: enabled };
}

// ---------------------------------------------------------------------------
// Minor → adult transition derivation (design §2, hard transition)
// ---------------------------------------------------------------------------

export type MinorTransitionStatus = "minor" | "notice_window" | "adult";

export interface MinorTransition {
  readonly status: MinorTransitionStatus;
  /** 00:00:00 UTC on the 18th-birthday date (inclusive boundary). */
  readonly eighteenthBirthdayISO: string;
  /** True once `nowISO >= eighteenthBirthdayISO`: parental authority has ended. */
  readonly parentAccessEnded: boolean;
}

function parseDateOnly(dateOfBirth: string): { readonly year: number; readonly month: number; readonly day: number } {
  const parsed = DateOnly.parse(dateOfBirth);
  const [year = 0, month = 0, day = 0] = parsed.split("-").map(Number);
  return { year, month, day };
}

/** Instant parental authority ends: 00:00:00 UTC on the 18th birthday (Feb-29 → Mar-1 off-leap). */
export function eighteenthBirthdayISO(dateOfBirth: string): string {
  const { year, month, day } = parseDateOnly(dateOfBirth);
  return new Date(Date.UTC(year + 18, month - 1, day)).toISOString();
}

/**
 * Derived transition state at `nowISO`. `notice_window` begins 6 months
 * before the 18th birthday (design §2: notice at 17y6m). This is a pure
 * derivation — PR-2's job is the notice + the access flip + audit row.
 */
export function minorTransitionAt(dateOfBirth: string, nowISO: string): MinorTransition {
  const now = parseNow(nowISO);
  const { year, month, day } = parseDateOnly(dateOfBirth);
  const eighteenthMs = Date.UTC(year + 18, month - 1, day);
  const noticeMs = Date.UTC(year + 17, month - 1 + 6, day);
  const status: MinorTransitionStatus =
    now >= eighteenthMs ? "adult" : now >= noticeMs ? "notice_window" : "minor";
  return {
    status,
    eighteenthBirthdayISO: new Date(eighteenthMs).toISOString(),
    parentAccessEnded: now >= eighteenthMs,
  };
}

/** True while parental authority over this subject is live at `nowISO`. */
export function parentalAuthorityLive(dateOfBirth: string, nowISO: string): boolean {
  return !minorTransitionAt(dateOfBirth, nowISO).parentAccessEnded;
}

// ---------------------------------------------------------------------------
// Who-viewed log builder (append-only; exact-duplicate retries dedupe)
// ---------------------------------------------------------------------------

/**
 * Appends one entry, returning a NEW array (input never mutated).
 * Dedupe rule: an entry identical in (viewerId, scope, atISO) to an existing
 * row is a retry of the same view — the log is returned unchanged (same
 * reference). Same viewer/scope at a different instant is a new view.
 */
export function appendWhoViewedEntry(
  log: readonly WhoViewedEntryValue[],
  entry: WhoViewedEntryValue,
): readonly WhoViewedEntryValue[] {
  if (log.some((row) => row.viewerId === entry.viewerId && row.scope === entry.scope && row.atISO === entry.atISO)) {
    return log;
  }
  return [...log, entry];
}
