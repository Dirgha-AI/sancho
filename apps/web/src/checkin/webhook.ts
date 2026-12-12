import {
  PaymentTransitionError,
  PaymentVerificationError,
  PharmacyOrderNotFoundError,
  signMockPaymentCallback,
  type PharmacyPartner,
} from "./partner";
import { PspUnavailableError, type PspAdapter } from "./psp";

/**
 * PH4 in-process payment endpoints (no server here — route functions the
 * composition root mounts):
 *
 * - `POST /v1/pharmacy/payment-callback` — `PaymentWebhookHandler.handlePost`:
 *   HMAC verification happens BEFORE any payload field is trusted
 *   (adapter parses only post-verify); unknown order → generic 404;
 *   bad signature → generic 401 (no detail fields either way); duplicate
 *   callbacks (same trRef) replay the recorded outcome with no second
 *   transition; substitution-pending orders are refused typed and stay
 *   blocked. The verified outcome is then presented to the PH3 mock
 *   machine with its stub signature — in the real wiring the partner
 *   adapter verifies internally and this bridge disappears (PH4 notes).
 * - `GET /v1/pharmacy/orders/:id/status` — `handleOrderStatusGet`:
 *   subject-bound (cross-subject → generic 404), returns machine state
 *   honestly: app-return/polling shows `awaiting_payment` until a
 *   verified webhook lands — polling never confirms.
 */

export interface PaymentCallbackRequest {
  readonly rawBody: string;
  readonly signatureHeader: string;
}

export interface EndpointResult {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface PaymentWebhookDeps {
  readonly partner: PharmacyPartner;
  readonly psp: PspAdapter;
}

interface SeenCallback {
  readonly orderId: string;
  readonly state: string;
}

export class PaymentWebhookHandler {
  readonly #partner: PharmacyPartner;
  readonly #psp: PspAdapter;
  readonly #seen = new Map<string, SeenCallback>();

  constructor(deps: PaymentWebhookDeps) {
    this.#partner = deps.partner;
    this.#psp = deps.psp;
  }

  async handlePost(req: PaymentCallbackRequest): Promise<EndpointResult> {
    let verified;
    try {
      verified = await this.#psp.verifyCallback(req.rawBody, req.signatureHeader);
    } catch (e) {
      if (e instanceof PspUnavailableError) {
        return { status: 503, body: { error: "psp_unavailable" } };
      }
      throw e;
    }
    if (!verified.valid) {
      return { status: 401, body: { error: "invalid_signature" } };
    }
    const { orderId, amountInr, status: outcome, ref } = verified;
    if (orderId === undefined || amountInr === undefined || outcome === undefined) {
      return { status: 400, body: { error: "invalid_payload" } };
    }
    const idemKey = ref ?? `${orderId}:${outcome}:${amountInr}`;
    const prior = this.#seen.get(idemKey);
    if (prior !== undefined && prior.orderId === orderId) {
      return { status: 200, body: { ok: true, duplicate: true, orderId, state: prior.state } };
    }

    let current;
    try {
      current = this.#partner.checkPaymentStatus(orderId);
    } catch (e) {
      if (e instanceof PharmacyOrderNotFoundError) {
        return { status: 404, body: { error: "not_found" } };
      }
      throw e;
    }
    if (current.state === "substitution_pending") {
      return { status: 409, body: { error: "order_not_payable", code: "SUBSTITUTION_PENDING" } };
    }
    if (current.state === "confirmed" || current.state === "failed" || current.state === "confirmed_cod") {
      // Terminal already (e.g. duplicate delivered under a new ref): replay honestly.
      this.#seen.set(idemKey, { orderId, state: current.state });
      return { status: 200, body: { ok: true, duplicate: true, orderId, state: current.state } };
    }

    const payload = { outcome, amountInr, ref: ref ?? orderId };
    try {
      const next = this.#partner.verifyPaymentCallback(
        orderId,
        payload,
        signMockPaymentCallback(orderId, payload),
      );
      this.#seen.set(idemKey, { orderId, state: next.state });
      return { status: 200, body: { ok: true, orderId, state: next.state } };
    } catch (e) {
      if (e instanceof PaymentVerificationError && e.code === "AMOUNT_MISMATCH") {
        return { status: 409, body: { error: "amount_mismatch" } };
      }
      if (e instanceof PaymentTransitionError) {
        return { status: 409, body: { error: "order_not_payable", code: e.code } };
      }
      if (e instanceof PharmacyOrderNotFoundError) {
        return { status: 404, body: { error: "not_found" } };
      }
      throw e;
    }
  }
}

/** Convenience one-shot (stateless idempotency only within this call —prefer the class at composition). */
export async function handlePaymentCallbackPost(
  deps: PaymentWebhookDeps,
  req: PaymentCallbackRequest,
): Promise<EndpointResult> {
  return new PaymentWebhookHandler(deps).handlePost(req);
}

export interface OrderStatusDeps {
  readonly partner: PharmacyPartner;
  /** Composition-root order→patient-subject lookup. Absent/mismatch ⇒ generic 404. */
  readonly subjectForOrder: (orderId: string) => string | undefined;
}

/**
 * Polling status for the patient's "Maine payment kar diya" button.
 * Subject-bound; returns the machine state as-is (pending until webhook).
 */
export function handleOrderStatusGet(
  deps: OrderStatusDeps,
  authSubjectId: string,
  orderId: string,
): EndpointResult {
  if (deps.subjectForOrder(orderId) !== authSubjectId) {
    return { status: 404, body: { error: "not_found" } };
  }
  try {
    const order = deps.partner.checkPaymentStatus(orderId);
    return {
      status: 200,
      body: {
        orderId: order.orderId,
        state: order.state,
        amountInr: order.amountInr,
        etaLabel: order.etaLabel,
        expiresAtISO: order.expiresAtISO,
      },
    };
  } catch (e) {
    if (e instanceof PharmacyOrderNotFoundError) {
      return { status: 404, body: { error: "not_found" } };
    }
    throw e;
  }
}
