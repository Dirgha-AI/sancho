import { describe, expect, it } from "vitest";
import {
  ConsentEdgeV2,
  ConsentRequiredError,
  checkConsent,
  isConsentValid,
  requireConsent,
  withdraw,
  type ConsentEdgeV2 as ConsentEdge,
  type ConsentRequest,
} from "../../src/consent/index.js";

const CASE_ID = "9b2f6c1e-3a4d-4b5c-8d6e-1f2a3b4c5d6e";
const OTHER_CASE_ID = "1c4e8a20-5b6d-4e7f-9a0b-2c3d4e5f6a7b";
const CONSENT_ID = "7d1e5b30-2c4a-4f6b-8e9d-0a1b2c3d4e5f";
const GRANTED_AT = "2026-01-01T00:00:00.000Z";
const EXPIRES_AT = "2026-06-01T00:00:00.000Z";
const AT = "2026-03-01T00:00:00.000Z";

function edge(overrides: Partial<ConsentEdge> = {}): ConsentEdge {
  return {
    consent_id: CONSENT_ID,
    subject_id: "subject-1",
    case_id: CASE_ID,
    granted_by: "subject-1",
    granted_to_provider: "provider-asr",
    purpose: "cloud",
    scope: ["asr", "translate"],
    granted_at: GRANTED_AT,
    expires_at: EXPIRES_AT,
    withdrawn_at: null,
    notice_version: "notice-2026-01",
    evidence_digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
    ...overrides,
  };
}

function request(overrides: Partial<ConsentRequest> = {}): ConsentRequest {
  return {
    purpose: "cloud",
    caseId: CASE_ID,
    provider: "provider-asr",
    at: AT,
    scope: "asr",
    ...overrides,
  };
}

describe("consent gate", () => {
  it("allows a request that matches purpose, case, provider, scope and instant", () => {
    expect(checkConsent(edge(), request())).toEqual({ valid: true });
    expect(isConsentValid(edge(), request())).toBe(true);
  });

  it("accepts every declared purpose when the edge uses the same one", () => {
    for (const purpose of ["care", "cloud", "family", "research", "compute"] as const) {
      expect(checkConsent(edge({ purpose }), request({ purpose }))).toEqual({ valid: true });
    }
  });

  it("denies a purpose mismatch", () => {
    expect(checkConsent(edge({ purpose: "care" }), request())).toEqual({ valid: false, reason: "purpose_mismatch" });
  });

  it("denies a different case even in the same organization", () => {
    expect(checkConsent(edge(), request({ caseId: OTHER_CASE_ID }))).toEqual({
      valid: false,
      reason: "case_mismatch",
    });
  });

  it("denies a different provider", () => {
    expect(checkConsent(edge(), request({ provider: "provider-other" }))).toEqual({
      valid: false,
      reason: "provider_mismatch",
    });
  });

  it("denies at and after the expiry instant", () => {
    expect(checkConsent(edge(), request({ at: EXPIRES_AT }))).toEqual({ valid: false, reason: "expired" });
    expect(checkConsent(edge(), request({ at: "2026-07-01T00:00:00.000Z" }))).toEqual({
      valid: false,
      reason: "expired",
    });
  });

  it("allows a non-expiring edge", () => {
    expect(checkConsent(edge({ expires_at: null }), request({ at: "2030-01-01T00:00:00.000Z" }))).toEqual({
      valid: true,
    });
  });

  it("denies a withdrawn edge, even for an instant before the withdrawal", () => {
    const withdrawn = edge({ withdrawn_at: "2026-02-01T00:00:00.000Z" });
    expect(checkConsent(withdrawn, request())).toEqual({ valid: false, reason: "withdrawn" });
    expect(checkConsent(withdrawn, request({ at: "2026-01-15T00:00:00.000Z" }))).toEqual({
      valid: false,
      reason: "withdrawn",
    });
  });

  it("denies a request before the grant instant", () => {
    expect(checkConsent(edge(), request({ at: "2025-12-31T23:59:59.000Z" }))).toEqual({
      valid: false,
      reason: "not_yet_granted",
    });
  });

  it("denies a scope the edge does not contain", () => {
    expect(checkConsent(edge(), request({ scope: "tts" }))).toEqual({ valid: false, reason: "scope_missing" });
  });

  it("fails closed on a malformed edge or request", () => {
    const badEdge = { ...edge(), case_id: "not-a-uuid" } as unknown as ConsentEdge;
    expect(checkConsent(badEdge, request())).toEqual({ valid: false, reason: "invalid_consent" });
    const badRequest = { ...request(), at: "yesterday" } as unknown as ConsentRequest;
    expect(checkConsent(edge(), badRequest)).toEqual({ valid: false, reason: "invalid_request" });
  });
});

