import { normaliseLanguageTag } from "../language/tags.js";
import type { RedFlagPack } from "../redflags/pack.js";
import { contentPackDigest, ClinicianReviewRecordSchema, type ClinicianReviewRecord } from "./schema.js";

/** Stable pack id for the bundled red-flag pack. */
export const BUNDLED_RED_FLAG_PACK_ID = "sancho.redflags.bundled" as const;

/** SHA-256 digest of the canonical red-flag pack content. */
export function redFlagPackDigest(pack: RedFlagPack): string {
  return contentPackDigest(pack);
}

export type ReviewGateStatus = "approved" | "pending" | "rejected" | "stale" | "invalid";

export interface ReviewTarget {
  readonly packKind: ClinicianReviewRecord["packKind"];
  readonly packId: string;
  readonly locale: string;
  readonly packHash: string;
}

export interface ReviewStateResult {
  readonly status: ReviewGateStatus;
  /** Id of the deciding record when one was valid and signature-verified. */
  readonly recordId?: string;
}

/** Verifies the Ed25519 signature over a review record. Must fail closed (`false`) on any error. */
export type ReviewSignatureVerifier = (record: ClinicianReviewRecord) => boolean;

function rejectAll(): false {
  return false;
}

/**
 * Resolves the persisted review state for one exact pack content hash.
 *
 * Fail-closed rules:
 * - a record only counts when it parses, matches kind + pack id + locale, has a valid
 *   signature and matches the exact content hash;
 * - the latest matching signed record wins (by `reviewedOn`, then append order);
 * - `approved` enables the pack; `rejected` / `changes_requested` keep it disabled;
 * - a signed record for different content makes the target `stale`;
 * - no record is `pending`; records that fail parse/signature are `invalid`.
 */
export function resolveReviewState(
  records: readonly unknown[],
  target: ReviewTarget,
  verifySignature: ReviewSignatureVerifier = rejectAll,
): ReviewStateResult {
  const locale = normaliseLanguageTag(target.locale);
  let best: ClinicianReviewRecord | undefined;
  let stale = false;
  let invalid = false;

  for (const raw of records) {
    const parsed = ClinicianReviewRecordSchema.safeParse(raw);
    if (!parsed.success) {
      invalid = true;
      continue;
    }
    const record = parsed.data;
    if (record.packKind !== target.packKind || record.packId !== target.packId || record.locale !== locale) {
      continue;
    }
    let verified = false;
    try {
      verified = verifySignature(record) === true;
    } catch {
      verified = false;
    }
    if (!verified) {
      invalid = true;
      continue;
    }
    if (record.packHash !== target.packHash) {
      stale = true;
      continue;
    }
    if (best === undefined || record.reviewedOn >= best.reviewedOn) {
      best = record;
    }
  }

  if (best !== undefined) {
    return {
      status: best.decision === "approved" ? "approved" : "rejected",
      recordId: best.id,
    };
  }
  if (stale) return { status: "stale" };
  if (invalid) return { status: "invalid" };
  return { status: "pending" };
}

/** Generic gate for consent / medicine / TTS / red-flag packs: approved only after a valid sign-off. */
export function packReviewState(
  kind: ClinicianReviewRecordKind,
  packId: string,
  locale: string,
  packHash: string,
  records: readonly unknown[],
  verifySignature: ReviewSignatureVerifier,
): ReviewStateResult {
  return resolveReviewState(records, { packKind: kind, packId, locale, packHash }, verifySignature);
}

type ClinicianReviewRecordKind = ClinicianReviewRecord["packKind"];

export interface RedFlagReviewOptions {
  /** Pack id used in review records. Defaults to the bundled pack id. */
  readonly packId?: string;
  /** Signature verifier; omitted means no signature can verify, so every locale stays fail-closed. */
  readonly verifySignature?: ReviewSignatureVerifier;
}

/**
 * Returns the canonical locales whose red-flag content has an approved, signature-verified
 * review record matching the pack id and the exact current pack digest. Any locale without
 * such a record is absent from the list, so phrase matching and `negative_by_explicit_answer`
 * remain disabled for it.
 */
export function reviewedRedFlagLocales(
  pack: RedFlagPack,
  records: readonly unknown[],
  options: RedFlagReviewOptions = {},
): string[] {
  const packId = options.packId ?? BUNDLED_RED_FLAG_PACK_ID;
  const verify = options.verifySignature ?? rejectAll;
  const packHash = redFlagPackDigest(pack);
  const approved: string[] = [];
  for (const list of pack.phrases) {
    const state = resolveReviewState(
      records,
      { packKind: "red_flags", packId, locale: list.language, packHash },
      verify,
    );
    const allQuestionsPresent = pack.questions.every((question) => question.text[list.language] !== undefined);
    if (state.status === "approved" && allQuestionsPresent) {
      approved.push(list.language);
    }
  }
  return approved;
}

/** Whether one locale's red-flag pack is enabled: approved sign-off matching content hash, else machine draft. */
export function redFlagPackReviewForLocale(
  pack: RedFlagPack,
  locale: string,
  records: readonly unknown[],
  options: RedFlagReviewOptions = {},
): "reviewed" | "machine_draft" {
  const canonical = normaliseLanguageTag(locale);
  return reviewedRedFlagLocales(pack, records, options).includes(canonical) ? "reviewed" : "machine_draft";
}
