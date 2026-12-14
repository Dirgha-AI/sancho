import { createHash } from "node:crypto";
import {
  effectiveDeletionDeadlineAtISO,
  type DeletionRequestState,
  type LegalHoldReasonCode,
} from "@sancho/core";
import { ApiError } from "../errors.js";
import type { CaseStore, TombstoneShreddedCounts } from "./case-store.js";
import {
  deletionCertificateDigest,
  ephemeralDeletionCertificateSigner,
  issueDeletionCertificate,
  type DeletionCertificateSigner,
  type SignedDeletionCertificate,
} from "./deletion-certificate.js";
import { deletionCaseIdDigest, type DeletionRequestStore } from "./deletion-store.js";
import { emitCatalogueEvent, type CatalogueAuditDeps } from "../audit/catalogue-audit.js";

/**
 * Purge worker core (E5-T4 PR2): takes verified deletion-register entries to `purged`.
 *
 * Scope is the built-in case stores (memory/JSON/SQLite/Postgres all implement the tombstone
 * capability since X13): shredding goes through the optional `tombstoneCase` capability, so an
 * embedder store without it is skipped fail-closed with reason `unsupported_store` and its
 * register entry stays `verified`.
 * No route or interval timer lives here — invoking these functions is the worker
 * (design §3.2 poll/cron lands with deployment). PR3: the purged transition issues a
 * signed deletion certificate (governance Ed25519, see `deletion-certificate.ts`) bound
 * to the shred manifest digest and counts, stored in the register by `completePurge`.
 *
 * Cascade honesty for these stores: there are no server-side upload-queue, appointment or media
 * tables. Everything a case references — audio/OCR media blobs, provenance side rows, the stored
 * receipt, prescriptions, consents and audit free text — lives inside the one stored entry, so
 * replacing that entry with a tombstone stub shreds the whole cascade at once (counts reported).
 * The browser upload queue and device copies are the PR-C directive path (design §3.3), not this.
 */

export interface DeletionPurgeDeps {
  readonly caseStore: CaseStore;
  readonly deletionStore: DeletionRequestStore;
  /** Injectable clock for fake-clock tests; defaults to the wall clock. */
  readonly now?: () => Date;
  /**
   * Ed25519 signer for deletion certificates (same `SigningKeyPair` shape as approval
   * receipts). When omitted, each issuance uses a fresh ephemeral pair labelled
   * `ephemeral-dev`: certificates verify from their embedded public key but the
   * signing identity does not survive the process. Production callers pin a pair
   * (derived e.g. via `signingKeyPairFromPrivateKeyPem`) and label it.
   */
  readonly certificateSigner?: DeletionCertificateSigner;
  /**
   * E5 audit sink for the `deletion_purged` completion row (integrated step 9).
   * Emitted fail-closed after certificate issuance and BEFORE `completePurge`
   * is stored: a sink failure leaves the entry `purging` and retryable, never
   * purged-without-audit. Absent sinks make emission a no-op (tests/embedders
   * that construct the worker directly keep their prior behaviour).
   */
  readonly platformAudit?: CatalogueAuditDeps["platformAudit"];
  readonly auditLedger?: CatalogueAuditDeps["auditLedger"];
}

export interface PurgeDeletionRequestTarget {
  readonly organizationId: string;
  readonly deletionId: string;
  /** Defaults to the deps clock. One timestamp stamps begin/shred/complete within a single run. */
  readonly atISO?: string;
}

export interface RunDeletionPurgeWorkerScope {
  readonly organizationIds: readonly string[];
  readonly atISO?: string;
}

export type DeletionPurgeSkipReason =
  | "not_found"
  | "legal_hold_paused"
  | "not_verified"
  | "rejected"
  | "unsupported_store"
  | "case_not_found"
  | "tenant_mismatch";

