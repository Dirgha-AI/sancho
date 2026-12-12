/**
 * Optional signed evidence pack for one RELEASED Lab brief (PR3).
 *
 * Choice of signing path (documented because the receipts-v2 core subset was
 * deferred in PR0 — `packages/core/src/evidence` is types-only and there is no
 * `receipts/` module in this tree): this module implements the minimal
 * signing path the pack needs, following the public governance receipt
 * patterns already in this repo and the private evidence-pack wire scheme:
 *
 * - Canonical JSON: `@sancho/governance` `canonicalise` (sorted keys,
 *   `undefined` members dropped). Bodies here are zod-parsed before hashing,
 *   so no `undefined` members survive. This is deliberately NOT the RFC 8785
 *   canonicaliser of the deferred receipts-v2 core; when that core lands, the
 *   manifest digest must be recomputed under it and packs rebuilt.
 * - Digest: SHA-256 over the canonical JSON of the manifest payload
 *   (`manifestPayload` from core evidence types). Governance's BLAKE3
 *   `digestOf` is not used: the pack schema names its digest `sha256`.
 * - Signature: Ed25519 via `node:crypto`, over the domain-separated bytes
 *   `sancho.evidence-pack.v1\0` + ASCII manifest hex (the private pack
 *   scheme), encoded base64url to match the core `EvidenceSignature` schema.
 *   `key_id` is `ed25519:` + SHA-256 of the SPKI DER of the public key.
 *
 * A pack exists only for `released` briefs: withheld and consent-denied
 * briefs never get one, and building one for a non-released brief throws.
 * The pack's receipt summary is an honest empty chain (genesis head, count
 * 0): there is no ActionReceiptV2 chain in this tree yet, and none is
 * fabricated. A signature proves the pack was not altered after signing;
 * it never proves the underlying claims are correct.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { canonicalise, type SigningKeyPair } from "@sancho/governance";
import {
  EVIDENCE_PACK_VERSION,
  EvidencePackBody,
  SanchoEvidencePackV1,
  manifestPayload,
  type EvidenceClaim,
  type EvidencePackBody as EvidencePackBodyDocument,
  type SanchoEvidencePackV1 as SanchoEvidencePackV1Document,
} from "@sancho/core";
import type { LabCorpusEntry } from "./corpus.js";
import { LAB_CONSENT_SCOPE, LAB_DISCLAIMER, type LabClaimGrade, type ResearchBriefV1 } from "./service.js";

/** Domain separator prepended to the manifest digest before signing (private pack scheme). */
export const LAB_EVIDENCE_SIGNING_DOMAIN = "sancho.evidence-pack.v1\x00" as const;

/** Chain head of an empty receipt chain: 32 zero bytes, hex encoded. */
export const LAB_PACK_GENESIS_CHAIN_HEAD: string = "0".repeat(64);

const HEX_64 = /^[0-9a-f]{64}$/;

/** Typed refusal. Messages name checks only, never pack content. */
export class LabEvidencePackError extends Error {
  readonly code: "brief_not_released" | "consent_digest_invalid" | "unresolved_citation" | "invalid_pack_input";
  constructor(code: LabEvidencePackError["code"]) {
    super(`lab evidence pack refused: ${code}`);
    this.name = "LabEvidencePackError";
    this.code = code;
  }
}

/** SHA-256 hex of a string or bytes. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** SHA-256 hex over the canonical JSON of a value (governance canonical form). */
export function canonicalDigest(value: unknown): string {
  return sha256Hex(canonicalise(value));
}

/** Manifest digest of a pack body: SHA-256 over its canonical JSON. */
export function computeLabManifestSha256(body: EvidencePackBodyDocument): string {
  return canonicalDigest(body);
}

/** Recomputes a stored pack's manifest digest from its signed payload. */
export function packManifestDigest(pack: SanchoEvidencePackV1Document): string {
  return computeLabManifestSha256(manifestPayload(pack));
}

/** Stable key id for an Ed25519 public key PEM: `ed25519:` + SHA-256 of its SPKI DER. */
export function keyIdForPublicKeyPem(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return `ed25519:${sha256Hex(der)}`;
}

/** The exact bytes an evidence-pack signature commits to: domain separator plus ASCII hex digest. */
export function labEvidenceSigningBytes(manifestSha256: string): Buffer {
  return Buffer.from(`${LAB_EVIDENCE_SIGNING_DOMAIN}${manifestSha256}`, "utf8");
}

