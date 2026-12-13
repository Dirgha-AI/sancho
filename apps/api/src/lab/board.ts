/**
 * Evidence-board record and store for released Lab briefs (PR3, server-side).
 *
 * Adapted from the private `lab/board.ts` to the board-v2 contract
 * (evidence-board v2 spec §2): the record is
 * digests-and-pseudonyms only. Differences from the private record, by
 * necessity in this tree:
 *
 * - No swarm `VerificationReport`, job id or worker identity exists here, so
 *   `reportDigest`/`answerDigest`/`evaluatorDigest`/`worker` are NOT carried
 *   and never fabricated. The link to the brief is `briefDigest` instead.
 * - No raw case identifier is stored on the record. The private `caseId` is
 *   replaced by `caseRef` (the brief's `subject:<hmac>` pseudonym).
 * - `organizationId` (tenant scope) is stored because board reads are
 *   tenant-scoped; it is stripped by {@link publicBoardProjection} and never
 *   crosses to a client. The evidence pack stored alongside carries its own
 *   internal `case_id`/`tenant_id` fields (core pack schema) — also never
 *   projected.
 *
 * A board exists only for a `released` brief that received a signed pack.
 * Read verification is fail-closed: a stored pack whose recomputed manifest
 * digest differs from `board.pack.manifestSha256` is rejected with a typed
 * `pack_mismatch` refusal instead of being returned. Anchor status is the
 * recorded {@link AnchorHookOutcome} of the creation-time hook — today always
 * typed `unavailable` (see anchor.ts); a board is never `anchored` here.
 *
 * Storage follows the private pattern: an in-memory store for tests/apps and
 * a file store writing one validated JSON document per board atomically
 * (temp file + rename), validated and pack-verified on read. The clinician
 * review transitions (`approved`) and the E3-T3 board view projector are
 * later work; this PR only creates `pending_clinician` boards.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { SanchoEvidencePackV1, scanForPhi, type SanchoEvidencePackV1 as SanchoEvidencePackV1Document } from "@sancho/core";
import type { AnchorHookOutcome } from "./anchor.js";
import { EvidenceBoardReceiptRef, LabFollowUpStoredSchema } from "./board-enrichment.js";
import type { EvidenceBoardReceiptRef as EvidenceBoardReceiptRefDocument } from "./board-enrichment.js";
export {
  EvidenceBoardReceiptPayload,
  EvidenceBoardReceiptRef,
  EvidenceBoardReceiptSpan,
  EvidenceBoardReceiptStanceRow,
  LabFollowUpStoredSchema,
} from "./board-enrichment.js";
export type { LabFollowUpStored } from "./board-enrichment.js";
export type {
  EvidenceBoardReceiptPayload as EvidenceBoardReceiptPayloadDocument,
  EvidenceBoardReceiptRef as EvidenceBoardReceiptRefDocument,
} from "./board-enrichment.js";
import { canonicalDigest, packManifestDigest } from "./evidence-pack.js";
import type { ResearchBriefV1 } from "./service.js";

/** Machine reasons a board write or read was refused. Messages never carry record content. */
export type EvidenceBoardRefusal =
  | "brief_not_released"
  | "brief_has_clinical_authority"
  | "model_synthesis_not_flagged"
  | "case_ref_mismatch"
  | "phi_detected"
  | "invalid_record"
  | "pack_mismatch";

export class EvidenceBoardError extends Error {
  readonly code: EvidenceBoardRefusal;
  constructor(code: EvidenceBoardRefusal) {
    super(`evidence board refused: ${code}`);
    this.name = "EvidenceBoardError";
    this.code = code;
  }
}

const HEX_64 = /^[0-9a-f]{64}$/;
const Sha256 = z.string().regex(HEX_64);
const Iso = z.string().min(1);

/** Consent provenance: the rebound `cloud_processing` adapter, labelled honestly until real research consent lands. */
export const EvidenceBoardConsent = z.strictObject({
  scope: z.string().min(1),
  source: z.literal("rebound_cloud_processing"),
  withdrawnAt: Iso.nullable(),
});

/** Creation-time anchor outcome. Today always `unavailable` (see anchor.ts). */
export const EvidenceBoardAnchor = z.strictObject({
  status: z.literal("unavailable"),
  reason: z.string().min(1),
  externalAnchored: z.literal(false),
});

export const EvidenceBoardPackLink = z.strictObject({
  manifestSha256: Sha256,
  signatureKeyId: z.string().min(1),
});


