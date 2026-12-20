import { z } from "zod";
import { AbdmValidationError } from "./abdm-adapter.js";
import { canonicalJson, sha256Hex } from "./digest.js";

/**
 * Consent state machine for the ABDM M2 adapter.
 *
 * A consent artifact is the patient's answer (grant/deny) with an expiry and a
 * recorded signature. The machine derives one of four states - granted,
 * denied, expired, revoked - and every access check fails closed: denied,
 * expired and revoked artifacts (and a grant whose expiry instant has passed)
 * deny access with a stable reason. Withdrawal is permanent: a revoked state
 * denies even when the caller supplies an earlier clock, because the caller
 * controls that clock.
 */

const IsoInstantString = z
  .string()
  .min(1)
  .refine((value) => Number.isFinite(Date.parse(value)), { message: "must be an ISO instant" });

/** One recorded consent artifact. Every field is synthetic in tests; none is logged. */
export const AbdmConsentArtifact = z
  .strictObject({
    consentId: z.string().min(1),
    status: z.enum(["GRANTED", "DENIED", "EXPIRED", "REVOKED"]),
    grantedAt: IsoInstantString.optional(),
    expiresAt: IsoInstantString,
    purpose: z.string().min(1),
    hiTypes: z.array(z.string().min(1)).min(1),
    patientReference: z.string().min(1),
    requester: z.string().min(1),
    hipId: z.string().min(1).optional(),
    hiuId: z.string().min(1).optional(),
    signature: z.string().min(1),
  })
  .superRefine((artifact, context) => {
    if (artifact.status === "GRANTED" && artifact.grantedAt === undefined) {
      context.addIssue({ code: "custom", path: ["grantedAt"], message: "is required for a GRANTED artifact" });
    }
    if (artifact.grantedAt !== undefined && Date.parse(artifact.expiresAt) <= Date.parse(artifact.grantedAt)) {
      context.addIssue({ code: "custom", path: ["expiresAt"], message: "must be after grantedAt" });
    }
  });
export type AbdmConsentArtifact = z.infer<typeof AbdmConsentArtifact>;

/** Digest pinned at grant time; a later artifact with a different digest is a conflict. */
export function consentArtifactDigest(artifact: AbdmConsentArtifact): string {
  return sha256Hex(canonicalJson(artifact));
}

export type AbdmConsentState =
  | { readonly status: "requested"; readonly consentId: string }
  | {
      readonly status: "granted";
      readonly consentId: string;
      readonly grantedAt: string;
      readonly expiresAt: string;
      readonly purpose: string;
      readonly hiTypes: readonly string[];
      readonly artifactDigest: string;
    }
  | { readonly status: "denied"; readonly consentId: string; readonly at: string }
  | { readonly status: "revoked"; readonly consentId: string; readonly at: string }
  | { readonly status: "expired"; readonly consentId: string; readonly at: string };

export type AbdmConsentStatus = AbdmConsentState["status"];

export type AbdmConsentArtifactReason =
  | "unparseable"
  | "invalid_timestamp"
  | "id_mismatch"
  | "digest_conflict"
  | "invalid_transition";

/** A consent artifact that cannot be applied. Carries a reason enum only. */
export class AbdmConsentArtifactError extends Error {
  readonly code = "abdm_consent_artifact_invalid" as const;
  constructor(readonly reason: AbdmConsentArtifactReason) {
    super(`ABDM consent artifact rejected (${reason})`);
    this.name = "AbdmConsentArtifactError";
  }
}

export type AbdmConsentDenialReason =
  | "not_granted"
  | "denied"
  | "expired"
  | "revoked"
  | "purpose_mismatch"
  | "hi_type_missing"
  | "artifact_mismatch"
  | "invalid_request";

/** Access denied. Carries a reason enum only, never a consent id or patient value. */
export class AbdmConsentError extends Error {
  readonly code = "abdm_consent_denied" as const;
  constructor(readonly reason: AbdmConsentDenialReason) {
    super(`ABDM consent denied (${reason})`);
    this.name = "AbdmConsentError";
  }
}

export type AbdmConsentDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: AbdmConsentDenialReason };

export interface AbdmConsentAccessRequest {
  readonly at: string;
  readonly purpose?: string;
  readonly hiType?: string;
}

function instantAt(value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new AbdmConsentArtifactError("invalid_timestamp");
  return parsed;
}

export function initialConsentState(consentId: string): AbdmConsentState {
  return { status: "requested", consentId };
}

/**
 * Applies one parsed artifact to a state. Terminal states are absorbing for
 * the same status; a conflicting artifact is rejected except that a DENIED
 * artifact always wins (deny never re-grants). A grant whose expiry has
 * already passed becomes `expired` immediately.
 */
