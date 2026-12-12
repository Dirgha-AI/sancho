import { describe, expect, it } from "vitest";
import {
  appendWhoViewedEntry,
  canApprove,
  canExport,
  canGrantAct,
  canPerform,
  canSeeEvidence,
  canViewSummary,
  consultantExpiresAtISO,
  createUuidV4,
  defaultContributeOptIns,
  eighteenthBirthdayISO,
  grantStatus,
  minorTransitionAt,
  parseFamilyVault,
  parseShareGrant,
  parseWhoViewedEntry,
  withContributeOptIn,
  type ContributeOptIns,
  type GrantStatus,
  type ShareAction,
  type ShareScope,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// Fixtures (synthetic subjects only)
// ---------------------------------------------------------------------------

const SUBJECT = "synthetic-patient";
const OTHER = "synthetic-other";

function member(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: createUuidV4(),
    subjectId: "synthetic-spouse",
    relation: "spouse",
    displayName: "Synthetic Spouse",
    ...overrides,
  };
}

function vault(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: createUuidV4(), ownerSubjectId: SUBJECT, members: [member()], ...overrides };
}

function grant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: createUuidV4(),
    subjectId: SUBJECT,
    granteeId: OTHER,
    scope: "caregiver",
    createdAtISO: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Permission matrix — exhaustive: 3 scopes × 3 statuses × 4 actions
// ---------------------------------------------------------------------------

const SCOPES: readonly ShareScope[] = ["caregiver", "friend", "consultant"];
const STATUSES: readonly GrantStatus[] = ["active", "revoked", "expired"];
const ACTIONS: readonly ShareAction[] = ["viewSummary", "viewEvidence", "export", "approve"];

// Independently restated expectation table (not derived from the implementation).
const EXPECTED: Record<ShareScope, Record<GrantStatus, Record<ShareAction, boolean>>> = {
  caregiver: {
    active: { viewSummary: true, viewEvidence: false, export: false, approve: false },
    revoked: { viewSummary: false, viewEvidence: false, export: false, approve: false },
    expired: { viewSummary: false, viewEvidence: false, export: false, approve: false },
  },
  friend: {
    active: { viewSummary: true, viewEvidence: false, export: false, approve: false },
    revoked: { viewSummary: false, viewEvidence: false, export: false, approve: false },
    expired: { viewSummary: false, viewEvidence: false, export: false, approve: false },
  },
  consultant: {
    active: { viewSummary: false, viewEvidence: true, export: false, approve: false },
    revoked: { viewSummary: false, viewEvidence: false, export: false, approve: false },
    expired: { viewSummary: false, viewEvidence: false, export: false, approve: false },
  },
};

