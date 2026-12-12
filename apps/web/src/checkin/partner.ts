/**
 * PH2+PH3 pharmacy partner adapter (interface + in-memory mock).
 *
 * Arc design §2 (PH2 draft/substitution) + §3 (PH3 payment handoff, mock
 * PSP only — NO real initiation): draft order creation, cancellation,
 * status, availability, the SUBSTITUTION BLOCK, and the payment state
 * machine draft → awaiting_payment (patient tap only) → confirmed|failed
 * **only** via the injected-signature webhook seam. App-return/deep-link
 * return never confirms. COD is a first-class branch (PH3) when the
 * partner fixture supports it. A draft in `substitution_pending` cannot
 * proceed anywhere until the patient explicitly accepts (or removes) the
 * proposed substitute — the payment machine refuses it typed.
 *
 * Amounts are computed server-side (here: catalogue-side) from the partner
 * catalogue only. Any client-supplied amount in the create input is ignored
 * by construction — it is never read.
 */

export type PartnerOrderState =
  | "draft"
  | "awaiting_payment"
  | "confirmed"
  | "failed"
  | "confirmed_cod"
  | "substitution_pending"
  | "cancelled"
  | "expired";

export interface PaymentPayee {
  readonly pa: string;
  readonly pn: string;
}

export interface PaymentCallbackPayload {
  readonly outcome: "success" | "failure";
  readonly amountInr: number;
  readonly ref: string;
}

export type PaymentTransitionCode =
  | "SUBSTITUTION_PENDING"
  | "NOT_DRAFT"
  | "NOT_AWAITING_PAYMENT"
  | "EXPIRED"
  | "CANCELLED"
  | "ALREADY_TERMINAL"
  | "COD_UNSUPPORTED"
  | "MIRROR_MISMATCH";

export class PaymentTransitionError extends Error {
  readonly code: PaymentTransitionCode;
  constructor(code: PaymentTransitionCode, message: string) {
    super(message);
    this.name = "PaymentTransitionError";
    this.code = code;
  }
}

export type PaymentVerificationCode = "BAD_SIGNATURE" | "AMOUNT_MISMATCH" | "BAD_PAYLOAD";

export class PaymentVerificationError extends Error {
  readonly code: PaymentVerificationCode;
  constructor(code: PaymentVerificationCode, message: string) {
    super(message);
    this.name = "PaymentVerificationError";
    this.code = code;
  }
}

/** Deterministic mock-PSP signature stub (real PSP scheme is PH4 wiring). */
export function signMockPaymentCallback(orderId: string, payload: PaymentCallbackPayload): string {
  return `mock-sig:${orderId}:${payload.outcome}:${payload.amountInr}:${payload.ref}`;
}

export interface PartnerItemInput {
  readonly medId: string;
  readonly label: string;
  readonly qty: number;
}

export interface CreateDraftOrderInput {
  readonly items: readonly PartnerItemInput[];
  readonly addressId: string;
  /** Client-claimed amount. NEVER trusted or read by the partner. */
  readonly amountInr?: number;
}

export interface DraftItem {
  readonly medId: string;
  readonly label: string;
  readonly qty: number;
  readonly unitInr: number;
  readonly lineInr: number;
  readonly substituted?: boolean;
}

export interface SubstitutionProposal {
  readonly originalMedId: string;
  readonly substituteLabel: string;
  /** substitute unit price − original unit price, in INR (signed). */
  readonly deltaInr: number;
}

export interface DraftOrder {
  readonly orderId: string;
  readonly items: readonly DraftItem[];
  readonly amountInr: number;
  readonly etaLabel: string;
  readonly expiresAtISO: string;
  readonly state: PartnerOrderState;
  readonly substitutions?: readonly SubstitutionProposal[];
  /** PH3: merchant the patient pays (mock PSP fixture default). */
  readonly payee?: PaymentPayee;
  /** PH3: whether this partner offers cash-on-delivery. */
  readonly supportsCod?: boolean;
}

export type PartnerOrderStatus = DraftOrder;

export interface Availability {
  readonly medId: string;
  readonly available: boolean;
  readonly substitute?: { readonly label: string; readonly priceInr: number };
}