export function applyConsentArtifact(
  state: AbdmConsentState,
  artifact: AbdmConsentArtifact,
  at: string,
): AbdmConsentState {
  const atMs = instantAt(at);
  if (artifact.consentId !== state.consentId) throw new AbdmConsentArtifactError("id_mismatch");
  const expiresMs = Date.parse(artifact.expiresAt);

  if (state.status === "granted") {
    switch (artifact.status) {
      case "GRANTED": {
        if (consentArtifactDigest(artifact) !== state.artifactDigest) {
          throw new AbdmConsentArtifactError("digest_conflict");
        }
        return atMs >= expiresMs ? { status: "expired", consentId: state.consentId, at } : state;
      }
      case "REVOKED":
        return { status: "revoked", consentId: state.consentId, at };
      case "EXPIRED":
        return { status: "expired", consentId: state.consentId, at };
      case "DENIED":
        return { status: "denied", consentId: state.consentId, at };
    }
  }

  if (state.status === "requested") {
    switch (artifact.status) {
      case "GRANTED":
        if (atMs >= expiresMs) return { status: "expired", consentId: state.consentId, at };
        return {
          status: "granted",
          consentId: state.consentId,
          grantedAt: artifact.grantedAt ?? at,
          expiresAt: artifact.expiresAt,
          purpose: artifact.purpose,
          hiTypes: [...artifact.hiTypes],
          artifactDigest: consentArtifactDigest(artifact),
        };
      case "DENIED":
        return { status: "denied", consentId: state.consentId, at };
      case "REVOKED":
        return { status: "revoked", consentId: state.consentId, at };
      case "EXPIRED":
        return { status: "expired", consentId: state.consentId, at };
    }
  }

  // Terminal states: replaying the same terminal status is idempotent.
  if (artifact.status === "DENIED" && state.status === "denied") return state;
  if (artifact.status === "REVOKED" && state.status === "revoked") return state;
  if (artifact.status === "EXPIRED" && state.status === "expired") return state;
  if (artifact.status === "GRANTED" && state.status === "expired" && atMs >= expiresMs) return state;
  throw new AbdmConsentArtifactError("invalid_transition");
}

/** Withdrawal (and revocation before a grant) makes a consent inaccessible; terminal states stay as they are. */
export function revokeConsentState(state: AbdmConsentState, at: string): AbdmConsentState {
  instantAt(at);
  switch (state.status) {
    case "requested":
    case "granted":
      return { status: "revoked", consentId: state.consentId, at };
    default:
      return state;
  }
}

/** Pure access check. The instant equal to the expiry instant is expired. */
export function evaluateConsentAccess(
  state: AbdmConsentState,
  request: AbdmConsentAccessRequest,
): AbdmConsentDecision {
  switch (state.status) {
    case "requested":
      return { allowed: false, reason: "not_granted" };
    case "denied":
      return { allowed: false, reason: "denied" };
    case "revoked":
      return { allowed: false, reason: "revoked" };
    case "expired":
      return { allowed: false, reason: "expired" };
    case "granted": {
      const at = Date.parse(request.at);
      if (!Number.isFinite(at)) return { allowed: false, reason: "invalid_request" };
      if (at >= Date.parse(state.expiresAt)) return { allowed: false, reason: "expired" };
      if (request.purpose !== undefined && request.purpose !== state.purpose) {
        return { allowed: false, reason: "purpose_mismatch" };
      }
      if (request.hiType !== undefined && !state.hiTypes.includes(request.hiType)) {
        return { allowed: false, reason: "hi_type_missing" };
      }
      return { allowed: true };
    }
  }
}

/** Keeps the state per consent id plus the pinned artifact digest used to detect a swapped artifact. */
export class AbdmConsentLedger {
  readonly #states = new Map<string, AbdmConsentState>();
  readonly #artifacts = new Map<string, AbdmConsentArtifact>();

  start(consentId: string): AbdmConsentState {
    if (consentId.trim() === "") throw new AbdmValidationError("consentId");
    const existing = this.#states.get(consentId);
    if (existing !== undefined) return existing;
    const state = initialConsentState(consentId);
    this.#states.set(consentId, state);
    return state;
  }

  /** Parses and applies an artifact; a malformed artifact fails closed with a reason. */
  applyArtifact(rawArtifact: unknown, at: string): AbdmConsentState {
    const parsed = AbdmConsentArtifact.safeParse(rawArtifact);
    if (!parsed.success) throw new AbdmConsentArtifactError("unparseable");
    const artifact = parsed.data;
    const current = this.#states.get(artifact.consentId) ?? initialConsentState(artifact.consentId);
    const next = applyConsentArtifact(current, artifact, at);
    this.#states.set(artifact.consentId, next);
    if (next.status === "granted") this.#artifacts.set(artifact.consentId, artifact);
    return next;
  }

  revoke(consentId: string, at: string): AbdmConsentState {
    const current = this.#states.get(consentId) ?? this.start(consentId);
    const next = revokeConsentState(current, at);
    this.#states.set(consentId, next);
    return next;
  }

  state(consentId: string): AbdmConsentState | undefined {
    return this.#states.get(consentId);
  }

  /** Returns the granted state or throws `AbdmConsentError` with a stable reason. */
  requireAccess(consentId: string, request: AbdmConsentAccessRequest): AbdmConsentState {
    const state = this.#states.get(consentId);
    if (state === undefined) throw new AbdmConsentError("not_granted");
    const decision = evaluateConsentAccess(state, request);
    if (!decision.allowed) throw new AbdmConsentError(decision.reason);
    if (state.status === "granted") {
      const artifact = this.#artifacts.get(consentId);
      if (artifact === undefined || consentArtifactDigest(artifact) !== state.artifactDigest) {
        throw new AbdmConsentError("artifact_mismatch");
      }
    }
    return state;
  }
}