describe("permission matrix (exhaustive)", () => {
  it("canPerform matches the full 3×3×4 table", () => {
    for (const scope of SCOPES) {
      for (const status of STATUSES) {
        for (const action of ACTIONS) {
          expect(canPerform(scope, status, action), `${scope}/${status}/${action}`).toBe(
            EXPECTED[scope][status][action],
          );
        }
      }
    }
  });

  it("named helpers agree with canPerform everywhere; export/approve never allowed", () => {
    for (const scope of SCOPES) {
      for (const status of STATUSES) {
        expect(canViewSummary(scope, status)).toBe(canPerform(scope, status, "viewSummary"));
        expect(canSeeEvidence(scope, status)).toBe(canPerform(scope, status, "viewEvidence"));
        expect(canExport(scope, status)).toBe(false);
        expect(canApprove(scope, status)).toBe(false);
      }
    }
  });

  it("unknown runtime scope/status fails closed", () => {
    expect(canPerform("admin" as never, "active", "viewSummary")).toBe(false);
    expect(canViewSummary("caregiver", "pending" as never)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// grantStatus boundaries (1-second resolution)
// ---------------------------------------------------------------------------

describe("grantStatus derived status", () => {
  const EXPIRY = "2027-01-08T00:00:00.000Z";

  it("expiry boundary: active 1s before, expired at and after the instant", () => {
    const g = { expiresAtISO: EXPIRY };
    expect(grantStatus(g, "2027-01-07T23:59:59.000Z")).toBe("active");
    expect(grantStatus(g, EXPIRY)).toBe("expired");
    expect(grantStatus(g, "2027-01-08T00:00:01.000Z")).toBe("expired");
  });

  it("revoke immediacy: active 1s before revokedAtISO, revoked at it; revoked outranks expired", () => {
    const g = { revokedAtISO: "2026-06-01T12:00:00.000Z", expiresAtISO: EXPIRY };
    expect(grantStatus(g, "2026-06-01T11:59:59.000Z")).toBe("active");
    expect(grantStatus(g, "2026-06-01T12:00:00.000Z")).toBe("revoked");
    expect(grantStatus(g, "2027-06-01T00:00:00.000Z")).toBe("revoked");
  });

  it("no expiry/revoke stays active; invalid now throws", () => {
    expect(grantStatus({}, "2999-01-01T00:00:00.000Z")).toBe("active");
    expect(() => grantStatus({}, "junk")).toThrow(/invalid now instant/);
  });

  it("consultant 7-day hard expiry via canGrantAct (T+6d views, T+7d refused)", () => {
    const created = "2026-01-01T00:00:00.000Z";
    expect(consultantExpiresAtISO(created)).toBe("2026-01-08T00:00:00.000Z");
    const g = { scope: "consultant" as const, expiresAtISO: consultantExpiresAtISO(created) };
    expect(canGrantAct(g, "viewEvidence", "2026-01-07T00:00:00.000Z")).toBe(true);
    expect(canGrantAct(g, "viewEvidence", "2026-01-08T00:00:00.000Z")).toBe(false);
    expect(canGrantAct(g, "export", "2026-01-02T00:00:00.000Z")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

describe("validators refuse malformed records", () => {
  it("accepts a well-formed vault and grant", () => {
    expect(parseFamilyVault(vault()).members).toHaveLength(1);
    expect(parseShareGrant(grant()).scope).toBe("caregiver");
  });

  it("refuses self-grants, unknown scopes, and incoherent timestamps", () => {
    expect(() => parseShareGrant(grant({ granteeId: SUBJECT }))).toThrow();
    expect(() => parseShareGrant(grant({ scope: "admin" }))).toThrow();
    expect(() =>
      parseShareGrant(grant({ expiresAtISO: "2026-01-01T00:00:00.000Z" })),
    ).toThrow(); // expiry must be after creation
    expect(() =>
      parseShareGrant(grant({ revokedAtISO: "2025-12-31T23:59:59.000Z" })),
    ).toThrow(); // revoked before created
    expect(() => parseShareGrant(grant({ unexpected: true }))).toThrow();
  });

  it("refuses vault owner-as-member, duplicate subjects/ids, bad relations and dates", () => {
    expect(() => parseFamilyVault(vault({ members: [member({ subjectId: SUBJECT })] }))).toThrow();
    const m1 = member();
    expect(() =>
      parseFamilyVault(vault({ members: [m1, member({ subjectId: "synthetic-spouse" })] })),
    ).toThrow(); // duplicate subject (and distinct id)
    expect(() =>
      parseFamilyVault(vault({ members: [m1, member({ id: m1.id, subjectId: "synthetic-other-subject" })] })),
    ).toThrow(); // duplicate id
    expect(() => parseFamilyVault(vault({ members: [member({ relation: "cousin" })] }))).toThrow();
    expect(() => parseFamilyVault(vault({ members: [member({ dateOfBirth: "2023-02-29" })] }))).toThrow();
    expect(
      parseFamilyVault(vault({ members: [member({ dateOfBirth: "2024-02-29" })] })).members[0]?.dateOfBirth,
    ).toBe("2024-02-29");
  });
});

// ---------------------------------------------------------------------------
// Contribute opt-ins: independence (structural, all combinations)
// ---------------------------------------------------------------------------

describe("contribute opt-ins are independent toggles", () => {
  it("defaults everything OFF", () => {
    expect(defaultContributeOptIns()).toEqual({
      careResearch: false,
      screeningTest: false,
      familyCascadeInvite: false,
    });
  });

  it("toggling any tier never affects the others, over all 8 combinations", () => {
    const tiers = ["careResearch", "screeningTest", "familyCascadeInvite"] as const;
    for (let mask = 0; mask < 8; mask += 1) {
      const base: ContributeOptIns = {
        careResearch: Boolean(mask & 1),
        screeningTest: Boolean(mask & 2),
        familyCascadeInvite: Boolean(mask & 4),
      };
      const snapshot = { ...base };
      for (const tier of tiers) {
        for (const value of [true, false]) {
          const next = withContributeOptIn(base, tier, value);
          expect(next).not.toBe(base);
          expect(Object.keys(next).sort()).toEqual([...tiers].sort());
          expect(next[tier]).toBe(value);
          for (const other of tiers) {
            if (other !== tier) expect(next[other]).toBe(base[other]);
          }
          expect(base).toEqual(snapshot); // input never mutated
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Minor → adult transition (UTC midnight boundary, inclusive)
// ---------------------------------------------------------------------------

describe("minor transition derivation", () => {
  it("18th birthday is 00:00:00 UTC on the date; that exact instant is already adult", () => {
    expect(eighteenthBirthdayISO("2008-03-15")).toBe("2026-03-15T00:00:00.000Z");
    // 1s before the boundary: still in the notice window, access not yet ended.
    expect(minorTransitionAt("2008-03-15", "2026-03-14T23:59:59.000Z")).toMatchObject({
      status: "notice_window",
      parentAccessEnded: false,
    });
    expect(minorTransitionAt("2008-03-15", "2026-03-15T00:00:00.000Z")).toMatchObject({
      status: "adult",
      parentAccessEnded: true,
    });
  });

  it("notice window starts 6 months before the 18th birthday", () => {
    expect(minorTransitionAt("2008-03-15", "2025-09-14T23:59:59.000Z").status).toBe("minor");
    expect(minorTransitionAt("2008-03-15", "2025-09-15T00:00:00.000Z").status).toBe("notice_window");
  });

  it("Feb-29 birthdays land on Mar-1 in non-leap years (documented rollover)", () => {
    expect(eighteenthBirthdayISO("2008-02-29")).toBe("2026-03-01T00:00:00.000Z");
    expect(minorTransitionAt("2008-02-29", "2026-02-28T23:59:59.000Z").parentAccessEnded).toBe(false);
    expect(minorTransitionAt("2008-02-29", "2026-03-01T00:00:00.000Z").parentAccessEnded).toBe(true);
  });

  it("rejects impossible birth dates", () => {
    expect(() => minorTransitionAt("2023-02-29", "2026-01-01T00:00:00.000Z")).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Who-viewed log builder
// ---------------------------------------------------------------------------

describe("who-viewed log builder", () => {
  const e1 = parseWhoViewedEntry({ viewerId: OTHER, scope: "caregiver", atISO: "2026-01-02T10:00:00.000Z" });
  const e2 = parseWhoViewedEntry({ viewerId: OTHER, scope: "caregiver", atISO: "2026-01-02T11:00:00.000Z" });

  it("appends immutably, preserves order, and dedupes exact retries (same reference)", () => {
    const empty: readonly typeof e1[] = [];
    const one = appendWhoViewedEntry(empty, e1);
    expect(one).toHaveLength(1);
    expect(empty).toHaveLength(0);
    expect(appendWhoViewedEntry(one, e1)).toBe(one); // exact duplicate: unchanged
    const two = appendWhoViewedEntry(one, e2); // same viewer/scope, new instant: new row
    expect(two.map((row) => row.atISO)).toEqual([e1.atISO, e2.atISO]);
    expect(one).toHaveLength(1);
  });

  it("refuses malformed entries at parse time", () => {
    expect(() => parseWhoViewedEntry({ viewerId: "", scope: "caregiver", atISO: "2026-01-02T10:00:00.000Z" })).toThrow();
    expect(() => parseWhoViewedEntry({ viewerId: OTHER, scope: "admin", atISO: "2026-01-02T10:00:00.000Z" })).toThrow();
  });
});
