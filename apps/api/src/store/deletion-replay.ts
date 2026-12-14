import type { CaseRecord } from "@sancho/core";
import type { CaseStore } from "./case-store.js";
import {
  verifyDeletionCertificate,
  type SignedDeletionCertificate,
} from "./deletion-certificate.js";
import { deletionCaseIdDigest } from "./deletion-store.js";

/**
 * Tombstone replay on restore (E5-T4 PR3, design §3.4.4). A backup taken before
 * a purge resurrects the case if it is simply put back; the register travels
 * separately (design §3.4.3), so restore is: open the snapshot store, load the
 * newest certificates, run this replay, only then serve reads. `applyTombstonesOnRestore`
 * is called at that store open/restore helper level by the embedder/operator —
 * store constructors stay synchronous and never replay implicitly.
 *
 * Scope is the built-in case stores (the `tombstoneCase` capability: memory/JSON/SQLite/
 * Postgres): a store without it reports every certificate `unsupported_store` and nothing is
 * deleted silently. Replay is idempotent — tombstoned cases leave the live
 * enumeration, so a second run replays nothing and adds no second audit entry.
 *
 * Matching is by digest, never by a raw case id carried in the certificate:
 * a live case matches only when `deletionCaseIdDigest(cert.orgId, caseId)`
 * equals `cert.caseRefHash` AND the case's stored organisation is the
 * certificate's org (or the case is unowned, where the digest itself binds
 * the org it was purged under). A certificate for another tenant therefore
 * never retires this tenant's case, even with the same case id.
 */

export type TombstoneReplayOutcome =
  | {
      readonly kind: "replayed";
      readonly requestId: string;
      readonly orgId: string;
      readonly caseRefHash: string;
      readonly caseId: string;
      readonly purgedAt: string;
    }
  | {
      readonly kind: "ignored";
      readonly reason:
        | "invalid_certificate"
        | "tenant_mismatch"
        | "case_not_present"
        | "already_tombstoned"
        | "unsupported_store";
      readonly requestId?: string;
      readonly orgId?: string;
      readonly caseRefHash?: string;
    };

export interface TombstoneReplaySummary {
  readonly outcomes: readonly TombstoneReplayOutcome[];
  readonly replayedCount: number;
  readonly ignoredCount: number;
}

export interface ApplyTombstonesOnRestoreOptions {
  /**
   * When supplied, a certificate is applied only if its embedded public key is
   * pinned here (deployment-grade, mirroring governance receipt verification).
   * When omitted, the embedded-key self-signature is checked — tampering still fails.
   */
  readonly trustedPublicKeys?: readonly string[];
}

const LIVE_PAGE_LIMIT = 100;

/**
 * Every live case in the store, page by page. Tombstones are excluded by the
 * store itself. Enumeration is tenant-first when the store can list its
 * organisations (per-tenant pages, de-duplicated by case id), then unscoped:
 * under the Postgres store's FORCE RLS (X14) an unscoped list asserts no
 * tenant and returns nothing, while per-tenant lists see every owned case;
 * stores without RLS return the same union from the unscoped pass (legacy
 * unowned cases included). Order only affects which duplicate-id candidate
 * is considered first — digest + organisation matching decides the outcome.
 */
async function liveCases(store: CaseStore): Promise<readonly CaseRecord[]> {
  const byId = new Map<string, CaseRecord>();
  const collect = async (organizationId: string | undefined): Promise<void> => {
    let cursor: string | undefined;
    for (;;) {
      const page = await store.list({
        limit: LIVE_PAGE_LIMIT,
        includeUnowned: true,
        ...(organizationId === undefined ? {} : { organizationId }),
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const item of page.items) {
        if (!byId.has(item.id)) byId.set(item.id, item);
      }
      if (page.nextCursor === undefined) return;
      cursor = page.nextCursor;
    }
  };
  if (store.organizationIds !== undefined) {
    for (const organizationId of await store.organizationIds()) {
      await collect(organizationId);
    }
  }
  await collect(undefined);
  return [...byId.values()];
}

/**
 * Re-applies every purged certificate to a restored store, retiring (tombstoning)
 * any live case it matches. Certificates are processed in order; one bad,
 * foreign, or already-absent certificate never stops the rest. Returns one
 * outcome per input certificate.
 */
export async function applyTombstonesOnRestore(
  store: CaseStore,
  certificates: readonly SignedDeletionCertificate[],
  options: ApplyTombstonesOnRestoreOptions = {},
): Promise<TombstoneReplaySummary> {
  const outcomes: TombstoneReplayOutcome[] = [];

  for (const certificate of certificates) {
    const identity = {
      requestId: certificate?.requestId,
      orgId: certificate?.orgId,
      caseRefHash: certificate?.caseRefHash,
    };
    if (!verifyDeletionCertificate(certificate, options.trustedPublicKeys)) {
      outcomes.push({ kind: "ignored", reason: "invalid_certificate", ...identity });
      continue;
    }
    if (store.tombstoneCase === undefined) {
      outcomes.push({ kind: "ignored", reason: "unsupported_store", ...identity });
      continue;
    }

    let match: CaseRecord | undefined;
    let tenantMismatch = false;
    for (const candidate of await liveCases(store)) {
      if (deletionCaseIdDigest(certificate.orgId, candidate.id) !== certificate.caseRefHash) {
        continue;
      }
      const ownerOrganization = await store.organizationFor(candidate.id);
      if (ownerOrganization !== undefined && ownerOrganization !== certificate.orgId) {
        tenantMismatch = true;
        continue;
      }
      match = candidate;
      break;
    }
    if (match === undefined) {
      outcomes.push({
        kind: "ignored",
        reason: tenantMismatch ? "tenant_mismatch" : "case_not_present",
        ...identity,
      });
      continue;
    }

    const result = await store.tombstoneCase(match.id, {
      deletedAtISO: certificate.purgedAt,
      deletionId: certificate.requestId,
    });
    if (result.alreadyTombstoned) {
      outcomes.push({ kind: "ignored", reason: "already_tombstoned", ...identity });
      continue;
    }
    outcomes.push({
      kind: "replayed",
      requestId: certificate.requestId,
      orgId: certificate.orgId,
      caseRefHash: certificate.caseRefHash,
      caseId: match.id,
      purgedAt: certificate.purgedAt,
    });
  }

  const replayedCount = outcomes.filter((outcome) => outcome.kind === "replayed").length;
  return { outcomes, replayedCount, ignoredCount: outcomes.length - replayedCount };
}
