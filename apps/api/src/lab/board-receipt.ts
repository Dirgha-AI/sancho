/**
 * PR5 signed board receipt: Ed25519 signature over the canonical board
 * payload digest (claims/spans digests, stance, grades, gaps, questions,
 * board/brief digests, organisation digest, release instant, requester
 * role), issued on board release and stored as an additive reference on
 * the board record (optional `receipt` in board.ts).
 *
 * Signing follows the evidence-pack pattern in this module family
 * (evidence-pack.ts): SHA-256 over governance-canonical JSON, then Ed25519
 * (node:crypto) over domain-separated bytes, signature base64url, key id
 * `ed25519:<sha256 of SPKI DER>`. The same lab pack key pair signs the
 * receipt (app.ts supplies a pinned pair or an ephemeral per-instance
 * pair — labelled `pinned:`/`ephemeral:` in `keyLabel` so a reader can
 * tell a pinned signing identity from a process-local one; the label
 * never upgrades an ephemeral key into a durable one).
 *
 * Verification is library-level and pure: {@link verifyBoardReceipt}
 * recomputes the payload from the stored board+pack and fails closed.
 * Legacy boards without a receipt verify as `{state:"unreceipted"}` —
 * never as passed. A receipt proves the board content was not altered
 * after issuance; it never proves the underlying claims are correct.
 */
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { z } from "zod";
import type { SigningKeyPair } from "@sancho/governance";
import type { SanchoEvidencePackV1 as SanchoEvidencePackV1Document } from "@sancho/core";
import type { EvidenceBoardRecordV1, StoredEvidenceBoard } from "./board.js";
import {
  EvidenceBoardReceiptPayload,
  EvidenceBoardReceiptRef,
  deriveLabBoardGaps,
  enrichPackClaims,
} from "./board-enrichment.js";
import type {
  EvidenceBoardReceiptPayload as EvidenceBoardReceiptPayloadDocument,
  EvidenceBoardReceiptRef as EvidenceBoardReceiptRefDocument,
} from "./board-enrichment.js";
import type { LabBoardClaimView } from "./board-enrichment.js";
import type { LabCorpusEntry } from "./corpus.js";
import { canonicalDigest, keyIdForPublicKeyPem, sha256Hex } from "./evidence-pack.js";

/** Domain separator prepended to the payload digest before signing (mirrors the pack scheme). */
export const BOARD_RECEIPT_SIGNING_DOMAIN = "sancho.lab-board-receipt.v1\x00" as const;

/** Typed refusal. Messages name checks only, never receipt content. */
export class BoardReceiptError extends Error {
  readonly code: "receipt_signing_failed" | "receipt_payload_invalid";
  constructor(code: BoardReceiptError["code"]) {
    super(`board receipt refused: ${code}`);
    this.name = "BoardReceiptError";
    this.code = code;
  }
}

/** Where the signing key came from, for the human `keyLabel`. */
export type BoardReceiptKeyOrigin = "pinned" | "ephemeral";

/**
 * Human key label: `pinned:<16 hex>` / `ephemeral:<16 hex>` when the
 * origin is known (app.ts supplies it), else `ed25519:<16 hex>`. The full
 * `ed25519:<64 hex>` key id is stored separately on the reference.
 */
export function boardReceiptKeyLabel(publicKeyPem: string, origin?: BoardReceiptKeyOrigin): string {
  const keyId = keyIdForPublicKeyPem(publicKeyPem);
  const short = keyId.slice("ed25519:".length, "ed25519:".length + 16);
  return origin !== undefined ? `${origin}:${short}` : `ed25519:${short}`;
}

