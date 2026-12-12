/**
 * Anchor hook for a Lab evidence board (PR3 stub — no anchoring happens here).
 *
 * There is no `lab/anchor.ts` helper in this tree yet: the private anchor
 * helper needs the core checkpoint/collector/witness modules, which are
 * deferred to the trust epic (E4-T3 in the port plan). Until they land, the
 * only honest outcome is typed `unavailable`. This hook therefore NEVER
 * reports an anchored board: the outcome type below has no anchored variant,
 * and {@link runAnchorHook} coerces any other runtime shape (including a
 * misbehaving injected hook that claims otherwise, or a hook that throws)
 * back to `unavailable`.
 *
 * TODO(E4-T3): replace {@link unavailableAnchorHook} with the real anchor
 * helper (checkpoint over receipt-window leaves + witness cosign attempt)
 * once the core anchor modules are ported, and record its checkpoint on the
 * board instead of this stub outcome.
 */

/** The only outcome the stub hook can honestly produce today. */
export interface AnchorHookUnavailable {
  readonly status: "unavailable";
  readonly reason: string;
  /** Literal `false`: nothing in this tree is externally anchored. */
  readonly externalAnchored: false;
}

export type AnchorHookOutcome = AnchorHookUnavailable;

export interface AnchorHookInput {
  readonly boardId: string;
  readonly briefDigest: string;
  readonly packDigest?: string;
  readonly createdAt: string;
}

/** Injectable anchor seam. The default implementation is {@link unavailableAnchorHook}. */
export type AnchorHook = (input: AnchorHookInput) => AnchorHookOutcome | Promise<AnchorHookOutcome>;

/** Default hook: witness unavailable, nothing anchored. See the TODO above. */
export const unavailableAnchorHook: AnchorHook = () => ({
  status: "unavailable",
  reason: "anchor witness unavailable: core checkpoint/witness modules deferred to E4-T3 (TODO)",
  externalAnchored: false,
});

function unavailable(reason: string): AnchorHookUnavailable {
  return { status: "unavailable", reason, externalAnchored: false };
}

/**
 * Runs an anchor hook fail-closed: only a well-formed `unavailable` outcome
 * passes through; any other shape, a throw, or a rejection becomes typed
 * `unavailable`. Never fabricates an anchored outcome.
 */
export async function runAnchorHook(
  hook: AnchorHook,
  input: AnchorHookInput,
): Promise<AnchorHookUnavailable> {
  let outcome: unknown;
  try {
    outcome = await hook(input);
  } catch {
    return unavailable("anchor hook failed; witness unavailable");
  }
  if (
    outcome !== null &&
    typeof outcome === "object" &&
    (outcome as { status?: unknown }).status === "unavailable" &&
    (outcome as { externalAnchored?: unknown }).externalAnchored === false &&
    typeof (outcome as { reason?: unknown }).reason === "string" &&
    ((outcome as { reason: string }).reason.trim().length > 0)
  ) {
    const valid = outcome as AnchorHookUnavailable;
    return unavailable(valid.reason);
  }
  return unavailable("anchor hook returned an unsupported outcome; witness unavailable (TODO E4-T3)");
}
