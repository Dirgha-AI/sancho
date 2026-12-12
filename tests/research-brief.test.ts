import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RESEARCH_BRIEF_DEMO } from "../apps/web/src/research/researchBrief";

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/research-brief.example.json", import.meta.url)), "utf8"),
) as unknown;

describe("research brief fixture", () => {
  it("matches the copy bundled with the web screen exactly", () => {
    expect(RESEARCH_BRIEF_DEMO).toEqual(fixture);
  });

  it("is labelled replay/synthetic with blocking safety literals", () => {
    const brief = RESEARCH_BRIEF_DEMO;
    expect(brief.synthetic).toBe(true);
    expect(brief.label).toBe("REPLAY - recorded synthetic example");
    expect(brief.safety).toMatchObject({
      diagnostic: false,
      prescription: false,
      clinicalAuthority: false,
      synthetic: true,
      requiresClinicianVerification: true,
    });
    expect(brief.caseRef).toMatch(/^case_[a-z0-9]+$/);
    expect(brief.snapshot.neverLeaves).toEqual(
      expect.arrayContaining(["name", "phone number", "email", "government IDs"]),
    );
  });

  it("asserts no invented symptom duration; duration is a clinician question", () => {
    const brief = RESEARCH_BRIEF_DEMO;
    // This is a generic replay case, not composite-001-derived data, so no
    // dossier readings (2 weeks / 6 months) belong here. The invented
    // "about three months" must never ship in src or fixtures.
    expect(JSON.stringify(brief).toLowerCase()).not.toContain("about three months");
    const shippedSources = [
      readFileSync(fileURLToPath(new URL("../apps/web/src/research/researchBrief.ts", import.meta.url)), "utf8"),
      readFileSync(fileURLToPath(new URL("../fixtures/research-brief.example.json", import.meta.url)), "utf8"),
    ];
    for (const source of shippedSources) {
      expect(source.toLowerCase()).not.toContain("about three months");
    }
    expect(brief.snapshot.wouldLeave.durationInPatientWords).toBe(
      "for some time now - doctor will confirm duration",
    );
    expect(brief.clinicianQuestions).toContain("How long have you felt tired and thirsty?");
    // The demo case genuinely records no age data: keep the honest
    // "not recorded" instead of fabricating a band.
    expect(brief.ageBand).toBeNull();
    expect(brief.snapshot.wouldLeave.ageBand).toBe("not recorded");
  });

  it("claims no real literature: every paper is invented and marked synthetic", () => {
    for (const paper of RESEARCH_BRIEF_DEMO.papers) {
      expect(paper.synthetic).toBe(true);
      expect(paper.id).toMatch(/^synthetic-[a-z0-9]+-\d+$/);
      expect(paper.title).toContain("synthetic");
    }
    const cited = new Set(
      RESEARCH_BRIEF_DEMO.candidates.flatMap((candidate) => [
        ...candidate.supports.map((item) => item.citation),
        ...candidate.contradicts.map((item) => item.citation),
      ]),
    );
    const paperIds = new Set(RESEARCH_BRIEF_DEMO.papers.map((paper) => paper.id));
    expect([...cited].every((id) => paperIds.has(id))).toBe(true);
  });
});