export interface PharmacyPartner {
  createDraftOrder(input: CreateDraftOrderInput): DraftOrder;
  cancelDraft(orderId: string): { readonly cancelled: boolean };
  getOrderStatus(orderId: string): PartnerOrderStatus;
  checkAvailability(medId: string): Availability;
  /**
   * Resolve one pending substitution. `accept:true` swaps the item to the
   * proposed substitute at the substitute price; `accept:false` removes the
   * item (all-removed → draft cancelled). Optional `medId` picks which
   * proposal when several are pending; omitted = the first pending one.
   */
  confirmSubstitution(orderId: string, accept: boolean, medId?: string): DraftOrder;
  /** PH3: patient-tap-only transition draft → awaiting_payment. */
  beginPayment(orderId: string): DraftOrder;
  /** PH3: server-verified webhook seam — the ONLY path to confirmed/failed. */
  verifyPaymentCallback(orderId: string, payload: PaymentCallbackPayload, signature: string): DraftOrder;
  /** PH3: cash-on-delivery confirmation without any intent/payment. */
  chooseCod(orderId: string): DraftOrder;
  /** PH3: poll current state (lazy expiry). Polling NEVER confirms. */
  checkPaymentStatus(orderId: string): DraftOrder;
  /** PH3: patient returned from the payment app. NEVER confirms by itself. */
  noteAppReturn(orderId: string): DraftOrder;
}

export type PharmacyRefusalCode =
  | "EMPTY_ITEMS"
  | "BAD_QTY"
  | "DUPLICATE_ITEM"
  | "UNKNOWN_ITEM"
  | "ITEM_UNAVAILABLE_NO_SUBSTITUTE";

export class PharmacyDraftRefusedError extends Error {
  readonly code: PharmacyRefusalCode;
  readonly medId?: string;
  constructor(code: PharmacyRefusalCode, message: string, medId?: string) {
    super(message);
    this.name = "PharmacyDraftRefusedError";
    this.code = code;
    this.medId = medId;
  }
}

export class PharmacyOrderNotFoundError extends Error {
  readonly orderId: string;
  constructor(orderId: string) {
    super(`unknown pharmacy order: ${orderId}`);
    this.name = "PharmacyOrderNotFoundError";
    this.orderId = orderId;
  }
}

export class PharmacySubstitutionError extends Error {
  readonly code: "NOT_PENDING" | "NO_SUCH_PROPOSAL";
  constructor(code: "NOT_PENDING" | "NO_SUCH_PROPOSAL", message: string) {
    super(message);
    this.name = "PharmacySubstitutionError";
    this.code = code;
  }
}

export interface CatalogueEntry {
  readonly medId: string;
  readonly label: string;
  readonly priceInr: number;
  /** Units (strips) on the partner shelf. */
  readonly stock: number;
  readonly substitute?: { readonly label: string; readonly priceInr: number };
}

/** Deterministic mock catalogue: 3 meds — available, unavailable-with-substitute, unavailable-without. */
export const DEFAULT_CATALOGUE: readonly CatalogueEntry[] = [
  {
    medId: "demo-med-sugar",
    label: "Sugar control dawai (demo)",
    priceInr: 120,
    stock: 10,
    substitute: { label: "Sugar control dawai, dusra brand (demo)", priceInr: 150 },
  },
  {
    medId: "demo-med-daily",
    label: "Roz wali dawai (demo)",
    priceInr: 80,
    stock: 0,
    substitute: { label: "Roz wali dawai, dusra brand (demo)", priceInr: 75 },
  },
  {
    medId: "demo-med-gone",
    label: "Gone dawai (demo)",
    priceInr: 200,
    stock: 0,
  },
];

export interface MockPartnerOptions {
  readonly catalogue?: readonly CatalogueEntry[];
  /** Milliseconds until a draft expires. Default 30 min (arc §2 [OWNER-SET]). */
  readonly ttlMs?: number;
  /** Injected clock (epoch ms). Tests advance it to force expiry. */
  readonly now?: () => number;
  readonly etaLabel?: string;
  /** PH3 mock-PSP merchant shown on the mirror/intent. */
  readonly payee?: PaymentPayee;
  /** PH3: COD available from this fixture partner. Default true (demo). */
  readonly supportsCod?: boolean;
  /** PH3 signature seam: injected verifier replaces the mock-sign compare. */
  readonly verifySignature?: (orderId: string, payload: PaymentCallbackPayload, signature: string) => boolean;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_ETA_LABEL = "kal subah tak";

export class MockPharmacyPartner implements PharmacyPartner {
  readonly #catalogue: ReadonlyMap<string, CatalogueEntry>;
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #etaLabel: string;
  readonly #payee: PaymentPayee;
  readonly #supportsCod: boolean;
  readonly #verifySignature: (orderId: string, payload: PaymentCallbackPayload, signature: string) => boolean;
  readonly #orders = new Map<string, DraftOrder>();
  #counter = 0;

  constructor(options: MockPartnerOptions = {}) {
    this.#catalogue = new Map((options.catalogue ?? DEFAULT_CATALOGUE).map((e) => [e.medId, e]));
    this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#etaLabel = options.etaLabel ?? DEFAULT_ETA_LABEL;
    this.#payee = options.payee ?? { pa: "mockpharmacy@okmock", pn: "Mock Pharmacy (demo)" };
    this.#supportsCod = options.supportsCod ?? true;
    this.#verifySignature =
      options.verifySignature ??
      ((orderId, payload, signature) => signature === signMockPaymentCallback(orderId, payload));
  }

