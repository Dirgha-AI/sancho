import { createHash } from "node:crypto";

/**
 * Idempotency-Key handling for provider writes (X11).
 *
 * A client that loses a response can resend the same request with the
 * same key and get the stored reply instead of a second provider
 * call (and a second provenance/audit row). The cache is in-memory
 * and bounded: oldest entries evict first. Scope always includes the
 * verified organization and subject, so one tenant can never replay
 * or probe another tenant's key. Keys never enter logs or audit rows.
 */
export const PROVIDER_IDEMPOTENCY_KEY_PATTERN = /^[^\s]{1,256}$/;

/** True when a client-supplied Idempotency-Key has the accepted shape. */
export function isValidProviderIdempotencyKey(key: string): boolean {
  return PROVIDER_IDEMPOTENCY_KEY_PATTERN.test(key);
}

/** Stable fingerprint of a parsed request body (key order as received). */
export function fingerprintProviderBody(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body) ?? "").digest("hex");
}

/** Cache scope for one caller on one route under one key. */
export function providerIdempotencyScope(
  route: string,
  organizationId: string,
  subjectId: string,
  idempotencyKey: string,
): string {
  return `${route}|${organizationId}|${subjectId}|${idempotencyKey}`;
}

export type ProviderIdempotencyLookup<T> =
  | { readonly kind: "miss" }
  | { readonly kind: "hit"; readonly data: T }
  | { readonly kind: "conflict" };

interface Entry {
  readonly fingerprint: string;
  readonly data: unknown;
}

/** Bounded FIFO cache of successful provider-write responses. */
export class ProviderIdempotencyCache {
  readonly #entries = new Map<string, Entry>();
  readonly #maxEntries: number;

  constructor(maxEntries = 1000) {
    this.#maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  lookup<T>(scope: string, fingerprint: string): ProviderIdempotencyLookup<T> {
    const entry = this.#entries.get(scope);
    if (entry === undefined) return { kind: "miss" };
    if (entry.fingerprint !== fingerprint) return { kind: "conflict" };
    return { kind: "hit", data: clone(entry.data) as T };
  }

  store<T>(scope: string, fingerprint: string, data: T): void {
    this.#entries.delete(scope);
    this.#entries.set(scope, { fingerprint, data: clone(data) });
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }

  get size(): number {
    return this.#entries.size;
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value) ?? "null") as T;
}
