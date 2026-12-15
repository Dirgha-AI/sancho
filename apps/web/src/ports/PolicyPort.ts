/**
 * PolicyPort — the authorisation decision seam.
 *
 * Callers describe who wants to do what to which resource; the port answers
 * allow or deny, or refuses. A refusal is not an allow: callers must treat
 * every non-allow answer as a deny.
 */

export interface PolicyRequest {
  /** Verified principal subject. */
  readonly principal: string;
  /** Verb, e.g. "read" or "write". */
  readonly action: string;
  /** Opaque resource reference, e.g. "Patient/p1". */
  readonly resource: string;
}

export interface PolicyDecision {
  readonly effect: "allow" | "deny";
  readonly reason: string;
}

export interface PolicyRefusal {
  readonly ok: false;
  readonly code: "POLICY_UNAVAILABLE";
  readonly message: string;
}

export type PolicyResult<T = PolicyDecision> = { readonly ok: true; readonly value: T } | PolicyRefusal;

export interface PolicyPort {
  /** Decide one request. Refusals carry no decision and must be treated as deny. */
  readonly decide: (request: PolicyRequest) => Promise<PolicyResult>;
}

/** One exact-match grant for the mock adapter. */
export interface MockPolicyRule {
  readonly principal: string;
  readonly action: string;
  readonly resource: string;
}

const RULE_SEPARATOR = "\u0000";

/** Deterministic in-memory adapter: exact-match grants, everything else denies. */
export class MockPolicyAdapter implements PolicyPort {
  readonly #granted: ReadonlySet<string>;

  constructor(rules: readonly MockPolicyRule[] = []) {
    this.#granted = new Set(rules.map((rule) => [rule.principal, rule.action, rule.resource].join(RULE_SEPARATOR)));
  }

  async decide(request: PolicyRequest): Promise<PolicyResult> {
    const key = [request.principal, request.action, request.resource].join(RULE_SEPARATOR);
    return this.#granted.has(key)
      ? { ok: true, value: { effect: "allow", reason: "matching grant" } }
      : { ok: true, value: { effect: "deny", reason: "no matching grant" } };
  }
}

/** Fail-closed default: no policy engine is configured, so every decision refuses (callers deny). */
export const unavailablePolicyAdapter: PolicyPort = {
  decide: async () => ({ ok: false, code: "POLICY_UNAVAILABLE", message: "policy adapter is not configured" }),
};