/**
 * Author confidence estimate per grade, kept apart from the grade itself
 * (the pack schema holds both). This is the service's long-standing mapping,
 * not a measured probability.
 */
export function confidenceForLabGrade(grade: LabClaimGrade): number {
  switch (grade) {
    case "A":
      return 0.9;
    case "B":
      return 0.75;
    case "C":
      return 0.6;
    case "model_synthesis":
      return 0.3;
  }
}

export interface BuildLabEvidencePackInput {
  /** A brief returned by the engine. Must be `released`. */
  readonly brief: ResearchBriefV1;
  /** Corpus citation ids on the brief resolve against. */
  readonly corpus: readonly LabCorpusEntry[];
  /** Stored case id. Server-side pack field only; never projected on the brief response. */
  readonly caseId: string;
  /** Tenant organisation id the brief was produced under. */
  readonly tenantId: string;
  /** SHA-256 hex digest of the consent edge/record the pack relies on. */
  readonly consentDigest: string;
  /** Consent scope recorded in the pack. Defaults to `research_personal`. */
  readonly consentScope?: string;
  /** ISO instant the pack was created at (the evaluation instant). */
  readonly at: string;
  /** Ed25519 key pair that signs the pack. */
  readonly keyPair: SigningKeyPair;
  /** Defaults to `lab-pack-<briefId>`. */
  readonly packId?: string;
}

/**
 * Builds and signs the evidence pack for a released brief. Throws
 * {@link LabEvidencePackError} (fail closed) for a non-released brief, a
 * malformed consent digest, or a citation id that does not resolve against
 * the corpus — an unresolved citation is never invented into a source.
 */
export function buildLabEvidencePack(input: BuildLabEvidencePackInput): SanchoEvidencePackV1Document {
  const { brief } = input;
  if (brief.status !== "released") throw new LabEvidencePackError("brief_not_released");
  if (!HEX_64.test(input.consentDigest)) throw new LabEvidencePackError("consent_digest_invalid");

  const corpusById = new Map(input.corpus.map((entry) => [entry.id, entry] as const));
  const claims: EvidenceClaim[] = brief.claims.map((claim) => {
    if (claim.grade === "model_synthesis") {
      return {
        claim_id: claim.id,
        text: claim.claim,
        grade: "U" as const,
        confidence: confidenceForLabGrade(claim.grade),
        sources: [
          {
            source_id: "model-synthesis",
            kind: "model_synthesis" as const,
            citation: "Model synthesis — no external source",
            retrieved_at: input.at,
          },
        ],
        counterexamples: [...claim.counterexamples],
        status: claim.status,
      };
    }
    const sources = claim.citations.map((citation) => {
      const entry = corpusById.get(citation);
      if (entry === undefined) throw new LabEvidencePackError("unresolved_citation");
      return {
        source_id: entry.id,
        kind: entry.kind,
        citation: entry.citation,
        quote_span: {
          start: 0,
          end: entry.claimText.length,
          text_digest: sha256Hex(entry.claimText),
        },
        retrieved_at: input.at,
      };
    });
    return {
      claim_id: claim.id,
      text: claim.claim,
      grade: claim.grade,
      confidence: confidenceForLabGrade(claim.grade),
      sources,
      counterexamples: [...claim.counterexamples],
      status: claim.status,
    };
  });

  const candidate = {
    pack_id: input.packId ?? `lab-pack-${brief.briefId}`,
    version: EVIDENCE_PACK_VERSION,
    created_at: input.at,
    case_id: input.caseId,
    tenant_id: input.tenantId,
    subject_ref: brief.caseRef,
    consent: {
      scope: input.consentScope ?? LAB_CONSENT_SCOPE,
      consent_digest: input.consentDigest,
      withdrawn_at: null,
    },
    receipts: {
      chain_head: LAB_PACK_GENESIS_CHAIN_HEAD,
      count: 0,
      receipt_digests: [],
    },
    claims,
    artifacts: [],
    limitations: [
      LAB_DISCLAIMER,
      "Synthetic corpus only: entries are fictional and must not be cited as real literature.",
      "Model-synthesis claims carry no external source and require clinician verification.",
      "A signature on this pack proves the pack was not altered after signing; it does not prove the claims are correct.",
    ],
    model_registry: [
      {
        model_id: "sancho-lab-synthetic",
        provider: "sancho-lab",
        version: "v1",
        purpose: "research brief synthesis over the synthetic corpus",
      },
    ],
    verifier: { name: "sancho-lab", version: "1.0.0" },
  };

  const body = EvidencePackBody.safeParse(candidate);
  if (!body.success) throw new LabEvidencePackError("invalid_pack_input");

  const manifestSha256 = computeLabManifestSha256(body.data);
  let signature: { alg: "ed25519"; key_id: string; sig: string };
  try {
    const privateKey = createPrivateKey(input.keyPair.privateKeyPem);
    signature = {
      alg: "ed25519",
      key_id: keyIdForPublicKeyPem(input.keyPair.publicKeyPem),
      sig: sign(null, labEvidenceSigningBytes(manifestSha256), privateKey).toString("base64url"),
    };
  } catch {
    throw new LabEvidencePackError("invalid_pack_input");
  }
  const pack = SanchoEvidencePackV1.safeParse({ ...body.data, manifest_sha256: manifestSha256, signature });
  if (!pack.success) throw new LabEvidencePackError("invalid_pack_input");
  return pack.data;
}

