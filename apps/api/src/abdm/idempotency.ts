import { canonicalJson, sha256Hex } from "./digest.js";

/**
 * Idempotency for ABDM writes and callbacks.
 *
 * A client that loses a response can retry with the same key and receive the
 * stored result instead of a second effect. Reusing a key for a different
 * payload is rejected (fail closed), and a failed execution is not stored, so
 * a genuine retry can run again. Keys and fingerprints are digests; they never
 * contain identifiers in clear.
 */

export class AbdmIdempotencyConflictError extends Error {
  readonly code = "abdm_idempotency_conflict" as const;
  constructor() {
    super("ABDM idempotency key was reused with a different request");
    this.name = "AbdmIdempotencyConflictError";
  }
}

/** Stable digest of a request value, independent of object key order. */
export function abdmFingerprint(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export interface AbdmIdempotentOutcome<T> {
  readonly value: T;
  /** True when the value came from a previous execution under the same key. */
  readonly replayed: boolean;
}

interface Entry {
  readonly fingerprint: string;
  promise: Promise<unknown>;
  settled: boolean;
}

/**
 * Bounded in-memory idempotency guard. Concurrent calls under one key share a
 * single execution; only settled entries are evicted, never in-flight work.
 */
export class AbdmIdempotencyGuard {
  readonly #entries = new Map<string, Entry>();
  readonly #maxEntries: number;

  constructor(maxEntries = 500) {
    this.#maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.#entries.size;
  }

  run<T>(key: string, fingerprint: string, execute: () => Promise<T> | T): Promise<AbdmIdempotentOutcome<T>> {
    const existing = this.#entries.get(key);
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) return Promise.reject(new AbdmIdempotencyConflictError());
      return existing.promise.then((value) => ({ value: value as T, replayed: true }));
    }
    const entry: Entry = { fingerprint, promise: Promise.resolve(), settled: false };
    this.#entries.set(key, entry);
    entry.promise = Promise.resolve()
      .then(execute)
      .then(
        (value) => {
          entry.settled = true;
          return value;
        },
        (error: unknown) => {
          this.#entries.delete(key);
          throw error;
        },
      );
    this.#evict();
    return entry.promise.then((value) => ({ value: value as T, replayed: false }));
  }

  #evict(): void {
    if (this.#entries.size <= this.#maxEntries) return;
    for (const [key, entry] of this.#entries) {
      if (entry.settled) {
        this.#entries.delete(key);
        return;
      }
    }
  }
}