export const EvidenceBoardRecordV1 = z.strictObject({
  boardId: z.string().regex(/^board-lab-[0-9a-f]{16}$/),
  briefId: z.string().regex(/^lab-[0-9a-f]{16}$/),
  /** SHA-256 over the canonical engine brief (without the additive boardId/packDigest response fields). */
  briefDigest: Sha256,
  /** Study pseudonym (`subject:<64 hex>`). Never a raw case/subject identifier. */
  caseRef: z.string().regex(/^subject:[0-9a-f]{64}$/),
  /** Internal tenant scope for board-read authorisation. Stripped in the public projection. */
  organizationId: z.string().min(1),
  consent: EvidenceBoardConsent,
  status: z.enum(["pending_clinician", "approved", "anchored"]),
  pack: EvidenceBoardPackLink.optional(),
  /** PR5 signed board receipt (additive). Absent on legacy boards — those verify as `unreceipted`, never as passed. */
  receipt: EvidenceBoardReceiptRef.optional(),
  /** PR6 clinician-confirmed follow-up questions only (additive). Drafts are derived on demand, never stored. */
  followUps: z.array(LabFollowUpStoredSchema).optional(),
  anchor: EvidenceBoardAnchor,
  createdAt: Iso,
});
export type EvidenceBoardRecordV1 = z.infer<typeof EvidenceBoardRecordV1>;

/** A stored board plus the signed pack it commits to (server-side only; the pack is never projected wholesale). */
export interface StoredEvidenceBoard {
  readonly board: EvidenceBoardRecordV1;
  readonly pack?: SanchoEvidencePackV1Document;
}

/**
 * Public projection of a board record: digests and pseudonyms only.
 * `organizationId` is stripped; there is no case id, job id, worker or
 * clinician id anywhere in this shape.
 */
export const PublicEvidenceBoardProjection = z.strictObject({
  boardId: z.string().min(1),
  briefId: z.string().min(1),
  briefDigest: Sha256,
  caseRef: z.string().min(1),
  status: z.enum(["pending_clinician", "approved", "anchored"]),
  consent: EvidenceBoardConsent,
  packDigest: Sha256.optional(),
  signatureKeyId: z.string().min(1).optional(),
  anchor: EvidenceBoardAnchor,
  clinicalAuthority: z.literal(false),
  createdAt: Iso,
});
export type PublicEvidenceBoardProjection = z.infer<typeof PublicEvidenceBoardProjection>;

export function publicBoardProjection(board: EvidenceBoardRecordV1): PublicEvidenceBoardProjection {
  return PublicEvidenceBoardProjection.parse({
    boardId: board.boardId,
    briefId: board.briefId,
    briefDigest: board.briefDigest,
    caseRef: board.caseRef,
    status: board.status,
    consent: board.consent,
    ...(board.pack === undefined
      ? {}
      : { packDigest: board.pack.manifestSha256, signatureKeyId: board.pack.signatureKeyId }),
    anchor: board.anchor,
    clinicalAuthority: false,
    createdAt: board.createdAt,
  });
}

/**
 * Digest of the engine brief a board commits to: canonical digest over the
 * brief WITHOUT the additive `boardId`/`packDigest` response fields, so the
 * same computation works on the engine brief and on a response brief.
 */
export function briefDigestFor(brief: ResearchBriefV1): string {
  const { boardId: _boardId, packDigest: _packDigest, receipt: _receipt, ...base } = brief;
  return canonicalDigest(base);
}

/** Digest of a whole board record. */
export function evidenceBoardDigest(board: EvidenceBoardRecordV1): string {
  return canonicalDigest(board);
}

/**
 * Scans every string leaf for PHI-shaped content, except digest-shaped
 * fields by construction (SHA-256 hex, `ed25519:<hex>` key ids, and the
 * `subject:<hex>` pseudonym): the phone detector legitimately fires on long
 * digit runs inside random hex. Human-entered fields are still scanned.
 */
const MACHINE_ID_KEYS: ReadonlySet<string> = new Set(["keyLabel", "boardId", "briefId", "caseId", "case_id"]);

