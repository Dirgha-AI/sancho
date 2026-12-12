import { describe, expect, it } from "vitest";
import { countsPill, groupCases, isEmergencyCase, type TriageCaseLike } from "./clinicianTriage";

const kase = (overrides: Partial<TriageCaseLike> & { id: string }): TriageCaseLike => ({
  clinicianStatus: "needs_review",
  ...overrides,
});

describe("groupCases", () => {
  it("groups triggered, unclear, and routine cases, oldest first within each group", () => {
    const groups = groupCases([
      kase({ id: "routine-new", redFlagState: "negative_by_explicit_answer", createdAtISO: "2026-12-13T10:00:00.000Z" }),
      kase({ id: "emerg-new", redFlagState: "triggered", createdAtISO: "2026-12-13T11:00:00.000Z" }),
      kase({ id: "unclear-only", redFlagState: "unclear", createdAtISO: "2026-12-13T09:00:00.000Z" }),
      kase({ id: "emerg-old", redFlagState: "triggered", createdAtISO: "2026-12-13T08:00:00.000Z" }),
      kase({ id: "routine-old", redFlagState: "not_screened", createdAtISO: "2026-12-13T07:00:00.000Z" }),
    ]);
    expect(groups.emergency.map((c) => c.id)).toEqual(["emerg-old", "emerg-new"]);
    expect(groups.unclear.map((c) => c.id)).toEqual(["unclear-only"]);
    expect(groups.routine.map((c) => c.id)).toEqual(["routine-old", "routine-new"]);
  });

  it("emergency path flag wins over a non-triggered state", () => {
    const flagged: TriageCaseLike = kase({ id: "flagged", redFlagState: "unclear", emergencyRouted: true });
    expect(isEmergencyCase(flagged)).toBe(true);
    const groups = groupCases([flagged, kase({ id: "explicit", emergency: true, redFlagState: "not_screened" })]);
    expect(groups.emergency.map((c) => c.id).sort()).toEqual(["explicit", "flagged"]);
    expect(groups.unclear).toEqual([]);
  });

  it("excludes cases not awaiting review when a status is present", () => {
    const groups = groupCases([
      kase({ id: "approved", clinicianStatus: "approved", redFlagState: "triggered" }),
      kase({ id: "draft", clinicianStatus: "draft", redFlagState: "unclear" }),
      kase({ id: "waiting", redFlagState: "unclear" }),
      // No status field at all: treated as inbox-eligible (minimal case shapes).
      { id: "nostatus", redFlagState: "not_screened" },
    ]);
    expect(groups.emergency).toEqual([]);
    expect(groups.unclear.map((c) => c.id)).toEqual(["waiting"]);
    expect(groups.routine.map((c) => c.id)).toEqual(["nostatus"]);
  });

  it("is deterministic on equal timestamps (id tie-break) and handles empty input", () => {
    const groups = groupCases([
      kase({ id: "b", redFlagState: "triggered", createdAtISO: "2026-12-13T08:00:00.000Z" }),
      kase({ id: "a", redFlagState: "triggered", createdAtISO: "2026-12-13T08:00:00.000Z" }),
    ]);
    expect(groups.emergency.map((c) => c.id)).toEqual(["a", "b"]);
    expect(groupCases([])).toEqual({ emergency: [], unclear: [], routine: [] });
  });
});

describe("countsPill", () => {
  it("returns plain number counts that always sum to the total", () => {
    const groups = groupCases([
      kase({ id: "e1", redFlagState: "triggered" }),
      kase({ id: "e2", emergencyRouted: true }),
      kase({ id: "u1", redFlagState: "unclear" }),
      kase({ id: "r1", redFlagState: "not_screened" }),
    ]);
    const pill = countsPill(groups);
    expect(pill).toEqual({ emergency: 2, unclear: 1, routine: 1, total: 4 });
    expect(pill.emergency + pill.unclear + pill.routine).toBe(pill.total);
    for (const value of Object.values(pill)) {
      expect(typeof value).toBe("number");
    }
    expect(JSON.stringify(pill)).not.toContain("%");
  });

  it("counts empty groups as zero", () => {
    expect(countsPill(groupCases([]))).toEqual({ emergency: 0, unclear: 0, routine: 0, total: 0 });
  });
});
