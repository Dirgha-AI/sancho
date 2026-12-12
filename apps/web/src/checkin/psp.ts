import { buildUpiIntent, inrAmountString } from "./payment";
import type { PaymentPayee } from "./partner";

/**
 * PH4 PSP adapter seam (mock-PSP only — no real credentials, no network).
 *
 * `HmacPspAdapter` implements the arc §3 handoff against injected fakes:
 * intents delegate to the PH3 allowlisted UPI builder; callbacks are
 * verified with HMAC-SHA256 (WebCrypto `subtle.verify`, timing-safe by
 * construction) over the RAW payload string, and the payload is parsed
 * only after the signature checks out. A missing secret fail-closes typed
 * (`PspUnavailableError`) — an unconfigured PSP can neither mint intents
 * nor verify callbacks, never silently passes.
 */

export interface PspIntentOrder {
  readonly orderId: string;
  readonly amountInr: number;
  readonly payee: PaymentPayee;
}

export interface PspIntent {
  readonly intentUrl: string;
  readonly trRef: string;
}

export interface PspVerifiedCallback {
  readonly valid: boolean;
  readonly orderId?: string;
  readonly amountInr?: number;
  readonly status?: "success" | "failure";
  readonly ref?: string;
}

export interface PspAdapter {
  createIntent(order: PspIntentOrder): Promise<PspIntent>;
  verifyCallback(rawPayload: string, signatureHeader: string): Promise<PspVerifiedCallback>;
}

export class PspUnavailableError extends Error {
  readonly code = "PSP_UNAVAILABLE" as const;
  constructor(message = "payment adapter is not configured (missing secret)") {
    super(message);
    this.name = "PspUnavailableError";
  }
}

const encoder = new TextEncoder();

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Lowercase hex HMAC-SHA256 of `raw` under `secret` (what a PSP puts in the signature header). */
export async function signHmacSha256Hex(secret: string, raw: string): Promise<string> {
  const key = await hmacKey(secret);
  const signature = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(raw));
  return bytesToHex(new Uint8Array(signature));
}

export interface SignedCallbackFixture {
  readonly rawBody: string;
  readonly signatureHeader: string;
}

/** Test/composition helper: serialise a callback payload and sign it the PSP way. */
export async function buildSignedCallback(
  secret: string,
  payload: { readonly orderId: string; readonly amountInr: number; readonly outcome: "success" | "failure"; readonly ref: string },
): Promise<SignedCallbackFixture> {
  const rawBody = JSON.stringify(payload);
  return { rawBody, signatureHeader: await signHmacSha256Hex(secret, rawBody) };
}

export interface HmacPspAdapterOptions {
  /** Injected webhook secret (env/config at composition). Absent ⇒ fail-closed unavailable. */
  readonly secret?: string;
}

export class HmacPspAdapter implements PspAdapter {
  readonly #secret?: string;
  #keyPromise: Promise<CryptoKey> | null = null;

  constructor(options: HmacPspAdapterOptions = {}) {
    this.#secret = options.secret !== undefined && options.secret !== "" ? options.secret : undefined;
  }

  get configured(): boolean {
    return this.#secret !== undefined;
  }

  #requireSecret(): string {
    if (this.#secret === undefined) throw new PspUnavailableError();
    return this.#secret;
  }

  async createIntent(order: PspIntentOrder): Promise<PspIntent> {
    this.#requireSecret();
    const intentUrl = buildUpiIntent({
      pa: order.payee.pa,
      pn: order.payee.pn,
      am: inrAmountString(order.amountInr),
      cu: "INR",
      tr: order.orderId,
    });
    return { intentUrl, trRef: order.orderId };
  }

  async verifyCallback(rawPayload: string, signatureHeader: string): Promise<PspVerifiedCallback> {
    const secret = this.#requireSecret();
    this.#keyPromise ??= hmacKey(secret);
    const key = await this.#keyPromise;
    const signatureBytes = hexToBytes(signatureHeader.trim());
    if (signatureBytes === null) return { valid: false };
    const ok = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes as BufferSource,
      encoder.encode(rawPayload),
    );
    if (!ok) return { valid: false };
    // Signature valid — only now is the payload parsed/trusted.
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawPayload);
    } catch {
      return { valid: false };
    }
    if (typeof parsed !== "object" || parsed === null) return { valid: false };
    const { orderId, amountInr, outcome, ref } = parsed as Record<string, unknown>;
    if (typeof orderId !== "string" || typeof amountInr !== "number" || !Number.isFinite(amountInr)) {
      return { valid: false };
    }
    if (outcome !== "success" && outcome !== "failure") return { valid: false };
    return {
      valid: true,
      orderId,
      amountInr,
      status: outcome,
      ...(typeof ref === "string" ? { ref } : {}),
    };
  }
}