function receiptClaimPayload(claim: LabBoardClaimView): EvidenceBoardReceiptPayloadDocument["claims"][number] {
  const spanPayload = (span: LabBoardClaimView["spans"][number] | null): {
    sourceId: string;
    textDigest: string;
    start: number;
    end: number;
  } | null =>
    span === null
      ? null
      : { sourceId: span.sourceId, textDigest: span.textDigest, start: span.start, end: span.end };
  const rowPayload = (row: LabBoardClaimView["stance"]["supports"][number]) => ({
    sourceId: row.sourceId,
    citationShort: row.citationShort,
    design: row.design,
    population: row.population,
    sampleSize: row.sampleSize,
    year: row.year,
    whyMayDiffer: row.whyMayDiffer,
    span: spanPayload(row.span),
  });
  return {
    id: claim.id,
    textDigest: sha256Hex(claim.text),
    grade: claim.grade,
    status: claim.status,
    modelSynthesis: claim.modelSynthesis,
    spans: claim.spans.map((span) => ({
      sourceId: span.sourceId,
      textDigest: span.textDigest,
      start: span.start,
      end: span.end,
    })),
    stance: {
      supports: claim.stance.supports.map(rowPayload),
      contradicts: claim.stance.contradicts.map(rowPayload),
      mentions: claim.stance.mentions.map(rowPayload),
      includedTotal: claim.stance.includedTotal,
    },
    counterexamples: claim.counterexamples.map((text) => sha256Hex(text)),
  };
}

export interface BoardReceiptPayloadInput {
  readonly boardId: string;
  readonly briefId: string;
  readonly briefDigest: string;
  readonly organizationId: string;
  readonly releasedAt: string;
  readonly requesterRole: string;
  readonly pack: SanchoEvidencePackV1Document;
  readonly corpus: readonly LabCorpusEntry[];
}

/**
 * Builds (and schema-validates) the canonical signed payload from the
 * board identity fields plus the pack-projected enriched claims. The
 * organisation enters only as its SHA-256 digest. Gaps/questions are the
 * pack-derived deterministic set (same projector as the board read).
 */
export function buildBoardReceiptPayload(
  input: BoardReceiptPayloadInput,
): EvidenceBoardReceiptPayloadDocument {
  const { claims } = enrichPackClaims(input.pack, input.corpus);
  const { gaps, clinicianQuestions } = deriveLabBoardGaps(claims);
  const candidate = {
    version: 1 as const,
    boardId: input.boardId,
    briefId: input.briefId,
    briefDigest: input.briefDigest,
    packDigest: input.pack.manifest_sha256,
    organizationDigest: sha256Hex(input.organizationId),
    releasedAt: input.releasedAt,
    requesterRole: input.requesterRole,
    clinicalAuthority: false as const,
    claims: claims.map(receiptClaimPayload),
    gaps,
    clinicianQuestions,
  };
  const parsed = EvidenceBoardReceiptPayload.safeParse(candidate);
  if (!parsed.success) throw new BoardReceiptError("receipt_payload_invalid");
  return parsed.data;
}

function receiptSigningBytes(payloadDigest: string): Buffer {
  return Buffer.from(`${BOARD_RECEIPT_SIGNING_DOMAIN}${payloadDigest}`, "utf8");
}

/** Verifies one receipt signature over a payload digest. Catches key/encoding errors as `false`. */
export function verifyBoardReceiptSignature(
  payloadDigest: string,
  signatureBase64url: string,
  publicKeyPem: string,
): boolean {
  try {
    const signature = Buffer.from(signatureBase64url, "base64url");
    if (signature.length !== 64) return false;
    return verify(
      null,
      receiptSigningBytes(payloadDigest),
      createPublicKey(publicKeyPem),
      signature,
    );
  } catch {
    return false;
  }
}

export interface IssueBoardReceiptInput extends BoardReceiptPayloadInput {
  readonly keyPair: SigningKeyPair;
  readonly keyOrigin?: BoardReceiptKeyOrigin;
  /** ISO instant the receipt was issued at. */
  readonly issuedAt: string;
}

/**
 * Issues and self-verifies the receipt for a board being released. Throws
 * {@link BoardReceiptError} (fail closed) on any payload or signing
 * problem — a board is never stored pretending to be receipted.
 */
export function issueBoardReceipt(input: IssueBoardReceiptInput): EvidenceBoardReceiptRefDocument {
  const payload = buildBoardReceiptPayload(input);
  const payloadDigest = canonicalDigest(payload);
  let signature: string;
  try {
    signature = sign(
      null,
      receiptSigningBytes(payloadDigest),
      createPrivateKey(input.keyPair.privateKeyPem),
    ).toString("base64url");
  } catch {
    throw new BoardReceiptError("receipt_signing_failed");
  }
  const candidate = {
    payload,
    payloadDigest,
    signature,
    keyId: keyIdForPublicKeyPem(input.keyPair.publicKeyPem),
    keyLabel: boardReceiptKeyLabel(input.keyPair.publicKeyPem, input.keyOrigin),
    publicKeyPem: input.keyPair.publicKeyPem,
    issuedAt: input.issuedAt,
  };
  const parsed = EvidenceBoardReceiptRef.safeParse(candidate);
  if (!parsed.success) throw new BoardReceiptError("receipt_payload_invalid");
  if (!verifyBoardReceiptSignature(parsed.data.payloadDigest, parsed.data.signature, parsed.data.publicKeyPem)) {
    throw new BoardReceiptError("receipt_signing_failed");
  }
  return Object.freeze(parsed.data);
}

