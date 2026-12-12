import {
  PaymentTransitionError,
  type DraftOrder,
  type PharmacyPartner,
} from "./partner";

/**
 * PH3 payment intent builder + tap trigger (mock PSP only).
 *
 * `buildUpiIntent` builds a `upi://pay?...` deep link from an allowlisted,
 * validated parameter set. It REFUSES anything outside
 * {pa, pn, am, cu, tr, tn} — no PIN, credential, or tracker fields can ever
 * be smuggled in (arc §3: Sancho never touches PINs/credentials).
 * Amounts are two-decimal strings (`"120.00"`), strictly positive.
 * Currency is INR only. This module initiates nothing real: the returned
 * URL is rendered as a plain anchor for the patient's own payment app.
 */

export const UPI_INTENT_PARAM_ALLOWLIST = ["pa", "pn", "am", "cu", "tr", "tn"] as const;
export type UpiIntentParam = (typeof UPI_INTENT_PARAM_ALLOWLIST)[number];

export interface UpiIntentInput {
  /** Payee VPA, e.g. `mockpharmacy@okmock`. */
  readonly pa: string;
  /** Payee display name. */
  readonly pn: string;
  /** Amount as a two-decimal string, strictly positive, e.g. `"120.00"`. */
  readonly am: string;
  /** Must be `"INR"`. */
  readonly cu: string;
  /** Transaction ref (order id). */
  readonly tr: string;
  /** Optional transaction note. */
  readonly tn?: string;
}

const VPA_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}@[A-Za-z]{2,32}$/;
const AMOUNT_RE = /^(0|[1-9]\d*)\.\d{2}$/;
const REF_RE = /^[A-Za-z0-9_-]{1,35}$/;

export class UpiIntentError extends Error {
  readonly code: "PARAM_NOT_ALLOWED" | "BAD_PAYEE_VPA" | "BAD_AMOUNT" | "BAD_CURRENCY" | "BAD_PAYEE_NAME" | "BAD_REF" | "BAD_NOTE";
  constructor(code: UpiIntentError["code"], message: string) {
    super(message);
    this.name = "UpiIntentError";
    this.code = code;
  }
}

/** Builds the deep link, or throws typed. Extra/unknown params are refused, never passed through. */
export function buildUpiIntent(input: UpiIntentInput & Record<string, unknown>): string {
  const allowed = new Set<string>(UPI_INTENT_PARAM_ALLOWLIST);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw new UpiIntentError("PARAM_NOT_ALLOWED", `upi intent param not allowed: ${key}`);
    }
  }
  const { pa, pn, am, cu, tr, tn } = input;
  if (typeof pa !== "string" || !VPA_RE.test(pa)) {
    throw new UpiIntentError("BAD_PAYEE_VPA", `invalid payee VPA: ${String(pa)}`);
  }
  if (typeof pn !== "string" || pn.trim() === "" || pn.length > 50) {
    throw new UpiIntentError("BAD_PAYEE_NAME", "payee name must be a non-empty string up to 50 chars");
  }
  if (typeof am !== "string" || !AMOUNT_RE.test(am) || Number(am) <= 0) {
    throw new UpiIntentError("BAD_AMOUNT", `amount must be a positive two-decimal string, got: ${String(am)}`);
  }
  if (cu !== "INR") {
    throw new UpiIntentError("BAD_CURRENCY", `currency must be INR, got: ${String(cu)}`);
  }
  if (typeof tr !== "string" || !REF_RE.test(tr)) {
    throw new UpiIntentError("BAD_REF", `invalid transaction ref: ${String(tr)}`);
  }
  if (tn !== undefined && (typeof tn !== "string" || tn.length > 80)) {
    throw new UpiIntentError("BAD_NOTE", "transaction note must be a string up to 80 chars");
  }
  const parts = [
    `pa=${encodeURIComponent(pa)}`,
    `pn=${encodeURIComponent(pn)}`,
    `am=${encodeURIComponent(am)}`,
    `cu=${encodeURIComponent(cu)}`,
    `tr=${encodeURIComponent(tr)}`,
    ...(tn !== undefined ? [`tn=${encodeURIComponent(tn)}`] : []),
  ];
  return `upi://pay?${parts.join("&")}`;
}

/** Two-decimal INR string for an integer-rupee catalogue amount (e.g. 120 → "120.00"). */
export function inrAmountString(amountInr: number): string {
  if (!Number.isInteger(amountInr) || amountInr <= 0) {
    throw new UpiIntentError("BAD_AMOUNT", `amountInr must be a positive integer, got ${amountInr}`);
  }
  return `${amountInr}.00`;
}

/**
 * Patient-tap trigger (arc §3): begins payment only when the amount on the
 * mirror the patient saw (`mirrorAmountInr`, from the rendered sheet)
 * still equals the partner's current order total. A stale mirror (amount
 * changed since render — e.g. a substitution landed) refuses typed and
 * begins nothing; the sheet must re-mirror first.
 */
export function triggerPaymentUi(
  partner: PharmacyPartner,
  orderId: string,
  mirrorAmountInr: number,
): DraftOrder {
  const current = partner.checkPaymentStatus(orderId);
  if (mirrorAmountInr !== current.amountInr) {
    throw new PaymentTransitionError(
      "MIRROR_MISMATCH",
      `mirror amount ${mirrorAmountInr} != current order amount ${current.amountInr} — re-mirror before paying`,
    );
  }
  return partner.beginPayment(orderId);
}

/**
 * Simulated return from the payment app ("Maine payment kar diya" poll).
 * Reports the order state honestly and NEVER confirms: confirmation comes
 * only from `verifyPaymentCallback` (server-verified webhook seam).
 */
export function simulateAppReturn(partner: PharmacyPartner, orderId: string): DraftOrder {
  return partner.noteAppReturn(orderId);
}
