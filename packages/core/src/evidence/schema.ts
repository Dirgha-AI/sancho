/**
 * Sancho Evidence Pack v1 types: the signed envelope that makes one case's receipts, claims and
 * artifacts verifiable offline.
 *
 * This subset defines the wire types only. The manifest digest commits to every field except
 * `manifest_sha256` and `signature` (see `manifestPayload`); computing that digest, building a
 * pack and verifying one land with the action-receipt primitives they depend on, and are
 * deferred rather than stubbed here. The digest and signature shapes below are the same wire
 * shapes those primitives use, so packs built later validate against these schemas unchanged.
 */
import { z } from "zod";
import { IsoInstant, NonEmpty } from "../case/primitives.js";

/** Lowercase SHA-256 digest, hex encoded. Every digest field in a pack uses this form. */
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, "must be a lowercase SHA-256 hex digest");

/** Base64url of a 64-byte Ed25519 signature, without padding. */
const Ed25519Signature = z
  .string()
  .regex(/^[A-Za-z0-9_-]{86}$/, "must be an unpadded base64url Ed25519 signature");

/** Version tag carried by every evidence pack. It names the wire format, not the package version. */
export const EVIDENCE_PACK_VERSION = "sancho.evidence-pack.v1" as const;
export type EvidencePackVersion = typeof EVIDENCE_PACK_VERSION;

/**
 * A pseudonymous subject reference: `subject:` followed by the lowercase hex of an
 * HMAC-SHA-256 over the subject identifier under a secret salt. The identifier itself never
 * enters the pack; `subjectRefFor` in subject-ref.ts produces this form.
 */
export const SubjectRef = z
  .string()
  .regex(/^subject:[0-9a-f]{64}$/, "must be a pseudonymous subject reference (subject:<hmac-sha256 hex>)");
export type SubjectRef = z.infer<typeof SubjectRef>;