export type DeletionPurgeOutcome =
  | {
      readonly kind: "purged";
      readonly organizationId: string;
      readonly deletionId: string;
      readonly caseId: string;
      /** True when the register was already `purged`: a no-op success, nothing re-shredded. */
      readonly alreadyPurged: boolean;
      readonly purgedAtISO: string;
      readonly caseIdDigest: string;
      readonly manifestDigest?: string;
      /** Signed deletion certificate stored in the register for this purge (PR3), when one was issued. */
      readonly certificate?: SignedDeletionCertificate;
      readonly certificateDigest?: string;
      readonly shredded: TombstoneShreddedCounts;
    }
  | {
      readonly kind: "skipped";
      readonly organizationId: string;
      readonly deletionId: string;
      readonly caseId?: string;
      readonly reason: DeletionPurgeSkipReason;
      readonly state?: DeletionRequestState;
      /** The paused-clock deadline while a hold is in effect (design §2.2), when applicable. */
      readonly effectiveDeadlineAtISO?: string;
      readonly legalHoldReasonCode?: LegalHoldReasonCode;
      readonly preHoldState?: DeletionRequestState;
    };

export interface DeletionPurgeRunSummary {
  readonly outcomes: readonly DeletionPurgeOutcome[];
  readonly purgedCount: number;
  readonly skippedCount: number;
}

const ZERO_SHREDDED: TombstoneShreddedCounts = {
  facts: 0,
  answers: 0,
  ocrCandidates: 0,
  prescriptions: 0,
  consents: 0,
  auditEvents: 0,
  provenanceEntries: 0,
  mediaBlobs: 0,
  receiptPresent: false,
};

/**
 * Digest over the shred manifest: deletion/org routing plus the case-id digest and the shredded
 * counts. Counts and digests only — it binds that a shred happened without retaining content.
 */
function purgeManifestDigest(input: {
  readonly deletionId: string;
  readonly organizationId: string;
  readonly caseIdDigest: string;
  readonly purgedAtISO: string;
  readonly shredded: TombstoneShreddedCounts;
}): string {
  const counts = Object.entries(input.shredded)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join("\n");
  const body = [
    "sancho-deletion-purge-manifest-v1",
    input.deletionId,
    input.organizationId,
    input.caseIdDigest,
    input.purgedAtISO,
    counts,
  ].join("\n");
  return createHash("sha256").update(body).digest("hex");
}

function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === "conflict";
}

function skippedHold(
  organizationId: string,
  record: Awaited<ReturnType<DeletionRequestStore["get"]>>,
  atISO: string,
): DeletionPurgeOutcome {
  // `record` is a paused register entry at every call site.
  const paused = record as NonNullable<typeof record>;
  return {
    kind: "skipped",
    organizationId,
    deletionId: paused.id,
    caseId: paused.caseId,
    reason: "legal_hold_paused",
    state: paused.state,
    effectiveDeadlineAtISO: effectiveDeletionDeadlineAtISO(paused, atISO),
    ...(paused.legalHoldReasonCode === undefined ? {} : { legalHoldReasonCode: paused.legalHoldReasonCode }),
    ...(paused.preHoldState === undefined ? {} : { preHoldState: paused.preHoldState }),
  };
}

/**
 * Processes one register entry. Only `verified`/`purging` entries shred; `purged` is an idempotent
 * no-op success; a legal hold skips with the paused clock reported and the case untouched by this
 * worker (a hold placed mid-run after shredding still leaves the stub — payload already gone,
 * register paused until release, exactly the design's `hold_pause_purge`).
 */