/**
 * Wire shape exposed on the brief response and the board read (PR5,
 * additive): the signed payload, its signature, the human key label, and
 * the public key (embedded, governance-receipt style, so the receipt is
 * self-verifying offline). Old clients ignore the whole field.
 */
export const LabBoardReceiptWireSchema = z.strictObject({
  payload: EvidenceBoardReceiptPayload,
  signature: z.string().min(1),
  keyLabel: z.string().min(1),
  publicKey: z.string().min(1),
});
export type LabBoardReceiptWire = z.infer<typeof LabBoardReceiptWireSchema>;

/** Projects a stored receipt reference onto its wire shape. */
export function boardReceiptWire(ref: EvidenceBoardReceiptRefDocument): LabBoardReceiptWire {
  return {
    payload: ref.payload,
    signature: ref.signature,
    keyLabel: ref.keyLabel,
    publicKey: ref.publicKeyPem,
  };
}

export type BoardReceiptVerification =
  | { readonly state: "unreceipted" }
  | { readonly state: "verified"; readonly keyLabel: string; readonly payloadDigest: string }
  | {
      readonly state: "invalid";
      readonly reason: "malformed" | "payload_mismatch" | "signature_invalid" | "key_mismatch";
    };

/**
 * Pure verification of a stored board's receipt. Recomputes the payload
 * from the board record + stored pack + corpus and checks, in order:
 * receipt shape, trusted-key match (when a trusted public key is given),
 * payload equality/digest binding, then the Ed25519 signature. A board
 * with no receipt (legacy, pre-PR5) returns `{state:"unreceipted"}` —
 * never a fabricated pass. Any tampered signed field (claim, span digest,
 * stance, grade, gap, question, identity field) fails closed.
 */
export function verifyBoardReceipt(
  stored: StoredEvidenceBoard,
  corpus: readonly LabCorpusEntry[],
  trustedPublicKeyPem?: string,
): BoardReceiptVerification {
  const board: EvidenceBoardRecordV1 = stored.board;
  if (board.receipt === undefined) return { state: "unreceipted" };
  const parsedRef = EvidenceBoardReceiptRef.safeParse(board.receipt);
  if (!parsedRef.success) return { state: "invalid", reason: "malformed" };
  const ref = parsedRef.data;
  if (stored.pack === undefined) return { state: "invalid", reason: "malformed" };
  if (trustedPublicKeyPem !== undefined && trustedPublicKeyPem !== ref.publicKeyPem) {
    return { state: "invalid", reason: "key_mismatch" };
  }
  let recomputed: EvidenceBoardReceiptPayloadDocument;
  try {
    recomputed = buildBoardReceiptPayload({
      boardId: board.boardId,
      briefId: board.briefId,
      briefDigest: board.briefDigest,
      organizationId: board.organizationId,
      releasedAt: board.createdAt,
      // The requester role exists only inside the signed payload; using the
      // stored value here is safe because the recomputed payload is then
      // digest-compared against both the stored payload and payloadDigest.
      requesterRole: ref.payload.requesterRole,
      pack: stored.pack,
      corpus,
    });
  } catch {
    return { state: "invalid", reason: "malformed" };
  }
  if (
    canonicalDigest(recomputed) !== ref.payloadDigest ||
    canonicalDigest(ref.payload) !== ref.payloadDigest ||
    canonicalDigest(recomputed) !== canonicalDigest(ref.payload)
  ) {
    return { state: "invalid", reason: "payload_mismatch" };
  }
  if (!verifyBoardReceiptSignature(ref.payloadDigest, ref.signature, ref.publicKeyPem)) {
    return { state: "invalid", reason: "signature_invalid" };
  }
  return { state: "verified", keyLabel: ref.keyLabel, payloadDigest: ref.payloadDigest };
}
