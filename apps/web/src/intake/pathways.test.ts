import { describe, expect, it } from "vitest";
import { getPathway, ILLNESS_PATHWAYS, KAMLA_DEVI_DEMO, pathwayToQuestions, pickLangText } from "./pathways";

describe("public-health illness pathways", () => {
  it("provides three real primary-care pathways with English and Hindi text", () => {
    expect(ILLNESS_PATHWAYS.map((p) => p.id)).toEqual(["fever_cough", "stomach_ors", "bp_sugar"]);
    for (const pathway of ILLNESS_PATHWAYS) {
      expect(pathway.title.en.length).toBeGreaterThan(5);
      expect(pathway.title.hi.length).toBeGreaterThan(5);
      expect(pathway.interimCareSteps.length).toBeGreaterThanOrEqual(3);
      expect(pathway.urgentSigns.length).toBeGreaterThanOrEqual(3);
      expect(pathway.questions[0]?.id).toBe("q_breathing");
      expect(pathway.questions[1]?.id).toBe("q_chest_pain");
    }
  });

  it("maps pathway questions cleanly to QuestionSpec preserving red flags first", () => {
    const specs = pathwayToQuestions(getPathway("fever_cough"));
    expect(specs[0]?.group).toBe("red_flag");
    expect(specs[1]?.group).toBe("red_flag");
    expect(specs.some((q) => q.id === "q_complaint")).toBe(true);
  });

  it("includes practical non-diagnostic guidance and Kamla Devi synthetic demo preset", () => {
    expect(KAMLA_DEVI_DEMO.pathwayId).toBe("fever_cough");
    expect(KAMLA_DEVI_DEMO.spokenTranscript).toContain("chakkar");
    expect(pickLangText(getPathway("stomach_ors").title, "hi")).toContain("पेट");
    expect(pickLangText(getPathway("stomach_ors").title, "en")).toContain("Stomach");
  });
});
