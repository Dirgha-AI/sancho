import { describe, expect, it } from "vitest";
import {
  AbdmConsentArtifactError,
  AbdmConsentError,
  AbdmConsentLedger,
  applyConsentArtifact,
  consentArtifactDigest,
  evaluateConsentAccess,
  initialConsentState,
  revokeConsentState,
  type AbdmConsentArtifact,
} from "../src/abdm/consent.js";

const AT = "2026-12-19T10:00:00.000Z";

function artifact(overrides: Partial<AbdmConsentArtifact> = {}): AbdmConsentArtifact {
  return {
    consentId: "synthetic-consent-1",
    status: "GRANTED",
    grantedAt: "2026-12-19T09:00:00.000Z",
    expiresAt: "2026-12-19T11:00:00.000Z",
    purpose: "CAREMGT",
    hiTypes: ["OPConsultation"],
    patientReference: "synthetic-patient-1",
    requester: "Synthetic Clinic",
    signature: "synthetic-signature",
    ...overrides,
  };
}

function deniedReason(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof AbdmConsentError ? error.reason : undefined;
  }
}

describe("ABDM consent state machine", () => {
  it("grants access until the expiry instant, which is already expired", () => {
    const state = applyConsentArtifact(initialConsentState("synthetic-consent-1"), artifact(), AT);
    expect(state.status).toBe("granted");
    expect(evaluateConsentAccess(state, { at: AT })).toEqual({ allowed: true });
    expect(evaluateConsentAccess(state, { at: "2026-12-19T10:59:59.999Z" })).toEqual({ allowed: true });
    expect(evaluateConsentAccess(state, { at: "2026-12-19T11:00:00.000Z" })).toEqual({
      allowed: false,
      reason: "expired",
    });
  });

  it("denies access for a denied artifact", () => {
    const state = applyConsentArtifact(
      initialConsentState("synthetic-consent-2"),
      artifact({ consentId: "synthetic-consent-2", status: "DENIED", grantedAt: undefined }),
      AT,
    );
    expect(state.status).toBe("denied");
    expect(evaluateConsentAccess(state, { at: AT })).toEqual({ allowed: false, reason: "denied" });
  });

  it("treats a grant that is already past its expiry as expired", () => {
    const state = applyConsentArtifact(
      initialConsentState("synthetic-consent-3"),
      artifact({
        consentId: "synthetic-consent-3",
        grantedAt: "2026-12-19T08:00:00.000Z",
        expiresAt: "2026-12-19T09:30:00.000Z",
      }),
      AT,
    );
    expect(state.status).toBe("expired");
    expect(evaluateConsentAccess(state, { at: AT })).toEqual({ allowed: false, reason: "expired" });
  });

  it("keeps revocation permanent even against an earlier caller clock", () => {
    const granted = applyConsentArtifact(initialConsentState("synthetic-consent-4"), artifact({ consentId: "synthetic-consent-4" }), AT);
    const revoked = revokeConsentState(granted, "2026-12-19T10:05:00.000Z");
    expect(revoked.status).toBe("revoked");
    expect(evaluateConsentAccess(revoked, { at: "2026-12-19T10:01:00.000Z" })).toEqual({
      allowed: false,
      reason: "revoked",
    });
  });

  it("enforces the purpose and granted HI types", () => {
    const state = applyConsentArtifact(initialConsentState("synthetic-consent-5"), artifact({ consentId: "synthetic-consent-5" }), AT);
    expect(evaluateConsentAccess(state, { at: AT, purpose: "RESEARCH" })).toEqual({
      allowed: false,
      reason: "purpose_mismatch",
    });
    expect(evaluateConsentAccess(state, { at: AT, hiType: "DischargeSummary" })).toEqual({
      allowed: false,
      reason: "hi_type_missing",
    });
    expect(evaluateConsentAccess(state, { at: "not-an-instant" })).toEqual({
      allowed: false,
      reason: "invalid_request",
    });
  });

  it("rejects a swapped artifact for the same consent (digest pinning)", () => {
    const ledger = new AbdmConsentLedger();
    ledger.applyArtifact(artifact({ consentId: "synthetic-consent-6" }), AT);
    const failure = (() => {
      try {
        ledger.applyArtifact(artifact({ consentId: "synthetic-consent-6", signature: "synthetic-swapped" }), AT);
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(failure).toBeInstanceOf(AbdmConsentArtifactError);
    expect((failure as AbdmConsentArtifactError).reason).toBe("digest_conflict");
    expect(() => ledger.requireAccess("synthetic-consent-6", { at: AT })).not.toThrow();
  });

  it("fails closed on a malformed artifact and on unknown consent", () => {
    const ledger = new AbdmConsentLedger();
    expect(() => ledger.applyArtifact({ consentId: "synthetic-consent-7" }, AT)).toThrow(AbdmConsentArtifactError);
    expect(deniedReason(() => ledger.requireAccess("synthetic-consent-7", { at: AT }))).toBe("not_granted");
  });

  it("denies access after a revoked artifact is recorded in the ledger", () => {
    const ledger = new AbdmConsentLedger();
    ledger.applyArtifact(artifact({ consentId: "synthetic-consent-8" }), AT);
    ledger.revoke("synthetic-consent-8", "2026-12-19T10:01:00.000Z");
    expect(deniedReason(() => ledger.requireAccess("synthetic-consent-8", { at: AT }))).toBe("revoked");
  });

  it("does not revive a terminal state with a late grant", () => {
    const denied = applyConsentArtifact(
      initialConsentState("synthetic-consent-9"),
      artifact({ consentId: "synthetic-consent-9", status: "DENIED", grantedAt: undefined }),
      AT,
    );
    expect(() =>
      applyConsentArtifact(denied, artifact({ consentId: "synthetic-consent-9" }), AT),
    ).toThrow(AbdmConsentArtifactError);
  });

  it("digests an artifact independently of key order", () => {
    const original = artifact({ consentId: "synthetic-consent-10" });
    const reordered = Object.fromEntries(Object.entries(original).reverse()) as AbdmConsentArtifact;
    expect(consentArtifactDigest(reordered)).toBe(consentArtifactDigest(original));
    expect(consentArtifactDigest(artifact({ consentId: "synthetic-consent-10", signature: "synthetic-other" }))).not.toBe(
      consentArtifactDigest(original),
    );
  });
});