function assertNoPhi(value: unknown): void {
  const strings: string[] = [];
  const walk = (key: string | undefined, current: unknown): void => {
    // Signature and public-key material are crypto encodings, not human
    // text (same rationale as the digest exemptions below). Machine-minted
    // identifier fields (key fingerprints, board/brief/case ids) carry the
    // same random hex digit runs and are system-generated, never
    // human-entered — scanning them false-positives `phi_detected` on
    // ~5% of boards (e.g. `ed25519:e6205206952075ef` keyLabel).
    if (key === "signature" || key === "publicKeyPem" || (key !== undefined && MACHINE_ID_KEYS.has(key))) return;
    if (typeof current === "string") {
      strings.push(current);
      return;
    }
    if (Array.isArray(current)) {
      for (const item of current) walk(undefined, item);
      return;
    }
    if (current !== null && typeof current === "object") {
      for (const [childKey, child] of Object.entries(current as Record<string, unknown>)) walk(childKey, child);
    }
  };
  walk(undefined, value);
  for (const text of strings) {
    if (/^[0-9a-f]{64}$/.test(text) || /^ed25519:[0-9a-f]{16,64}$/.test(text) || /^subject:[0-9a-f]{64}$/.test(text)) {
      continue;
    }
    if (!scanForPhi(text).clean) throw new EvidenceBoardError("phi_detected");
  }
}

export interface CreateEvidenceBoardInput {
  readonly brief: ResearchBriefV1;
  /** The pseudonym the brief must carry (`subjectRefFor` output for the case subject). */
  readonly expectedCaseRef: string;
  /** Tenant organisation the brief was produced under (internal scope, never projected). */
  readonly organizationId: string;
  readonly consentScope: string;
  /** Signed pack committed to by this board, when one was built. */
  readonly pack?: SanchoEvidencePackV1Document;
  /** PR5 signed board receipt issued for this board, when signing was configured. */
  readonly receipt?: EvidenceBoardReceiptRefDocument;
  /** Anchor-hook outcome recorded at creation. Never claims anchored. */
  readonly anchor: AnchorHookOutcome;
  readonly createdAt: string;
}

/**
 * Builds a `pending_clinician` board record from a released brief. Refuses
 * (typed, no record) when any writer invariant fails: not released, clinical
 * authority present, pseudonym mismatch, an unflagged `model_synthesis`
 * claim, a pack whose manifest digest disagrees with the pack link, or
 * PHI-shaped content in any string field.
 */
export function createEvidenceBoardRecord(input: CreateEvidenceBoardInput): EvidenceBoardRecordV1 {
  const { brief } = input;
  if (brief.status !== "released") throw new EvidenceBoardError("brief_not_released");
  if (brief.clinicalAuthority !== false) throw new EvidenceBoardError("brief_has_clinical_authority");
  if (brief.caseRef !== input.expectedCaseRef) throw new EvidenceBoardError("case_ref_mismatch");
  for (const claim of brief.claims) {
    if (claim.grade === "model_synthesis" && claim.status !== "needs_clinician") {
      throw new EvidenceBoardError("model_synthesis_not_flagged");
    }
  }
  if (input.pack !== undefined && packManifestDigest(input.pack) !== input.pack.manifest_sha256) {
    throw new EvidenceBoardError("pack_mismatch");
  }
  const record: EvidenceBoardRecordV1 = {
    boardId: `board-${brief.briefId}`,
    briefId: brief.briefId,
    briefDigest: briefDigestFor(brief),
    caseRef: brief.caseRef,
    organizationId: input.organizationId,
    consent: { scope: input.consentScope, source: "rebound_cloud_processing", withdrawnAt: null },
    status: "pending_clinician",
    ...(input.pack === undefined
      ? {}
      : {
          pack: {
            manifestSha256: input.pack.manifest_sha256,
            signatureKeyId: input.pack.signature.key_id,
          },
        }),
    ...(input.receipt === undefined ? {} : { receipt: input.receipt }),
    anchor: input.anchor,
    createdAt: input.createdAt,
  };
  assertNoPhi(record);
  return Object.freeze(EvidenceBoardRecordV1.parse(record));
}

/**
 * Verifies a stored pack against its board link. Throws typed
 * `pack_mismatch` when the pack is absent/malformed, the board commits to a
 * pack the store does not have, or the recomputed manifest digest (or the
 * signature key id) disagrees with the board. Pure digest check — signature
 * verification against a public key is `verifyLabEvidencePack`'s job.
 */
export function verifyBoardPack(board: EvidenceBoardRecordV1, pack: SanchoEvidencePackV1Document | undefined): void {
  if (board.pack === undefined) {
    if (pack !== undefined) throw new EvidenceBoardError("pack_mismatch");
    return;
  }
  if (pack === undefined) throw new EvidenceBoardError("pack_mismatch");
  const parsed = SanchoEvidencePackV1.safeParse(pack);
  if (!parsed.success) throw new EvidenceBoardError("pack_mismatch");
  if (packManifestDigest(parsed.data) !== board.pack.manifestSha256) {
    throw new EvidenceBoardError("pack_mismatch");
  }
  if (parsed.data.manifest_sha256 !== board.pack.manifestSha256) {
    throw new EvidenceBoardError("pack_mismatch");
  }
  if (parsed.data.signature.key_id !== board.pack.signatureKeyId) {
    throw new EvidenceBoardError("pack_mismatch");
  }
}

