import { IsoInstant } from "../case/primitives.js";
import { CoreValidationError } from "../errors.js";
import { ConsentEdgeV2, ConsentRequest } from "./schema.js";

/** Every stable reason a consent decision can be denied. */
export const CONSENT_DENIAL_REASONS = [
  "invalid_consent",
  "invalid_request",
  "purpose_mismatch",
  "case_mismatch",
  "provider_mismatch",
  "not_yet_granted",
  "expired",
  "withdrawn",
  "scope_missing",
] as const;
export type ConsentDenialReason = (typeof CONSENT_DENIAL_REASONS)[number];

/** The decision is data, so a caller can map a reason to an error without parsing a message. */
export type ConsentDecision =
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: ConsentDenialReason };

function instant(value: string): number {
  return Date.parse(value);
}

/**
 * Evaluates one consent edge against one request. All six conditions must hold: the purpose,
 * case and provider match exactly, the edge is granted, not expired and not withdrawn, and the
 * edge scope contains the requested scope.
 *
 * Withdrawal is permanent. Any `withdrawn_at` denies, even when `request.at` is earlier, because
 * the request clock is supplied by the caller and must not be able to revive a withdrawn consent.
 * Expiry is evaluated against `request.at`, and the instant equal to `expires_at` is expired.
 *
 * Malformed input fails closed: an invalid edge or request denies instead of throwing.
 */
export function checkConsent(edge: ConsentEdgeV2, request: ConsentRequest): ConsentDecision {
  const parsedEdge = ConsentEdgeV2.safeParse(edge);
  if (!parsedEdge.success) {
    return { valid: false, reason: "invalid_consent" };
  }
  const parsedRequest = ConsentRequest.safeParse(request);
  if (!parsedRequest.success) {
    return { valid: false, reason: "invalid_request" };
  }
  const consent = parsedEdge.data;
  const ask = parsedRequest.data;

  if (consent.purpose !== ask.purpose) {
    return { valid: false, reason: "purpose_mismatch" };
  }
  if (consent.case_id !== ask.caseId) {
    return { valid: false, reason: "case_mismatch" };
  }
  if (consent.granted_to_provider !== ask.provider) {
    return { valid: false, reason: "provider_mismatch" };
  }

  const at = instant(ask.at);
  if (at < instant(consent.granted_at)) {
    return { valid: false, reason: "not_yet_granted" };
  }
  if (consent.expires_at !== null && at >= instant(consent.expires_at)) {
    return { valid: false, reason: "expired" };
  }
  if (consent.withdrawn_at !== null) {
    return { valid: false, reason: "withdrawn" };
  }
  if (!consent.scope.includes(ask.scope)) {
    return { valid: false, reason: "scope_missing" };
  }
  return { valid: true };
}

/** Boolean form of `checkConsent` for callers that do not need the reason. */
export function isConsentValid(edge: ConsentEdgeV2, request: ConsentRequest): boolean {
  return checkConsent(edge, request).valid;
}

/**
 * Thrown when a boundary requires consent and the edge does not satisfy the request. The
 * message carries only the stable reason code, never the case, provider or subject.
 */
export class ConsentRequiredError extends Error {
  readonly code = "consent_required" as const;
  readonly reason: ConsentDenialReason;

  constructor(reason: ConsentDenialReason) {
    super(`Consent required (${reason})`);
    this.name = "ConsentRequiredError";
    this.reason = reason;
  }
}

/** Returns the edge when the request is consented to, and throws `ConsentRequiredError` otherwise. */
export function requireConsent(edge: ConsentEdgeV2, request: ConsentRequest): ConsentEdgeV2 {
  const decision = checkConsent(edge, request);
  if (!decision.valid) {
    throw new ConsentRequiredError(decision.reason);
  }
  return edge;
}

/**
 * Returns a new edge with `withdrawn_at` set. The input is never mutated.
 *
 * Withdrawal is earliest-wins: withdrawing an already withdrawn edge keeps the first instant, so
 * a later call cannot extend the period in which the edge was live. A withdrawal before the grant
 * instant is rejected as invalid data rather than stored.
 */
export function withdraw(edge: ConsentEdgeV2, at: string): ConsentEdgeV2 {
  const parsed = ConsentEdgeV2.parse(edge);
  const when = IsoInstant.parse(at);
  if (instant(when) < instant(parsed.granted_at)) {
    throw new CoreValidationError("Consent withdrawal");
  }
  const existing = parsed.withdrawn_at;
  const withdrawn_at = existing === null || instant(when) < instant(existing) ? when : existing;
  return ConsentEdgeV2.parse({ ...parsed, withdrawn_at });
}
