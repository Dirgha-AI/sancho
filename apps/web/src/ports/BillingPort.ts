/**
 * BillingPort — the payment seam.
 *
 * A charge is an amount in minor units, a currency and a caller reference; the
 * port never sees a provider's API. Charges are idempotent per reference in
 * the mock adapter: replaying a reference returns the first receipt.
 */

export interface ChargeRequest {
  /** Positive integer, minor currency units (paise, cents, ...). */
  readonly amountMinor: number;
  /** ISO 4217 code, e.g. "INR". */
  readonly currency: string;
  /** Caller idempotency reference. */
  readonly reference: string;
}

export interface ChargeReceipt {
  readonly id: string;
  readonly amountMinor: number;
  readonly currency: string;
}

export interface BillingRefusal {
  readonly ok: false;
  readonly code: "BILLING_UNAVAILABLE" | "BILLING_INVALID";
  readonly message: string;
}

export type BillingResult<T = ChargeReceipt> = { readonly ok: true; readonly value: T } | BillingRefusal;

export interface BillingPort {
  /** Charge once per reference. Invalid requests are refusals, not throws. */
  readonly charge: (request: ChargeRequest) => Promise<BillingResult>;
}

/** Deterministic in-memory adapter: idempotent by reference, no network. */
export class MockBillingAdapter implements BillingPort {
  readonly #receipts = new Map<string, ChargeReceipt>();

  async charge(request: ChargeRequest): Promise<BillingResult> {
    if (!Number.isInteger(request.amountMinor) || request.amountMinor <= 0) {
      return { ok: false, code: "BILLING_INVALID", message: "amountMinor must be a positive integer" };
    }
    if (request.currency.trim() === "" || request.reference.trim() === "") {
      return { ok: false, code: "BILLING_INVALID", message: "currency and reference are required" };
    }
    const existing = this.#receipts.get(request.reference);
    if (existing !== undefined) {
      return { ok: true, value: existing };
    }
    const receipt: ChargeReceipt = {
      id: `mock-charge-${this.#receipts.size + 1}`,
      amountMinor: request.amountMinor,
      currency: request.currency,
    };
    this.#receipts.set(request.reference, receipt);
    return { ok: true, value: receipt };
  }
}

/** Fail-closed default: no payment provider is configured, so every charge refuses. */
export const unavailableBillingAdapter: BillingPort = {
  charge: async () => ({ ok: false, code: "BILLING_UNAVAILABLE", message: "billing adapter is not configured" }),
};