/** Storage surface the Lab route shares. `get` verifies the pack link before returning. */
export interface EvidenceBoardStore {
  put(stored: StoredEvidenceBoard): Promise<void> | void;
  get(boardId: string): Promise<StoredEvidenceBoard | undefined> | StoredEvidenceBoard | undefined;
}

/** Derives the board id for a brief id (`board-<briefId>`). */
export function boardIdForBriefId(briefId: string): string {
  return `board-${briefId}`;
}

/** Store-level read: the board for a brief id, verified, or undefined. */
export async function getBoardByBriefId(
  store: EvidenceBoardStore,
  briefId: string,
): Promise<StoredEvidenceBoard | undefined> {
  return store.get(boardIdForBriefId(briefId));
}

/**
 * Tenant-scoped store read: returns the verified board only when it belongs
 * to `organizationId`; a foreign tenant sees `undefined` (no existence leak
 * at store level). Routes layer their own typed denial on top.
 */
export async function getBoardForTenant(
  store: EvidenceBoardStore,
  organizationId: string,
  boardId: string,
): Promise<StoredEvidenceBoard | undefined> {
  const stored = await store.get(boardId);
  if (stored === undefined || stored.board.organizationId !== organizationId) return undefined;
  return stored;
}

function cloneStored(stored: StoredEvidenceBoard): StoredEvidenceBoard {
  const board = EvidenceBoardRecordV1.parse(JSON.parse(JSON.stringify(stored.board)) as unknown);
  if (stored.pack === undefined) return Object.freeze({ board: Object.freeze(board) });
  const pack = SanchoEvidencePackV1.parse(JSON.parse(JSON.stringify(stored.pack)) as unknown);
  verifyBoardPack(board, pack);
  return Object.freeze({ board: Object.freeze(board), pack });
}

/** Process-local store for tests and single-instance apps. */
export class InMemoryEvidenceBoardStore implements EvidenceBoardStore {
  private readonly boards = new Map<string, StoredEvidenceBoard>();

  put(stored: StoredEvidenceBoard): void {
    const cloned = cloneStored(stored);
    this.boards.set(cloned.board.boardId, cloned);
  }

  get(boardId: string): StoredEvidenceBoard | undefined {
    const stored = this.boards.get(boardId);
    if (stored === undefined) return undefined;
    // Re-verify on read: a tampered in-process object must not be served.
    verifyBoardPack(stored.board, stored.pack);
    return stored;
  }

  /** Test/diagnostic helper: number of stored boards. */
  get size(): number {
    return this.boards.size;
  }
}

/**
 * File-backed store: one validated JSON envelope (`{board, pack?}`) per board
 * id under `directory`, written atomically (temp file + rename) and validated
 * with the zod schemas, pack-verified, on read.
 */
export class FileEvidenceBoardStore implements EvidenceBoardStore {
  constructor(private readonly directory: string) {}

  private pathFor(boardId: string): string {
    if (!/^board-lab-[0-9a-f]{16}$/.test(boardId)) {
      throw new EvidenceBoardError("invalid_record");
    }
    return join(this.directory, `${boardId}.json`);
  }

  put(stored: StoredEvidenceBoard): void {
    const cloned = cloneStored(stored);
    const target = this.pathFor(cloned.board.boardId);
    mkdirSync(dirname(target), { recursive: true });
    const temp = `${target}.tmp-${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(cloned, null, 2)}\n`, "utf8");
    renameSync(temp, target);
  }

  get(boardId: string): StoredEvidenceBoard | undefined {
    let raw: string;
    try {
      raw = readFileSync(this.pathFor(boardId), "utf8");
    } catch {
      return undefined;
    }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new EvidenceBoardError("invalid_record");
    }
    if (value === null || typeof value !== "object") throw new EvidenceBoardError("invalid_record");
    const envelope = value as { board?: unknown; pack?: unknown };
    const board = EvidenceBoardRecordV1.safeParse(envelope.board);
    if (!board.success) throw new EvidenceBoardError("invalid_record");
    if (envelope.pack === undefined) {
      verifyBoardPack(board.data, undefined);
      return Object.freeze({ board: Object.freeze(board.data) });
    }
    const pack = SanchoEvidencePackV1.safeParse(envelope.pack);
    if (!pack.success) throw new EvidenceBoardError("pack_mismatch");
    verifyBoardPack(board.data, pack.data);
    return Object.freeze({ board: Object.freeze(board.data), pack: pack.data });
  }
}
