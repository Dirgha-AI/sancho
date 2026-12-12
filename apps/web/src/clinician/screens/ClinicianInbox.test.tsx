import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClinicianInbox, ageBand, type ClinicianInboxCase } from "./ClinicianInbox";

const NOW = "2026-12-13T12:00:00.000Z";

const cases: ClinicianInboxCase[] = [
  { id: "r-new", name: "Routine New", redFlagState: "not_screened", clinicianStatus: "needs_review", languageTag: "hi", createdAtISO: "2026-12-13T10:00:00.000Z" },
  { id: "e-new", name: "Emergency New", redFlagState: "triggered", clinicianStatus: "needs_review", languageTag: "en", createdAtISO: "2026-12-13T11:30:00.000Z" },
  { id: "u-1", name: "Unclear One", redFlagState: "unclear", clinicianStatus: "needs_review", languageTag: "en", createdAtISO: "2026-12-13T09:00:00.000Z" },
  { id: "e-old", name: "Emergency Old", redFlagState: "triggered", clinicianStatus: "needs_review", languageTag: "hi", createdAtISO: "2026-12-13T08:00:00.000Z" },
];

function countOccurrences(markup: string, needle: string): number {
  return markup.split(needle).length - 1;
}

describe("ClinicianInbox (PR1 shell)", () => {
  it("renders three groups oldest-first with a counts-only pill and no percent", () => {
    const markup = renderToStaticMarkup(
      <ClinicianInbox cases={cases} onOpen={() => undefined} nowISO={NOW} />,
    );
    expect(markup).toContain('data-testid="inbox-pill"');
    expect(markup).toContain("Emergency 2");
    expect(markup).toContain("Needs review 1");
    expect(markup).toContain("Routine 1");
    expect(markup).not.toContain("%");
    // Group sections render in triage order, oldest first within emergency.
    const iEmergency = markup.indexOf('data-testid="group-emergency"');
    const iUnclear = markup.indexOf('data-testid="group-unclear"');
    const iRoutine = markup.indexOf('data-testid="group-routine"');
    expect(iEmergency).toBeGreaterThanOrEqual(0);
    expect(iEmergency).toBeLessThan(iUnclear);
    expect(iUnclear).toBeLessThan(iRoutine);
    expect(markup.indexOf("Emergency Old")).toBeLessThan(markup.indexOf("Emergency New"));
    // Cards carry name, state chip, age band, and the Play brief stub.
    expect(markup).toContain("Play brief");
    expect(countOccurrences(markup, "Play brief")).toBe(4);
    expect(markup).toContain('data-state-chip="triggered"');
    expect(markup).toContain("hours old");
  });

  it("renders plain empty states per group and a zero pill", () => {
    const markup = renderToStaticMarkup(
      <ClinicianInbox cases={[]} onOpen={() => undefined} nowISO={NOW} />,
    );
    expect(markup).toContain("No emergencies.");
    expect(markup).toContain("No unclear cases.");
    expect(markup).toContain("No routine cases.");
    expect(markup).toContain("Emergency 0");
    expect(markup).toContain("Needs review 0");
    expect(markup).toContain("Routine 0");
    expect(markup).not.toContain("%");
    expect(markup).not.toContain("Play brief");
  });

  it("has no approve affordance in PR1 (approval mirror is PR2)", () => {
    const markup = renderToStaticMarkup(
      <ClinicianInbox cases={cases} onOpen={() => undefined} nowISO={NOW} />,
    );
    expect(markup).not.toContain("Approve");
  });

  it("ageBand bands ages from stored timestamps only", () => {
    expect(ageBand("2026-12-13T11:30:00.000Z", NOW)).toBe("Under an hour old");
    expect(ageBand("2026-12-13T09:00:00.000Z", NOW)).toBe("3 hours old");
    expect(ageBand("2026-12-11T12:00:00.000Z", NOW)).toBe("2 days old");
    expect(ageBand("2026-12-01T12:00:00.000Z", NOW)).toBe("7+ days old");
    expect(ageBand(undefined, NOW)).toBe("");
    expect(ageBand("not-a-date", NOW)).toBe("");
  });

  it("PR3: cards with open disputes show a counts-only re-check chip", () => {
    const markup = renderToStaticMarkup(
      <ClinicianInbox
        cases={cases}
        onOpen={() => undefined}
        onPlayBrief={() => undefined}
        nowISO={NOW}
        openDisputeCounts={{ "e-old": 1, "r-new": 2 }}
      />,
    );
    expect(countOccurrences(markup, 'data-testid="dispute-chip"')).toBe(2);
    expect(markup).toContain("1 fact to re-check");
    expect(markup).toContain("2 facts to re-check");
    expect(markup).toContain('data-count="1"');
    expect(markup).toContain('data-count="2"');
    expect(markup).not.toContain("%");
    // Exactly 2 chips for 2 counted cases: uncounted cases carry none.
  });

  it("PR3: without openDisputeCounts no chip renders (PR1 behaviour preserved)", () => {
    const markup = renderToStaticMarkup(
      <ClinicianInbox cases={cases} onOpen={() => undefined} nowISO={NOW} />,
    );
    expect(markup).not.toContain("dispute-chip");
    expect(markup).not.toContain("fact to re-check");
  });
});
