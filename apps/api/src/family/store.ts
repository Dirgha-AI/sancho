import {
  appendWhoViewedEntry,
  canPerform,
  createUuidV4,
  defaultContributeOptIns,
  grantStatus,
  parseContributeOptIns,
  parseFamilyVault,
  parseShareGrant,
  parseWhoViewedEntry,
  withContributeOptIn,
  type ContributeOptIns,
  type ContributeTier,
  type FamilyMember,
  type FamilyVault,
  type GrantStatus,
  type ShareAction,
  type ShareGrant,
  type WhoViewedEntry,
} from "@sancho/core";
import { ApiError } from "../errors.js";

/**
 * Family/Share store (PR-2): vaults, share grants, contribute opt-ins, and
 * the who-viewed log, in-memory with a JSON-ready interface (all values are
 * plain core records; swapping in a DB impl later needs no route changes).
 *
 * Every method is scoped by `{organizationId, subjectId}` — the caller's
 * tenant + subject from the verified tenant context (scratch pattern;
 * P0 subject binding is NOT backported here, see PR-2 report). Cross-scope
 * reads return `undefined`/empty and routes surface typed `not_found`:
 * existence of another subject's data is never leaked.
 */

export interface FamilyScope {
  readonly organizationId: string;
  readonly subjectId: string;
}

export interface ContributeReceipt {
  readonly toggle: ContributeTier;
  readonly value: boolean;
  readonly atISO: string;
  /** Full opt-in state after this change (proves the other toggles are untouched). */
  readonly optIns: ContributeOptIns;
}

export interface ShareAccessDecision {
  readonly allowed: boolean;
  readonly status: GrantStatus | "no_grant";
  readonly grant?: ShareGrant;
}

export interface FamilyStore {
  getVault(scope: FamilyScope): Promise<FamilyVault | undefined>;
  /** Adds (or creates) the caller's vault with one new member. Duplicate member id/subject ⇒ conflict. */
  addMember(scope: FamilyScope, member: FamilyMember): Promise<FamilyVault>;
  putGrant(scope: FamilyScope, grant: ShareGrant): Promise<void>;
  getGrant(scope: FamilyScope, grantId: string): Promise<ShareGrant | undefined>;
  /**
   * Locate a grant by id within one organization (PR-4): the subject is
   * derived from the grant itself, never from caller-supplied input.
   * Returns the owning scope alongside the grant; unknown id ⇒ undefined.
   */
  findGrantById(organizationId: string, grantId: string): Promise<{ readonly scope: FamilyScope; readonly grant: ShareGrant } | undefined>;
  listGrants(scope: FamilyScope): Promise<readonly ShareGrant[]>;
  /** Idempotent: an already-revoked grant is returned unchanged. Other subjects' grants are invisible. */
  revokeGrant(scope: FamilyScope, grantId: string, revokedAtISO: string): Promise<ShareGrant | undefined>;
  /**
   * Emergency revoke-all (PR-5): revokes every currently-active grant of the
   * caller's own subject, sequentially. Partial failures are reported
   * per-grant (ids only), never silent. Other subjects are untouched.
   */
  revokeAllGrants(scope: FamilyScope, revokedAtISO: string): Promise<{ readonly revokedIds: readonly string[]; readonly failedIds: readonly string[] }>;
  getOptIns(scope: FamilyScope): Promise<ContributeOptIns>;
  setOptIn(scope: FamilyScope, tier: ContributeTier, value: boolean, atISO: string): Promise<ContributeReceipt>;
  appendWhoViewed(scope: FamilyScope, entry: WhoViewedEntry): Promise<readonly WhoViewedEntry[]>;
  listWhoViewed(scope: FamilyScope): Promise<readonly WhoViewedEntry[]>;
}

function scopeKey(scope: FamilyScope): string {
  return `${scope.organizationId}:${scope.subjectId}`;
}

function invalid(fields: readonly string[]): ApiError {
  return new ApiError("invalid_request", [...fields]);
}

export class MemoryFamilyStore implements FamilyStore {
  readonly #vaults = new Map<string, FamilyVault>();
  readonly #grants = new Map<string, Map<string, ShareGrant>>();
  readonly #optIns = new Map<string, ContributeOptIns>();
  readonly #whoViewed = new Map<string, readonly WhoViewedEntry[]>();

  async getVault(scope: FamilyScope): Promise<FamilyVault | undefined> {
    return this.#vaults.get(scopeKey(scope));
  }

  async addMember(scope: FamilyScope, member: FamilyMember): Promise<FamilyVault> {
    const key = scopeKey(scope);
    const existing = this.#vaults.get(key);
    const vault: FamilyVault = parseFamilyVault({
      id: existing?.id ?? createUuidV4(),
      ownerSubjectId: scope.subjectId,
      members: [...(existing?.members ?? []), member],
    });
    this.#vaults.set(key, vault);
    return vault;
  }

