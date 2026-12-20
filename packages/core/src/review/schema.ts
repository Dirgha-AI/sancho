import { z } from "zod";
import { NonEmpty } from "../case/primitives.js";
import { CoreValidationError } from "../errors.js";
import { normaliseLanguageTag } from "../language/tags.js";
import { canonicalJson, sha256Hex } from "./hash.js";

/** The four clinical content pack kinds that require native-speaker clinician sign-off. */
export const ContentPackKind = z.enum(["red_flags", "consent", "medicine", "tts"]);
export type ContentPackKind = z.infer<typeof ContentPackKind>;

/** Roles allowed to sign off clinical content. A native-speaker clinician covers both language and clinical review. */
export const ReviewerRole = z.enum(["clinician", "native_speaker_clinician"]);
export type ReviewerRole = z.infer<typeof ReviewerRole>;

/** Only `approved` enables a pack for matching or display; the other decisions keep it fail-closed. */
export const ReviewDecision = z.enum(["approved", "changes_requested", "rejected"]);
export type ReviewDecision = z.infer<typeof ReviewDecision>;

const CanonicalTag = NonEmpty.refine((tag) => normaliseLanguageTag(tag) === tag, "must be canonical");
const Hex64 = z.string().regex(/^[0-9a-f]{64}$/, "must be a 32-byte lowercase hex digest");
const DateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "must be a real calendar date");

/** Signature envelope over the canonical JSON of the review record without `signature`. */
export const ReviewSignature = z.strictObject({
  algorithm: z.literal("Ed25519"),
  keyId: NonEmpty,
  publicKeyPem: NonEmpty,
  signatureHex: z.string().regex(/^[0-9a-f]{128}$/, "must be a 64-byte lowercase hex Ed25519 signature"),
});
export type ReviewSignature = z.infer<typeof ReviewSignature>;

const reviewFields = {
  schemaVersion: z.literal(1),
  id: NonEmpty,
  packId: NonEmpty,
  packKind: ContentPackKind,
  locale: CanonicalTag,
  packHash: Hex64,
  reviewer: z.strictObject({
    id: NonEmpty,
    role: ReviewerRole,
  }),
  reviewedOn: DateOnly,
  decision: ReviewDecision,
  notes: z.string().max(2000).optional(),
} as const;

export const ClinicianReviewDraftSchema = z.strictObject(reviewFields);
export type ClinicianReviewDraft = z.infer<typeof ClinicianReviewDraftSchema>;

/**
 * A clinician sign-off record for one pack, one locale and one exact content hash.
 * The signature fields are required on every record, including non-approval decisions.
 */
export const ClinicianReviewRecordSchema = z.strictObject({
  ...reviewFields,
  signature: ReviewSignature,
});
export type ClinicianReviewRecord = z.infer<typeof ClinicianReviewRecordSchema>;

/** Validates an untrusted review record. Throws `CoreValidationError` with a fixed, value-free message. */
export function loadClinicianReviewRecord(raw: unknown): ClinicianReviewRecord {
  const parsed = ClinicianReviewRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CoreValidationError("Clinician review record");
  }
  return parsed.data;
}

/** The exact bytes an Ed25519 signature covers: canonical JSON of the record without its signature. */
export function reviewRecordSigningPayload(record: ClinicianReviewDraft | ClinicianReviewRecord): string {
  const { signature: _signature, ...unsigned } = record as ClinicianReviewRecord;
  return canonicalJson(unsigned);
}

/** SHA-256 digest of the canonical content of any clinical pack (red flags, consent, medicine, TTS). */
export function contentPackDigest(pack: unknown): string {
  return sha256Hex(canonicalJson(pack));
}
