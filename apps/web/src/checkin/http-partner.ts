import type {
  Availability,
  CreateDraftOrderInput,
  DraftOrder,
  PaymentCallbackPayload,
  PharmacyPartner,
} from "./partner";

/**
 * PH4 partner HTTP adapter skeleton (fetch injected — no network in tests).
 *
 * `baseUrl` comes from composition config/env ONLY (constructor throws
 * typed `PharmacyPartnerConfigError` when absent; nothing is hardcoded).
 * Every method maps to the partner REST surface and validates the response
 * shape lightly; non-2xx and malformed bodies surface as typed
 * `PharmacyHttpError`, aborts/timeouts as `PharmacyHttpTimeoutError`.
 * Amounts displayed always come from server responses.
 */

export type FetchLike = (
  url: string,
  init?: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string; readonly signal?: AbortSignal },
) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;

export class PharmacyPartnerConfigError extends Error {
  readonly code = "PARTNER_NOT_CONFIGURED" as const;
  constructor(message = "pharmacy partner baseUrl is required (inject from config/env)") {
    super(message);
    this.name = "PharmacyPartnerConfigError";
  }
}

export class PharmacyHttpError extends Error {
  readonly status?: number;
  readonly code: string;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "PharmacyHttpError";
    this.code = code;
    this.status = status;
  }
}

export class PharmacyHttpTimeoutError extends Error {
  readonly code = "PARTNER_TIMEOUT" as const;
  constructor(timeoutMs: number) {
    super(`pharmacy partner request timed out after ${timeoutMs}ms`);
    this.name = "PharmacyHttpTimeoutError";
  }
}

export interface HttpPharmacyPartnerOptions {
  readonly baseUrl: string;
  readonly fetchImpl: FetchLike;
  readonly timeoutMs?: number;
}

/**
 * Async twin of the sync mock `PharmacyPartner` contract (PH2/3): same
 * shapes, every method returning a Promise. The screen's parameter type is
 * the sync mock; composing the HTTP adapter into the UI is an async-surface
 * decision for the real-wiring PR (PH4 checklist), so this skeleton types
 * itself explicitly rather than pretending to satisfy the sync interface.
 */
export type AsyncPharmacyPartner = {
  [K in keyof PharmacyPartner]: (
    ...args: Parameters<PharmacyPartner[K]>
  ) => Promise<Awaited<ReturnType<PharmacyPartner[K]>>>;
};

export class HttpPharmacyPartner implements AsyncPharmacyPartner {
  readonly #baseUrl: string;
  readonly #fetch: FetchLike;
  readonly #timeoutMs: number;

  constructor(options: HttpPharmacyPartnerOptions) {
    if (typeof options.baseUrl !== "string" || options.baseUrl.trim() === "") {
      throw new PharmacyPartnerConfigError();
    }
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#fetch = options.fetchImpl;
    this.#timeoutMs = options.timeoutMs ?? 5000;
  }

  async createDraftOrder(input: CreateDraftOrderInput): Promise<DraftOrder> {
    const body = await this.#request("POST", "/drafts", {
      items: input.items,
      addressId: input.addressId,
    });
    return parseDraftOrder(body);
  }

  async cancelDraft(orderId: string): Promise<{ readonly cancelled: boolean }> {
    const body = await this.#request("POST", `/orders/${encodeURIComponent(orderId)}/cancel`, {});
    return { cancelled: isRecord(body) && body.cancelled === true };
  }

  async getOrderStatus(orderId: string): Promise<DraftOrder> {
    return parseDraftOrder(await this.#request("GET", `/orders/${encodeURIComponent(orderId)}`));
  }

  async checkAvailability(medId: string): Promise<Availability> {
    const body = await this.#request("GET", `/availability/${encodeURIComponent(medId)}`);
    if (!isRecord(body) || typeof body.available !== "boolean") {
      throw new PharmacyHttpError("BAD_RESPONSE", "availability response malformed");
    }
    return body as unknown as Availability;
  }

  async confirmSubstitution(orderId: string, accept: boolean, medId?: string): Promise<DraftOrder> {
    const body = await this.#request("POST", `/orders/${encodeURIComponent(orderId)}/substitution`, {
      accept,
      ...(medId !== undefined ? { medId } : {}),
    });
    return parseDraftOrder(body);
  }

  async beginPayment(orderId: string): Promise<DraftOrder> {
    return parseDraftOrder(await this.#request("POST", `/orders/${encodeURIComponent(orderId)}/begin-payment`, {}));
  }

  async verifyPaymentCallback(orderId: string, payload: PaymentCallbackPayload, signature: string): Promise<DraftOrder> {
    // Server-side authoritative verify lives on the partner/PSP; the client
    // adapter only forwards {payload, signature} for the server to check.
    return parseDraftOrder(
      await this.#request("POST", `/orders/${encodeURIComponent(orderId)}/payment-callback`, { payload, signature }),
    );
  }

  async chooseCod(orderId: string): Promise<DraftOrder> {
    return parseDraftOrder(await this.#request("POST", `/orders/${encodeURIComponent(orderId)}/cod`, {}));
  }

  async checkPaymentStatus(orderId: string): Promise<DraftOrder> {
    return this.getOrderStatus(orderId);
  }

  async noteAppReturn(orderId: string): Promise<DraftOrder> {
    // Polling only — returning from the payment app never confirms server-side.
    return this.getOrderStatus(orderId);
  }

  async #request(method: string, path: string, body?: unknown): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    let res;
    try {
      res = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        throw new PharmacyHttpTimeoutError(this.#timeoutMs);
      }
      throw new PharmacyHttpError("NETWORK", `pharmacy partner request failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = undefined;
    }
    if (!res.ok) {
      const code = isRecord(parsed) && typeof parsed.code === "string" ? parsed.code : `HTTP_${res.status}`;
      throw new PharmacyHttpError(code, `pharmacy partner request failed (${res.status})`, res.status);
    }
    return parsed;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDraftOrder(body: unknown): DraftOrder {
  if (
    !isRecord(body) ||
    typeof body.orderId !== "string" ||
    typeof body.state !== "string" ||
    typeof body.amountInr !== "number" ||
    !Array.isArray(body.items)
  ) {
    throw new PharmacyHttpError("BAD_RESPONSE", "draft order response malformed");
  }
  return body as unknown as DraftOrder;
}