  checkAvailability(medId: string): Availability {
    const entry = this.#catalogue.get(medId);
    if (entry === undefined) return { medId, available: false };
    const available = entry.stock > 0;
    return {
      medId,
      available,
      ...(entry.substitute !== undefined ? { substitute: entry.substitute } : {}),
    };
  }

  createDraftOrder(input: CreateDraftOrderInput): DraftOrder {
    // input.amountInr is intentionally never read: totals come from the catalogue.
    if (input.items.length === 0) {
      throw new PharmacyDraftRefusedError("EMPTY_ITEMS", "draft needs at least one item");
    }
    const seen = new Set<string>();
    for (const item of input.items) {
      if (!Number.isInteger(item.qty) || item.qty <= 0) {
        throw new PharmacyDraftRefusedError("BAD_QTY", `qty must be a positive integer for ${item.medId}`, item.medId);
      }
      if (seen.has(item.medId)) {
        throw new PharmacyDraftRefusedError("DUPLICATE_ITEM", `duplicate item ${item.medId}`, item.medId);
      }
      seen.add(item.medId);
      if (!this.#catalogue.has(item.medId)) {
        throw new PharmacyDraftRefusedError("UNKNOWN_ITEM", `unknown item ${item.medId}`, item.medId);
      }
    }

    const proposals: SubstitutionProposal[] = [];
    const items: DraftItem[] = [];
    for (const item of input.items) {
      const entry = this.#catalogue.get(item.medId)!;
      const available = entry.stock >= item.qty;
      if (!available) {
        if (entry.substitute === undefined) {
          // Typed refusal: nothing is drafted, nothing silently dropped/substituted.
          throw new PharmacyDraftRefusedError(
            "ITEM_UNAVAILABLE_NO_SUBSTITUTE",
            `${item.medId} is unavailable and has no substitute`,
            item.medId,
          );
        }
        proposals.push({
          originalMedId: item.medId,
          substituteLabel: entry.substitute.label,
          deltaInr: entry.substitute.priceInr - entry.priceInr,
        });
      }
      items.push({
        medId: item.medId,
        label: item.label,
        qty: item.qty,
        unitInr: entry.priceInr,
        lineInr: entry.priceInr * item.qty,
      });
    }

    this.#counter += 1;
    const order: DraftOrder = {
      orderId: `mock-order-${this.#counter}`,
      items,
      amountInr: items.reduce((sum, i) => sum + i.lineInr, 0),
      etaLabel: this.#etaLabel,
      expiresAtISO: new Date(this.#now() + this.#ttlMs).toISOString(),
      state: proposals.length > 0 ? "substitution_pending" : "draft",
      ...(proposals.length > 0 ? { substitutions: proposals } : {}),
      payee: this.#payee,
      supportsCod: this.#supportsCod,
    };
    this.#orders.set(order.orderId, order);
    return snapshot(order);
  }

  getOrderStatus(orderId: string): PartnerOrderStatus {
    return snapshot(this.#live(orderId));
  }

  cancelDraft(orderId: string): { readonly cancelled: boolean } {
    const order = this.#live(orderId);
    if (order.state === "cancelled" || order.state === "expired" || order.state === "confirmed" || order.state === "confirmed_cod" || order.state === "failed") {
      return { cancelled: false };
    }
    const next: DraftOrder = { ...order, state: "cancelled", substitutions: [] };
    this.#orders.set(orderId, next);
    return { cancelled: true };
  }

  confirmSubstitution(orderId: string, accept: boolean, medId?: string): DraftOrder {
    const order = this.#live(orderId);
    const pending = order.substitutions ?? [];
    if (order.state !== "substitution_pending" || pending.length === 0) {
      throw new PharmacySubstitutionError(
        "NOT_PENDING",
        `order ${orderId} has no pending substitution (state=${order.state})`,
      );
    }
    const proposal = medId !== undefined
      ? pending.find((p) => p.originalMedId === medId)
      : pending[0];
    if (proposal === undefined) {
      throw new PharmacySubstitutionError("NO_SUCH_PROPOSAL", `no pending substitution for ${medId ?? ""}`);
    }
    const entry = this.#catalogue.get(proposal.originalMedId)!;
    const substitute = entry.substitute!;

    let items: DraftItem[];
    if (accept) {
      items = order.items.map((item) =>
        item.medId === proposal.originalMedId
          ? {
              ...item,
              label: substitute.label,
              unitInr: substitute.priceInr,
              lineInr: substitute.priceInr * item.qty,
              substituted: true,
            }
          : item,
      );
    } else {
      items = order.items.filter((item) => item.medId !== proposal.originalMedId);
    }
    const remaining = pending.filter((p) => p.originalMedId !== proposal.originalMedId);

    const next: DraftOrder = items.length === 0
      ? { ...order, items, amountInr: 0, state: "cancelled", substitutions: [] }
      : {
          ...order,
          items,
          amountInr: items.reduce((sum, i) => sum + i.lineInr, 0),
          state: remaining.length > 0 ? "substitution_pending" : "draft",
          substitutions: remaining,
        };
    this.#orders.set(orderId, next);
    return snapshot(next);
  }

  beginPayment(orderId: string): DraftOrder {
    const order = this.#live(orderId);
    if (order.state === "substitution_pending") {
      throw new PaymentTransitionError(
        "SUBSTITUTION_PENDING",
        `order ${orderId} cannot enter payment while a substitution is pending`,
      );
    }
    if (order.state === "awaiting_payment") return snapshot(order); // repeat tap: idempotent
    if (order.state === "expired") throw new PaymentTransitionError("EXPIRED", `order ${orderId} has expired`);
    if (order.state === "cancelled") throw new PaymentTransitionError("CANCELLED", `order ${orderId} is cancelled`);
    if (order.state !== "draft") {
      throw new PaymentTransitionError("ALREADY_TERMINAL", `order ${orderId} is ${order.state}, not draft`);
    }
    const next: DraftOrder = { ...order, state: "awaiting_payment" };
    this.#orders.set(orderId, next);
    return snapshot(next);
  }

  verifyPaymentCallback(orderId: string, payload: PaymentCallbackPayload, signature: string): DraftOrder {
    const order = this.#live(orderId);
    if (payload.outcome !== "success" && payload.outcome !== "failure") {
      throw new PaymentVerificationError("BAD_PAYLOAD", `unknown payment outcome: ${String(payload.outcome)}`);
    }
    if (!this.#verifySignature(orderId, payload, signature)) {
      throw new PaymentVerificationError("BAD_SIGNATURE", `signature check failed for order ${orderId}`);
    }
    if (order.state !== "awaiting_payment") {
      throw new PaymentTransitionError(
        "NOT_AWAITING_PAYMENT",
        `order ${orderId} is ${order.state}; only awaiting_payment can be verified`,
      );
    }
    if (payload.amountInr !== order.amountInr) {
      throw new PaymentVerificationError(
        "AMOUNT_MISMATCH",
        `callback amount ${payload.amountInr} != order amount ${order.amountInr}`,
      );
    }
    const next: DraftOrder = { ...order, state: payload.outcome === "success" ? "confirmed" : "failed" };
    this.#orders.set(orderId, next);
    return snapshot(next);
  }

  chooseCod(orderId: string): DraftOrder {
    const order = this.#live(orderId);
    if (!this.#supportsCod) {
      throw new PaymentTransitionError("COD_UNSUPPORTED", `partner does not support cash on delivery`);
    }
    if (order.state === "substitution_pending") {
      throw new PaymentTransitionError(
        "SUBSTITUTION_PENDING",
        `order ${orderId} cannot confirm COD while a substitution is pending`,
      );
    }
    if (order.state === "expired") throw new PaymentTransitionError("EXPIRED", `order ${orderId} has expired`);
    if (order.state === "cancelled") throw new PaymentTransitionError("CANCELLED", `order ${orderId} is cancelled`);
    if (order.state !== "draft") {
      throw new PaymentTransitionError("NOT_DRAFT", `order ${orderId} is ${order.state}; COD confirms from draft only`);
    }
    const next: DraftOrder = { ...order, state: "confirmed_cod" };
    this.#orders.set(orderId, next);
    return snapshot(next);
  }

  checkPaymentStatus(orderId: string): DraftOrder {
    return snapshot(this.#live(orderId));
  }

  noteAppReturn(orderId: string): DraftOrder {
    // Returning from the payment app is NEVER proof of payment (arc §3):
    // report current state honestly; only verifyPaymentCallback confirms.
    return snapshot(this.#live(orderId));
  }

  /** Fetch an order, applying lazy expiry. Throws typed-not-found for unknown ids. */
  #live(orderId: string): DraftOrder {
    const order = this.#orders.get(orderId);
    if (order === undefined) throw new PharmacyOrderNotFoundError(orderId);
    const expirable = order.state === "draft" || order.state === "substitution_pending" || order.state === "awaiting_payment";
    if (expirable && this.#now() > Date.parse(order.expiresAtISO)) {
      const expired: DraftOrder = { ...order, state: "expired", substitutions: [] };
      this.#orders.set(orderId, expired);
      return expired;
    }
    return order;
  }
}

function snapshot(order: DraftOrder): DraftOrder {
  return {
    ...order,
    items: order.items.map((i) => ({ ...i })),
    ...(order.substitutions !== undefined
      ? { substitutions: order.substitutions.map((p) => ({ ...p })) }
      : {}),
  };
}
