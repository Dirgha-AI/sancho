import { describe, expect, it } from "vitest";
import { deriveVisitSummary, KAMLA_SCRIPT, lineText } from "./kamlaScript";

describe("Kamla demo script", () => {
  it("alternates Kamala and Sancho, starting with Kamala and ending with Sancho", () => {
    expect(KAMLA_SCRIPT.length).toBe(8);
    KAMLA_SCRIPT.forEach((line, index) => {
      expect(line.role).toBe(index % 2 === 0 ? "kamala" : "agent");
    });
    expect(KAMLA_SCRIPT[0]?.role).toBe("kamala");
    expect(KAMLA_SCRIPT.at(-1)?.role).toBe("agent");
  });

  it("has both language versions for every line", () => {
    for (const line of KAMLA_SCRIPT) {
      expect(line.textEn.trim().length).toBeGreaterThan(0);
      expect(line.textHi.trim().length).toBeGreaterThan(0);
      expect(lineText(line, false)).toBe(line.textEn);
      expect(lineText(line, true)).toBe(line.textHi);
    }
  });

  it("puts structured facts only on patient turns", () => {
    for (const line of KAMLA_SCRIPT) {
      if (line.role === "agent") expect(line.facts).toBeUndefined();
    }
  });

  it("has Sancho ask and summarise without prescribing or diagnosing", () => {
    const agentText = KAMLA_SCRIPT.filter((line) => line.role === "agent")
      .map((line) => line.textEn.toLowerCase())
      .join(" ");
    expect(agentText).not.toMatch(/prescrib|diagnos|\bmg\b/);
  });
});

describe("deriveVisitSummary", () => {
  it("is empty before any turn is played", () => {
    expect(deriveVisitSummary([])).toEqual({
      presentingProblem: "",
      onset: "",
      medicinesTaken: [],
      allergies: "",
      redFlags: "",
      noteForDoctor: "",
    });
  });

  it("grows as turns play and records the patient's own medicine statement", () => {
    const afterFirst = deriveVisitSummary(KAMLA_SCRIPT.slice(0, 1));
    expect(afterFirst.onset).toBe("since yesterday evening");
    expect(afterFirst.medicinesTaken).toEqual([]);
    expect(afterFirst.noteForDoctor).toContain("since yesterday evening");

    const full = deriveVisitSummary(KAMLA_SCRIPT);
    expect(full.presentingProblem).toContain("Mild fever");
    expect(full.medicinesTaken.join(" ")).toContain("Paracetamol");
    expect(full.allergies).toContain("No known allergy");
    expect(full.redFlags).toContain("No breathlessness");
    expect(full.noteForDoctor).toContain("Medicines taken by the patient, as stated");
  });

  it("never turns a stated medicine into advice or a dose", () => {
    const full = deriveVisitSummary(KAMLA_SCRIPT);
    expect(full.medicinesTaken.length).toBeGreaterThan(0);
    for (const medicine of full.medicinesTaken) {
      expect(medicine).toContain("patient's own statement");
      expect(medicine).not.toMatch(/\bmg\b|dose|you should take/i);
    }
  });
});
