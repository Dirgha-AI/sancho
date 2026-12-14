import { ApiError } from "../errors.js";
import { CmekManager, type CmekEnvelope } from "./cmek-manager.js";

/**
 * AAD-bound payload codec over `CmekManager` (X16): every value is
 * envelope-encrypted with AES-256-GCM and bound to its tenant + case, so
 * a ciphertext lifted into another tenant's (or case's) row refuses to
 * decrypt. The stored form is a JSON string carrying the envelope plus
 * the organisation/case it was bound to (identifiers, not clinical
 * content); decryption additionally requires the caller to present the
 * same tenant + case, and the GCM additional authenticated data is
 * derived from that presented context — editing the stored identifiers
 * to match a victim context therefore still fails the GCM tag check.
 *
 * This is the codec shape the ops drills (`scripts/ops/seed-synthetic.mjs`,
 * `verify-synthetic.mjs`) already construct:
 * `new PhiCodec(new CmekManager(kms), kms.keyId)`, then
 * `codec.encrypt(record, { organizationId, caseId })`.
 *
 * Honest scope: the codec is wired for embedders and drills. The built-in
 * case stores do not yet route `record_json` through it (store-level
 * encryption wiring remains a follow-up), so this module alone does not
 * claim at-rest encryption for stored cases.
 */

export interface PhiCodecContext {
  readonly organizationId: string;
  readonly caseId: string;
}

const CODEC_VERSION = 1;

/** Deterministic, ambiguity-free AAD bytes for one tenant + case binding. */
export function phiAadFor(context: PhiCodecContext): Buffer {
  return Buffer.from(
    JSON.stringify(["sancho-phi-v1", context.organizationId, context.caseId]),
    "utf8",
  );
}

interface StoredPhiPayload {
  readonly v: typeof CODEC_VERSION;
  readonly organizationId: string;
  readonly caseId: string;
  readonly envelope: CmekEnvelope;
}

function requireContext(context: PhiCodecContext): PhiCodecContext {
  const organizationId = context.organizationId?.trim() ?? "";
  const caseId = context.caseId?.trim() ?? "";
  if (organizationId.length === 0 || caseId.length === 0) {
    throw new ApiError("invalid_request");
  }
  return { organizationId, caseId };
}

function parseStored(stored: string): StoredPhiPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new ApiError("invalid_request");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new ApiError("invalid_request");
  }
  const candidate = parsed as Partial<StoredPhiPayload>;
  const envelope = candidate.envelope;
  if (
    candidate.v !== CODEC_VERSION ||
    typeof candidate.organizationId !== "string" ||
    typeof candidate.caseId !== "string" ||
    typeof envelope !== "object" ||
    envelope === null ||
    typeof envelope.keyId !== "string" ||
    typeof envelope.encryptedDataKey !== "string" ||
    typeof envelope.iv !== "string" ||
    typeof envelope.ciphertext !== "string" ||
    typeof envelope.tag !== "string" ||
    envelope.algorithm !== "AES-256-GCM"
  ) {
    throw new ApiError("invalid_request");
  }
  return {
    v: CODEC_VERSION,
    organizationId: candidate.organizationId,
    caseId: candidate.caseId,
    envelope,
  };
}

export class PhiCodec {
  constructor(
    private readonly manager: CmekManager,
    private readonly keyId: string,
  ) {
    if (keyId.trim().length === 0) {
      throw new ApiError("invalid_request");
    }
  }

  async encrypt(value: unknown, context: PhiCodecContext): Promise<string> {
    const bound = requireContext(context);
    const envelope = await this.manager.encrypt(this.keyId, JSON.stringify(value), {
      additionalAuthenticatedData: phiAadFor(bound),
    });
    const stored: StoredPhiPayload = {
      v: CODEC_VERSION,
      organizationId: bound.organizationId,
      caseId: bound.caseId,
      envelope,
    };
    return JSON.stringify(stored);
  }

  async decrypt<T>(stored: string, context: PhiCodecContext): Promise<T> {
    const bound = requireContext(context);
    const parsed = parseStored(stored);
    if (parsed.organizationId !== bound.organizationId || parsed.caseId !== bound.caseId) {
      // Cross-tenant / cross-case presentation refuses before any unwrap.
      throw new ApiError("tenant_access_denied");
    }
    const plaintext = await this.manager.decrypt(parsed.envelope, {
      additionalAuthenticatedData: phiAadFor(bound),
    });
    try {
      return JSON.parse(plaintext.toString("utf8")) as T;
    } catch {
      throw new ApiError("invalid_request");
    }
  }

  /** Re-wrap one stored payload under a new key, keeping the same tenant + case binding. */
  async rotate(stored: string, context: PhiCodecContext, newKeyId: string): Promise<string> {
    const bound = requireContext(context);
    const parsed = parseStored(stored);
    if (parsed.organizationId !== bound.organizationId || parsed.caseId !== bound.caseId) {
      throw new ApiError("tenant_access_denied");
    }
    const envelope = await this.manager.rotate(parsed.envelope, newKeyId, {
      additionalAuthenticatedData: phiAadFor(bound),
    });
    const rotated: StoredPhiPayload = {
      v: CODEC_VERSION,
      organizationId: bound.organizationId,
      caseId: bound.caseId,
      envelope,
    };
    return JSON.stringify(rotated);
  }
}
