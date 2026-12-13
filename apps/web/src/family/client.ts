import {
  parseContributeOptIns,
  parseFamilyVault,
  parseShareGrant,
  parseWhoViewedEntry,
  type ContributeOptIns,
  type ContributeTier,
  type FamilyMember,
  type FamilyRelation,
  type FamilyVault,
  type ShareGrant,
  type ShareScope,
  type WhoViewedEntry,
} from "@sancho/core";

/**
 * Family/Share client seam (PR-3). Screens consume PR-2 API shapes through
 * this interface only; tests inject fixture clients, production uses the
 * thin fetch wrapper below.
 *
 * NOTE: `listGrants`/`getOptIns` read endpoints were added with PR-3
 * (PR-2 shipped create/revoke/PUT only).
 */
/** PR-4 scoped projections (discriminated by `kind`, mirroring the API shapes). */
export interface SharedSummaryProjection {
  readonly kind: "summary";
  readonly scope: string;
  readonly patientWordsSummary: string;
  readonly timelineLabels: readonly string[];
  readonly watchFors: readonly string[];
  readonly doctorQuestions: readonly string[];
}

export interface ConsultantEvidenceProjection {
  readonly kind: "evidence";
  readonly scope: string;
  readonly expiresAtISO?: string;
  readonly claims: readonly { readonly text: string; readonly spanDigest: string; readonly grade: string }[];
}

export type SharedProjection = SharedSummaryProjection | ConsultantEvidenceProjection;

export interface FamilyClient {
  getVault(): Promise<FamilyVault | null>;
  addMember(input: {
    readonly subjectId: string;
    readonly relation: FamilyRelation;
    readonly displayName: string;
    readonly dateOfBirth?: string;
  }): Promise<{ readonly member: FamilyMember; readonly vault: FamilyVault }>;
  listGrants(): Promise<readonly ShareGrant[]>;
  createGrant(input: {
    readonly granteeId: string;
    readonly scope: ShareScope;
    readonly expiresAtISO?: string;
  }): Promise<ShareGrant>;
  revokeGrant(grantId: string): Promise<ShareGrant>;
  /** PR-5 emergency revoke-all (own subject only, server-side). */
  revokeAllGrants(): Promise<{ readonly revokedCount: number; readonly revokedIds: readonly string[]; readonly failedIds: readonly string[] }>;
  listWhoViewed(): Promise<readonly WhoViewedEntry[]>;
  getOptIns(): Promise<ContributeOptIns>;
  setOptIn(
    toggle: ContributeTier,
    value: boolean,
  ): Promise<{ readonly toggle: ContributeTier; readonly value: boolean; readonly atISO: string; readonly optIns: ContributeOptIns }>;
  /** PR-4: scoped projection for a grant; null ⇒ ended/inaccessible (generic 404 upstream). */
  getProjection(granteeId: string, grantId: string): Promise<SharedProjection | null>;
}

/** Thin fetch wrapper over the PR-2 endpoints. Throws on non-2xx (screens surface a plain error line). */
export function createFetchFamilyClient(fetchImpl: typeof fetch = fetch): FamilyClient {
  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetchImpl(path, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    if (!response.ok) throw new Error(`family client: ${init?.method ?? "GET"} ${path} -> ${response.status}`);
    return (await response.json()) as T;
  }

  return {
    async getVault() {
      const response = await fetchImpl("/v1/family");
      // "No vault yet" is an empty state, not an error: the current API
      // answers it with 200 null (so browsers log no failed request), and
      // a legacy 404 is still treated the same way here. Screens map null
      // to the empty roster; only other statuses surface as errors.
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`family client: GET /v1/family -> ${response.status}`);
      const body: unknown = await response.json();
      return body === null ? null : parseFamilyVault(body);
    },
    async addMember(input) {
      const body = await json<{ member: FamilyMember; vault: FamilyVault }>("/v1/family/members", {
        method: "POST",
        body: JSON.stringify(input),
      });
      return { member: body.member, vault: parseFamilyVault(body.vault) };
    },
    async listGrants() {
      const body = await json<{ grants: unknown[] }>("/v1/family/grants");
      return body.grants.map((grant) => parseShareGrant(grant));
    },
    async createGrant(input) {
      const body = await json<{ grant: unknown }>("/v1/family/grants", {
        method: "POST",
        body: JSON.stringify(input),
      });
      return parseShareGrant(body.grant);
    },
    async revokeGrant(grantId) {
      const body = await json<{ grant: unknown }>(`/v1/family/grants/${encodeURIComponent(grantId)}/revoke`, {
        method: "POST",
      });
      return parseShareGrant(body.grant);
    },
    async revokeAllGrants() {
      return json("/v1/family/grants/revoke-all", { method: "POST" });
    },
    async listWhoViewed() {
      const body = await json<{ entries: unknown[] }>("/v1/family/who-viewed");
      return body.entries.map((entry) => parseWhoViewedEntry(entry));
    },
    async getOptIns() {
      const body = await json<{ optIns: unknown }>("/v1/me/contribute-optins");
      return parseContributeOptIns(body.optIns);
    },
    async setOptIn(toggle, value) {
      return json("/v1/me/contribute-optins", {
        method: "PUT",
        body: JSON.stringify({ toggle, value }),
      });
    },
    async getProjection(granteeId, grantId) {
      const path = `/v1/shared/summary-for/${encodeURIComponent(granteeId)}?grantId=${encodeURIComponent(grantId)}`;
      const response = await fetchImpl(path, { headers: { "content-type": "application/json" } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`family client: GET ${path} -> ${response.status}`);
      const body = (await response.json()) as SharedProjection;
      if (body.kind !== "summary" && body.kind !== "evidence") throw new Error("family client: unexpected projection kind");
      return body;
    },
  };
}
