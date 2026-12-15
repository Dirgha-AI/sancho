/**
 * IdentityPort — the authentication seam.
 *
 * The web hands a bearer credential to this port and receives a verified
 * principal, or a typed refusal. Adapters own the transport and the token
 * format; the port knows neither. A refusal is a value: expected failures
 * never throw.
 */

/** A verified caller. Roles are opaque labels interpreted by the policy seam. */
export interface Principal {
  readonly subject: string;
  readonly roles: readonly string[];
  readonly expiresAtISO?: string;
}

export interface IdentityRefusal {
  readonly ok: false;
  readonly code: "IDENTITY_UNAVAILABLE" | "IDENTITY_REJECTED";
  readonly message: string;
}

export type IdentityResult<T = Principal> = { readonly ok: true; readonly value: T } | IdentityRefusal;

export interface IdentityPort {
  /** Verify a bearer credential. Unknown credentials are refused, not thrown. */
  readonly verify: (credential: string) => Promise<IdentityResult>;
}

export interface MockIdentityAdapterOptions {
  /** Credential → principal table. Defaults to one patient and one clinician. */
  readonly principals?: Readonly<Record<string, Principal>>;
}

const DEFAULT_PRINCIPALS: Readonly<Record<string, Principal>> = {
  "mock-patient": { subject: "patient-1", roles: ["patient"] },
  "mock-clinician": { subject: "clinician-1", roles: ["clinician"] },
};

/** Deterministic in-memory adapter: no network, no clock, no randomness. */
export class MockIdentityAdapter implements IdentityPort {
  readonly #principals: ReadonlyMap<string, Principal>;

  constructor(options: MockIdentityAdapterOptions = {}) {
    this.#principals = new Map(Object.entries(options.principals ?? DEFAULT_PRINCIPALS));
  }

  async verify(credential: string): Promise<IdentityResult> {
    const principal = this.#principals.get(credential);
    if (principal === undefined) {
      return { ok: false, code: "IDENTITY_REJECTED", message: "credential is not recognised" };
    }
    return { ok: true, value: principal };
  }
}

/** Fail-closed default: nothing is configured, so every operation refuses. */
export const unavailableIdentityAdapter: IdentityPort = {
  verify: async () => ({
    ok: false,
    code: "IDENTITY_UNAVAILABLE",
    message: "identity adapter is not configured",
  }),
};