describe("consent withdrawal", () => {
  it("returns a new edge and never mutates the input", () => {
    const original = edge();
    const snapshot = structuredClone(original);
    const withdrawn = withdraw(original, AT);

    expect(withdrawn.withdrawn_at).toBe(AT);
    expect(original).toEqual(snapshot);
    expect(original.withdrawn_at).toBeNull();
    expect(withdrawn).not.toBe(original);
    expect(checkConsent(withdrawn, request())).toEqual({ valid: false, reason: "withdrawn" });
  });

  it("keeps the earliest withdrawal instant", () => {
    const first = withdraw(edge(), AT);
    const second = withdraw(first, "2026-04-01T00:00:00.000Z");
    expect(second.withdrawn_at).toBe(AT);
  });

  it("rejects a withdrawal before the grant instant", () => {
    expect(() => withdraw(edge(), "2025-12-01T00:00:00.000Z")).toThrow("Consent withdrawal failed validation");
  });

  it("rejects a malformed edge or instant", () => {
    expect(() => withdraw({ ...edge(), consent_id: "x" } as unknown as ConsentEdge, AT)).toThrow();
    expect(() => withdraw(edge(), "not-an-instant")).toThrow();
  });
});

describe("ConsentRequiredError", () => {
  it("carries a stable code and reason without echoing identifiers", () => {
    const error = new ConsentRequiredError("provider_mismatch");
    expect(error.code).toBe("consent_required");
    expect(error.reason).toBe("provider_mismatch");
    expect(error.message).toBe("Consent required (provider_mismatch)");
    expect(error.message).not.toContain("provider-asr");
    expect(error.message).not.toContain(CASE_ID);
  });

  it("lets requireConsent return a satisfied edge and throw otherwise", () => {
    const valid = edge();
    expect(requireConsent(valid, request())).toBe(valid);
    expect(() => requireConsent(valid, request({ scope: "tts" }))).toThrow(ConsentRequiredError);
    try {
      requireConsent(valid, request({ scope: "tts" }));
    } catch (error) {
      expect(error).toBeInstanceOf(ConsentRequiredError);
      expect((error as ConsentRequiredError).reason).toBe("scope_missing");
    }
  });
});

describe("ConsentEdgeV2 schema", () => {
  it("accepts a complete edge", () => {
    expect(ConsentEdgeV2.safeParse(edge()).success).toBe(true);
  });

  it("rejects unknown purposes, bad ids, empty scopes, duplicate scopes and impossible instants", () => {
    expect(ConsentEdgeV2.safeParse({ ...edge(), purpose: "marketing" }).success).toBe(false);
    expect(ConsentEdgeV2.safeParse({ ...edge(), consent_id: "not-a-uuid" }).success).toBe(false);
    expect(ConsentEdgeV2.safeParse({ ...edge(), scope: [] }).success).toBe(false);
    expect(ConsentEdgeV2.safeParse({ ...edge(), scope: ["asr", "asr"] }).success).toBe(false);
    expect(ConsentEdgeV2.safeParse({ ...edge(), expires_at: "2025-01-01T00:00:00.000Z" }).success).toBe(false);
    expect(ConsentEdgeV2.safeParse({ ...edge(), withdrawn_at: "2025-01-01T00:00:00.000Z" }).success).toBe(false);
  });

  it("rejects a coerced boolean or missing boundary field", () => {
    const { evidence_digest: _omitted, ...withoutDigest } = edge();
    expect(ConsentEdgeV2.safeParse(withoutDigest).success).toBe(false);
    expect(ConsentEdgeV2.safeParse({ ...edge(), scope: "asr" }).success).toBe(false);
    expect(ConsentEdgeV2.safeParse({ ...edge(), extra: true }).success).toBe(false);
  });
});

describe("research personal scope (Lab gate shape)", () => {
  // The Lab asks for purpose `research` with scope `research_personal`.
  // `research_personal` is a scope value, not a purpose: the purpose enum has no such entry.
  const researchEdge = (): ConsentEdge => edge({ purpose: "research", scope: ["research_personal"] });
  const researchRequest = (overrides: Partial<ConsentRequest> = {}): ConsentRequest =>
    request({ purpose: "research", scope: "research_personal", ...overrides });

  it("allows purpose research with scope research_personal", () => {
    expect(checkConsent(researchEdge(), researchRequest())).toEqual({ valid: true });
    expect(isConsentValid(researchEdge(), researchRequest())).toBe(true);
  });

  it("rejects research_personal as a purpose", () => {
    expect(ConsentEdgeV2.safeParse({ ...researchEdge(), purpose: "research_personal" }).success).toBe(false);
    expect(
      checkConsent(researchEdge(), { ...researchRequest(), purpose: "research_personal" } as unknown as ConsentRequest),
    ).toEqual({ valid: false, reason: "invalid_request" });
  });

  it("denies a cloud-purpose edge asked for research_personal research", () => {
    expect(checkConsent(edge({ purpose: "cloud", scope: ["research_personal"] }), researchRequest())).toEqual({
      valid: false,
      reason: "purpose_mismatch",
    });
  });

  it("denies a research edge whose scope does not contain research_personal", () => {
    expect(checkConsent(edge({ purpose: "research", scope: ["care-delivery"] }), researchRequest())).toEqual({
      valid: false,
      reason: "scope_missing",
    });
  });

  it("denies a withdrawn research_personal edge even before the withdrawal instant", () => {
    const withdrawn = edge({
      purpose: "research",
      scope: ["research_personal"],
      withdrawn_at: "2026-02-01T00:00:00.000Z",
    });
    expect(checkConsent(withdrawn, researchRequest({ at: "2026-01-15T00:00:00.000Z" }))).toEqual({
      valid: false,
      reason: "withdrawn",
    });
  });
});