export async function purgeDeletionRequest(
  deps: DeletionPurgeDeps,
  target: PurgeDeletionRequestTarget,
): Promise<DeletionPurgeOutcome> {
  const { organizationId, deletionId } = target;
  const atISO = target.atISO ?? (deps.now ?? (() => new Date()))().toISOString();
  const { caseStore, deletionStore } = deps;

  const record = await deletionStore.get(organizationId, deletionId);
  if (record === undefined) {
    // Unknown and cross-tenant are indistinguishable, mirroring the register's own reads.
    return { kind: "skipped", organizationId, deletionId, reason: "not_found" };
  }
  if (record.state === "purged") {
    const certificate = await deletionStore.getCertificate(organizationId, record.id);
    return {
      kind: "purged",
      organizationId,
      deletionId: record.id,
      caseId: record.caseId,
      alreadyPurged: true,
      purgedAtISO: record.purgedAtISO ?? atISO,
      caseIdDigest: record.caseIdDigest ?? deletionCaseIdDigest(record.organizationId, record.caseId),
      ...(record.manifestDigest === undefined ? {} : { manifestDigest: record.manifestDigest }),
      ...(certificate === undefined ? {} : { certificate, certificateDigest: deletionCertificateDigest(certificate) }),
      ...(record.certificateDigest === undefined ? {} : { certificateDigest: record.certificateDigest }),
      shredded: { ...ZERO_SHREDDED },
    };
  }
  if (record.state === "legal_hold_paused" || record.legalHold) {
    return skippedHold(organizationId, record, atISO);
  }
  if (record.state === "rejected") {
    return { kind: "skipped", organizationId, deletionId: record.id, caseId: record.caseId, reason: "rejected", state: record.state };
  }
  if (record.state === "requested") {
    return {
      kind: "skipped",
      organizationId,
      deletionId: record.id,
      caseId: record.caseId,
      reason: "not_verified",
      state: record.state,
    };
  }
  // Remaining states: verified | purging. Capability gate before any transition, so an
  // unsupported store leaves the entry `verified` and retryable instead of stuck in `purging`.
  if (caseStore.tombstoneCase === undefined || caseStore.tombstoneFor === undefined) {
    return {
      kind: "skipped",
      organizationId,
      deletionId: record.id,
      caseId: record.caseId,
      reason: "unsupported_store",
      state: record.state,
    };
  }

  const existingStub = await caseStore.tombstoneFor(record.caseId);
  const ownerOrganization =
    (await caseStore.organizationFor(record.caseId)) ?? existingStub?.organizationId;
  if (ownerOrganization !== undefined && ownerOrganization !== organizationId) {
    return {
      kind: "skipped",
      organizationId,
      deletionId: record.id,
      caseId: record.caseId,
      reason: "tenant_mismatch",
      state: record.state,
    };
  }
  if (existingStub === undefined && (await caseStore.get(record.caseId)) === undefined) {
    return {
      kind: "skipped",
      organizationId,
      deletionId: record.id,
      caseId: record.caseId,
      reason: "case_not_found",
      state: record.state,
    };
  }

  // Re-reads after a lost race: a hold placed or a purge completed by someone else wins.
  async function outcomeAfterConflict(): Promise<DeletionPurgeOutcome | undefined> {
    const fresh = await deletionStore.get(organizationId, deletionId);
    if (fresh === undefined) return undefined;
    if (fresh.state === "legal_hold_paused" || fresh.legalHold) return skippedHold(organizationId, fresh, atISO);
    if (fresh.state === "purged") {
      const certificate = await deletionStore.getCertificate(organizationId, fresh.id);
      return {
        kind: "purged",
        organizationId,
        deletionId: fresh.id,
        caseId: fresh.caseId,
        alreadyPurged: true,
        purgedAtISO: fresh.purgedAtISO ?? atISO,
        caseIdDigest: fresh.caseIdDigest ?? deletionCaseIdDigest(fresh.organizationId, fresh.caseId),
        ...(fresh.manifestDigest === undefined ? {} : { manifestDigest: fresh.manifestDigest }),
        ...(certificate === undefined ? {} : { certificate, certificateDigest: deletionCertificateDigest(certificate) }),
        ...(fresh.certificateDigest === undefined ? {} : { certificateDigest: fresh.certificateDigest }),
        shredded: { ...ZERO_SHREDDED },
      };
    }
    return undefined;
  }

  let current = record;
  if (current.state === "verified") {
    try {
      current = await deletionStore.beginPurging(organizationId, deletionId, { atISO });
    } catch (error) {
      if (!isConflict(error)) throw error;
      const raced = await outcomeAfterConflict();
      if (raced !== undefined) return raced;
      const fresh = await deletionStore.get(organizationId, deletionId);
      if (fresh?.state !== "purging") throw error;
      current = fresh;
    }
  }

  // Shred (or resume past a shred a crashed earlier run already did — the stub check above).
  // The store emits the stub's single `case_deleted` audit entry; a resume adds no second one.
  let shredded: TombstoneShreddedCounts = { ...ZERO_SHREDDED };
  if (existingStub === undefined) {
    const result = await caseStore.tombstoneCase(record.caseId, {
      deletedAtISO: atISO,
      deletionId: record.id,
      ...(current.verifiedByRef === undefined ? {} : { actorRef: current.verifiedByRef }),
    });
    shredded = result.shredded;
  }

  const caseIdDigest = deletionCaseIdDigest(record.organizationId, record.caseId);
  const manifestDigest = purgeManifestDigest({
    deletionId: record.id,
    organizationId,
    caseIdDigest,
    purgedAtISO: atISO,
    shredded,
  });
  // Issue before the transition: a signing failure leaves the entry `purging`
  // and retryable, never purged-without-certificate. Crash-resume reuses the
  // zero counts of the resume run (the crashed run's counts are unrecoverable
  // once shredded — the same residual PR2 states for the manifest digest).
  const signer = deps.certificateSigner ?? ephemeralDeletionCertificateSigner();
  const certificate = issueDeletionCertificate(
    {
      requestId: record.id,
      caseRefHash: caseIdDigest,
      orgId: organizationId,
      purgedAt: atISO,
      tombstoneDigest: manifestDigest,
      counts: shredded,
    },
    signer.keys,
    signer.keyLabel,
  );
  const certificateDigest = deletionCertificateDigest(certificate);
  // E5 `deletion_purged` (fail-closed): emitted before the register transition
  // is stored, so a sink failure aborts this run with the entry still
  // `purging` and retryable (the tombstone shred above is idempotent).
  await emitCatalogueEvent(
    { platformAudit: deps.platformAudit, auditLedger: deps.auditLedger, now: () => Date.parse(atISO) },
    {
      actorType: "system",
      actorId: "sancho-deletion-worker",
      action: "deletion_purged",
      organizationId,
      caseId: record.caseId,
      metadata: {
        purged: true,
        certificate_issued: true,
        ephemeral_key: signer.keyLabel === "ephemeral-dev",
      },
      posture: "fail_closed",
    },
  );
  try {
    const purged = await deletionStore.completePurge(organizationId, deletionId, {
      atISO,
      manifestDigest,
      certificate,
      certificateDigest,
    });
    return {
      kind: "purged",
      organizationId,
      deletionId: purged.id,
      caseId: purged.caseId,
      alreadyPurged: false,
      purgedAtISO: purged.purgedAtISO ?? atISO,
      caseIdDigest: purged.caseIdDigest ?? caseIdDigest,
      manifestDigest: purged.manifestDigest ?? manifestDigest,
      certificate,
      certificateDigest: purged.certificateDigest ?? certificateDigest,
      shredded,
    };
  } catch (error) {
    if (!isConflict(error)) throw error;
    const raced = await outcomeAfterConflict();
    if (raced !== undefined) return raced;
    throw error;
  }
}