export interface LabEvidencePackCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface LabEvidencePackVerification {
  readonly valid: boolean;
  readonly checks: readonly LabEvidencePackCheck[];
  readonly errors: readonly string[];
}

/**
 * Verifies a pack offline: schema, manifest digest, Ed25519 signature and
 * key id under the supplied public key, consent not withdrawn, limitations
 * present, receipt-summary consistency, and the model-only rule (a claim
 * presented as supported or graded A/B must carry a non-model source).
 * Never throws for malformed input.
 */
export function verifyLabEvidencePack(
  input: unknown,
  publicKeyPem: string,
): LabEvidencePackVerification {
  const checks: LabEvidencePackCheck[] = [];
  const errors: string[] = [];
  const record = (check: LabEvidencePackCheck): void => {
    checks.push(check);
    if (!check.ok) errors.push(check.detail === undefined ? check.name : `${check.name}: ${check.detail}`);
  };

  const parsed = SanchoEvidencePackV1.safeParse(input);
  if (!parsed.success) {
    record({ name: "schema", ok: false, detail: "pack does not match the evidence pack schema" });
    return { valid: false, checks, errors };
  }
  record({ name: "schema", ok: true });
  const pack = parsed.data;

  const recomputed = packManifestDigest(pack);
  record({
    name: "manifest_sha256",
    ok: recomputed === pack.manifest_sha256,
    ...(recomputed === pack.manifest_sha256 ? {} : { detail: "recorded manifest digest does not match the payload" }),
  });

  let signatureOk = false;
  let keyIdOk = false;
  try {
    keyIdOk = pack.signature.key_id === keyIdForPublicKeyPem(publicKeyPem);
    const sigBytes = Buffer.from(pack.signature.sig, "base64url");
    signatureOk =
      sigBytes.length === 64 &&
      verify(null, labEvidenceSigningBytes(pack.manifest_sha256), createPublicKey(publicKeyPem), sigBytes);
  } catch {
    signatureOk = false;
    keyIdOk = false;
  }
  record({
    name: "signature",
    ok: signatureOk,
    ...(signatureOk ? {} : { detail: "Ed25519 signature does not verify under the supplied public key" }),
  });
  record({
    name: "key_id",
    ok: keyIdOk,
    ...(keyIdOk ? {} : { detail: "signature key_id does not name the supplied public key" }),
  });

  record({
    name: "consent",
    ok: pack.consent.withdrawn_at === null,
    ...(pack.consent.withdrawn_at === null ? {} : { detail: "consent was withdrawn" }),
  });
  record({
    name: "limitations",
    ok: pack.limitations.length > 0,
    ...(pack.limitations.length > 0 ? {} : { detail: "at least one limitation is required" }),
  });

  const lastDigest = pack.receipts.receipt_digests.at(-1);
  const expectedHead = lastDigest ?? LAB_PACK_GENESIS_CHAIN_HEAD;
  record({
    name: "receipts_chain",
    ok: pack.receipts.chain_head === expectedHead,
    ...(pack.receipts.chain_head === expectedHead
      ? {}
      : { detail: "chain head does not match the recorded receipt digests" }),
  });

  const offenders = pack.claims
    .filter((claim) => claim.status === "supported" || claim.grade === "A" || claim.grade === "B")
    .filter((claim) => claim.sources.every((source) => source.kind === "model_synthesis"))
    .map((claim) => claim.claim_id);
  record({
    name: "model_only_evidence",
    ok: offenders.length === 0,
    ...(offenders.length === 0
      ? {}
      : { detail: "claims present model-only or unsourced evidence as a clinical fact" }),
  });

  return { valid: errors.length === 0, checks, errors };
}
