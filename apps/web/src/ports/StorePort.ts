/**
 * StorePort — the durable key/value seam.
 *
 * Values are opaque to the port; adapters own where and how they are kept.
 * A missing key is a successful `undefined`, not a refusal.
 */

export interface StoreRefusal {
  readonly ok: false;
  readonly code: "STORE_UNAVAILABLE";
  readonly message: string;
}

export type StoreResult<T> = { readonly ok: true; readonly value: T } | StoreRefusal;

export interface StorePort {
  readonly get: <T>(key: string) => Promise<StoreResult<T | undefined>>;
  readonly put: <T>(key: string, value: T) => Promise<StoreResult<void>>;
  /** True when the key existed and was removed. */
  readonly delete: (key: string) => Promise<StoreResult<boolean>>;
}

/** Deterministic in-memory adapter: a Map that lives as long as the instance. */
export class MockStoreAdapter implements StorePort {
  readonly #entries = new Map<string, unknown>();

  async get<T>(key: string): Promise<StoreResult<T | undefined>> {
    return { ok: true, value: this.#entries.get(key) as T | undefined };
  }

  async put<T>(key: string, value: T): Promise<StoreResult<void>> {
    this.#entries.set(key, value);
    return { ok: true, value: undefined };
  }

  async delete(key: string): Promise<StoreResult<boolean>> {
    return { ok: true, value: this.#entries.delete(key) };
  }
}

const storeRefusal = (): StoreRefusal => ({
  ok: false,
  code: "STORE_UNAVAILABLE",
  message: "store adapter is not configured",
});

/** Fail-closed default: no storage is configured, so every operation refuses. */
export const unavailableStoreAdapter: StorePort = {
  async get<T>(_key: string): Promise<StoreResult<T | undefined>> {
    return storeRefusal();
  },
  async put<T>(_key: string, _value: T): Promise<StoreResult<void>> {
    return storeRefusal();
  },
  async delete(_key: string): Promise<StoreResult<boolean>> {
    return storeRefusal();
  },
};