/**
 * One worker pass over the given tenants: every `verified`/`purging` entry is purged, every
 * `legal_hold_paused` entry is reported skipped with its paused clock (never silently dropped
 * from the summary). `requested`/`rejected`/`purged` entries are not due and are not listed.
 */
export async function runDeletionPurgeWorker(
  deps: DeletionPurgeDeps,
  scope: RunDeletionPurgeWorkerScope,
): Promise<DeletionPurgeRunSummary> {
  const outcomes: DeletionPurgeOutcome[] = [];
  for (const organizationId of scope.organizationIds) {
    const due = [
      ...(await deps.deletionStore.listForTenant(organizationId, "verified")),
      ...(await deps.deletionStore.listForTenant(organizationId, "purging")),
      ...(await deps.deletionStore.listForTenant(organizationId, "legal_hold_paused")),
    ];
    for (const record of due) {
      outcomes.push(
        await purgeDeletionRequest(deps, {
          organizationId,
          deletionId: record.id,
          ...(scope.atISO === undefined ? {} : { atISO: scope.atISO }),
        }),
      );
    }
  }
  const purgedCount = outcomes.filter((outcome) => outcome.kind === "purged" && !outcome.alreadyPurged).length;
  return { outcomes, purgedCount, skippedCount: outcomes.length - purgedCount };
}