  async putGrant(scope: FamilyScope, grant: ShareGrant): Promise<void> {
    const key = scopeKey(scope);
    if (grant.subjectId !== scope.subjectId) throw invalid(["subjectId"]);
    const parsed = parseShareGrant(grant);
    const grants = this.#grants.get(key) ?? new Map<string, ShareGrant>();
    if (grants.has(parsed.id)) throw new ApiError("conflict", ["id"]);
    grants.set(parsed.id, parsed);
    this.#grants.set(key, grants);
  }

  async getGrant(scope: FamilyScope, grantId: string): Promise<ShareGrant | undefined> {
    return this.#grants.get(scopeKey(scope))?.get(grantId);
  }

  async findGrantById(
    organizationId: string,
    grantId: string,
  ): Promise<{ readonly scope: FamilyScope; readonly grant: ShareGrant } | undefined> {
    const prefix = `${organizationId}:`;
    for (const [key, grants] of this.#grants) {
      if (!key.startsWith(prefix)) continue;
      const grant = grants.get(grantId);
      if (grant !== undefined) {
        return { scope: { organizationId, subjectId: key.slice(prefix.length) }, grant };
      }
    }
    return undefined;
  }

  async listGrants(scope: FamilyScope): Promise<readonly ShareGrant[]> {
    return [...(this.#grants.get(scopeKey(scope))?.values() ?? [])];
  }

  async revokeGrant(scope: FamilyScope, grantId: string, revokedAtISO: string): Promise<ShareGrant | undefined> {
    const grants = this.#grants.get(scopeKey(scope));
    const existing = grants?.get(grantId);
    if (existing === undefined || grants === undefined) return undefined;
    if (existing.revokedAtISO !== undefined) return existing; // idempotent
    const revoked = parseShareGrant({ ...existing, revokedAtISO });
    grants.set(grantId, revoked);
    return revoked;
  }

  async revokeAllGrants(
    scope: FamilyScope,
    revokedAtISO: string,
  ): Promise<{ readonly revokedIds: readonly string[]; readonly failedIds: readonly string[] }> {
    const grants = this.#grants.get(scopeKey(scope));
    const revokedIds: string[] = [];
    const failedIds: string[] = [];
    if (grants === undefined) return { revokedIds, failedIds };
    for (const grant of Array.from(grants.values())) {
      if (grantStatus(grant, revokedAtISO) !== "active") continue;
      try {
        const revoked = parseShareGrant({ ...grant, revokedAtISO });
        grants.set(grant.id, revoked);
        revokedIds.push(grant.id);
      } catch {
        failedIds.push(grant.id);
      }
    }
    return { revokedIds, failedIds };
  }

  async getOptIns(scope: FamilyScope): Promise<ContributeOptIns> {
    return this.#optIns.get(scopeKey(scope)) ?? defaultContributeOptIns();
  }

  async setOptIn(scope: FamilyScope, tier: ContributeTier, value: boolean, atISO: string): Promise<ContributeReceipt> {
    const current = await this.getOptIns(scope);
    const next = parseContributeOptIns(withContributeOptIn(current, tier, value));
    this.#optIns.set(scopeKey(scope), next);
    return { toggle: tier, value, atISO, optIns: next };
  }

  async appendWhoViewed(scope: FamilyScope, entry: WhoViewedEntry): Promise<readonly WhoViewedEntry[]> {
    const parsed = parseWhoViewedEntry(entry);
    const key = scopeKey(scope);
    const next = appendWhoViewedEntry(this.#whoViewed.get(key) ?? [], parsed);
    this.#whoViewed.set(key, next);
    return next;
  }

  async listWhoViewed(scope: FamilyScope): Promise<readonly WhoViewedEntry[]> {
    return [...(this.#whoViewed.get(scopeKey(scope)) ?? [])];
  }
}

/**
 * Access check for future summary/evidence routes (PR-2 deliverable 3):
 * true only when an *active* grant from `scope` (the data subject) to
 * `granteeId` permits `action` under the PR-1 matrix at `nowISO`.
 * `export` and `approve` are always false for shares. Cross-subject and
 * cross-tenant probes decide `no_grant`, never leaking existence.
 */
export async function assertShareAccess(
  store: FamilyStore,
  scope: FamilyScope,
  granteeId: string,
  action: ShareAction,
  nowISO: string,
): Promise<ShareAccessDecision> {
  let sawGrant = false;
  let lastStatus: GrantStatus = "expired";
  for (const grant of await store.listGrants(scope)) {
    if (grant.granteeId !== granteeId) continue;
    sawGrant = true;
    const status = grantStatus(grant, nowISO);
    lastStatus = status;
    if (canPerform(grant.scope, status, action)) {
      return { allowed: true, status, grant };
    }
  }
  return sawGrant ? { allowed: false, status: lastStatus } : { allowed: false, status: "no_grant" };
}