/** A relative POSIX path inside the pack directory. Absolute paths and `..` are rejected. */
export const ArtifactPath = z.string().min(1).refine((value) => {
  const segments = value.split("/");
  return (
    !value.startsWith("/") &&
    !/^[A-Za-z]:/.test(value) &&
    !value.includes("\\") &&
    !value.includes("\u0000") &&
    segments.every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}, "must be a relative POSIX path without empty, dot or parent segments");
export type ArtifactPath = z.infer<typeof ArtifactPath>;

/** Where a quoted passage sits in its source and a digest of the quoted text. */
export const QuoteSpan = z
  .strictObject({
    start: z.int().min(0),
    end: z.int().min(0),
    text_digest: Sha256Hex,
  })
  .refine((span) => span.start <= span.end, { message: "quote span start must not be after end", path: ["end"] });
export type QuoteSpan = z.infer<typeof QuoteSpan>;

/** What kind of evidence a source is. `model_synthesis` is the only kind without an external origin. */
export const EvidenceSourceKind = z.enum(["guideline", "trial", "paper", "genetic", "record", "model_synthesis"]);
export type EvidenceSourceKind = z.infer<typeof EvidenceSourceKind>;

/** One cited source behind a claim. `citation` is the human-readable locator. */
export const EvidenceSource = z.strictObject({
  source_id: NonEmpty,
  kind: EvidenceSourceKind,
  citation: NonEmpty,
  quote_span: QuoteSpan.optional(),
  retrieved_at: IsoInstant,
});
export type EvidenceSource = z.infer<typeof EvidenceSource>;

/** Strength of the evidence behind a claim: A strongest, U unknown. */
export const EvidenceGrade = z.enum(["A", "B", "C", "D", "U"]);
export type EvidenceGrade = z.infer<typeof EvidenceGrade>;

/** What the pack asserts about a claim after weighing its sources. */
export const ClaimStatus = z.enum(["supported", "refuted", "uncertain", "needs_clinician"]);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

/**
 * One claim with its graded sources. `confidence` is the author's 0..1 estimate, kept apart
 * from `grade`, which describes the evidence rather than the belief.
 */
export const EvidenceClaim = z.strictObject({
  claim_id: NonEmpty,
  text: NonEmpty,
  grade: EvidenceGrade,
  confidence: z.number().min(0).max(1),
  sources: z.array(EvidenceSource),
  counterexamples: z.array(NonEmpty),
  status: ClaimStatus,
});
export type EvidenceClaim = z.infer<typeof EvidenceClaim>;

/** Consent under which the pack was assembled. `withdrawn_at` non-null means it may not be used. */
export const EvidenceConsent = z.strictObject({
  scope: NonEmpty,
  consent_digest: Sha256Hex,
  withdrawn_at: IsoInstant.nullable(),
});
export type EvidenceConsent = z.infer<typeof EvidenceConsent>;

/**
 * The receipt chain this pack covers, summarised. `receipt_digests` are the receipts' own
 * `hash` values in chain order, and `chain_head` is the last one (the genesis sentinel when
 * the chain is empty).
 */
export const EvidenceReceipts = z
  .strictObject({
    chain_head: Sha256Hex,
    count: z.int().min(0),
    receipt_digests: z.array(Sha256Hex),
  })
  .superRefine((receipts, context) => {
    if (receipts.count !== receipts.receipt_digests.length) {
      context.addIssue({
        code: "custom",
        message: "count must equal the number of receipt digests",
        path: ["count"],
      });
    }
  });
export type EvidenceReceipts = z.infer<typeof EvidenceReceipts>;

/** A model that helped produce the pack, recorded so a reader can audit what was used. */
export const ModelRegistryEntry = z.strictObject({
  model_id: NonEmpty,
  provider: NonEmpty,
  version: NonEmpty,
  purpose: NonEmpty.optional(),
});
export type ModelRegistryEntry = z.infer<typeof ModelRegistryEntry>;

/** Name and version of the tool that assembled the pack. */
export const EvidenceVerifierInfo = z.strictObject({
  name: NonEmpty,
  version: NonEmpty,
});
export type EvidenceVerifierInfo = z.infer<typeof EvidenceVerifierInfo>;

/** The signature over the manifest hash. `key_id` names the key that produced `sig`. */
export const EvidenceSignature = z.strictObject({
  alg: z.literal("ed25519"),
  key_id: NonEmpty,
  sig: Ed25519Signature,
});
export type EvidenceSignature = z.infer<typeof EvidenceSignature>;

/** One file committed to by the pack. `sha256` and `bytes` are recomputed from the file by the verifier. */
export const EvidenceArtifact = z.strictObject({
  path: ArtifactPath,
  media_type: NonEmpty,
  sha256: Sha256Hex,
  bytes: z.int().min(0),
});
export type EvidenceArtifact = z.infer<typeof EvidenceArtifact>;

const EvidencePackFields = {
  pack_id: NonEmpty,
  version: z.literal(EVIDENCE_PACK_VERSION),
  created_at: IsoInstant,
  case_id: NonEmpty,
  tenant_id: NonEmpty,
  subject_ref: SubjectRef,
  consent: EvidenceConsent,
  receipts: EvidenceReceipts,
  claims: z.array(EvidenceClaim),
  artifacts: z.array(EvidenceArtifact),
  limitations: z.array(NonEmpty),
  model_registry: z.array(ModelRegistryEntry),
  verifier: EvidenceVerifierInfo,
};

/** The signed fields: everything the manifest commits to. */
export const EvidencePackBody = z.strictObject(EvidencePackFields);
export type EvidencePackBody = z.infer<typeof EvidencePackBody>;

/**
 * A complete evidence pack. Artifact paths and claim ids are unique, so a verifier can key
 * files and claims by them without ambiguity.
 */
export const SanchoEvidencePackV1 = EvidencePackBody.extend({
  manifest_sha256: Sha256Hex,
  signature: EvidenceSignature,
}).superRefine((pack, context) => {
  const artifactPaths = new Set<string>();
  pack.artifacts.forEach((artifact, index) => {
    if (artifactPaths.has(artifact.path)) {
      context.addIssue({ code: "custom", message: "duplicate artifact path", path: ["artifacts", index, "path"] });
    }
    artifactPaths.add(artifact.path);
  });
  const claimIds = new Set<string>();
  pack.claims.forEach((claim, index) => {
    if (claimIds.has(claim.claim_id)) {
      context.addIssue({ code: "custom", message: "duplicate claim id", path: ["claims", index, "claim_id"] });
    }
    claimIds.add(claim.claim_id);
  });
});
export type SanchoEvidencePackV1 = z.infer<typeof SanchoEvidencePackV1>;

/** Contract alias, following the repository's `<Name>Schema` convention. */
export const SanchoEvidencePackV1Schema = SanchoEvidencePackV1;

/** The bytes the manifest commits to: everything except the manifest hash and its signature. */
export function manifestPayload(pack: SanchoEvidencePackV1): EvidencePackBody {
  const { manifest_sha256: _manifest, signature: _signature, ...body } = pack;
  return body;
}

// Deferred with the action-receipt primitives: the manifest-digest helper (SHA-256 over the
// RFC 8785 canonical JSON of the manifest payload) is intentionally not defined in this
// types-only subset, so no caller can mistake a locally recomputed digest for a verified one.
