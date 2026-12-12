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
