import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCaseBrief, type BriefCaseLike } from "./clinicianBrief";

const fullCase: BriefCaseLike = {
  transcriptOriginal: "मुझे सीने में दर्द है और खाँसी भी है",
  redFlagState: "unclear",
  facts: [
    { reviewStatus: "confirmed" },
    { reviewStatus: "edited", confirmed: true },
    { reviewStatus: "drafted", confirmed: false },
    { confirmed: true },
  ],
  unknowns: ["duration_days", "known_allergies"],
  contradictions: ["Patient stopped the medicine last week — confirm with patient?"],
};

describe("buildCaseBrief segment order and content", () => {
  it("emits patientWords, redflag, confirmed, uncertain, questions in order", () => {
    const segments = buildCaseBrief(fullCase);
    expect(segments.map((s) => s.kind)).toEqual([
      "patientWords",
      "redflag",
      "confirmed",
      "uncertain",
      "questions",
    ]);
    // Patient words are the exact stored field, verbatim (no paraphrase).
    expect(segments[0]?.text).toBe(fullCase.transcriptOriginal);
    expect(segments[1]?.text).toBe("Warning signs unclear.");
    // Confirmed count: confirmed + edited + confirmed-flag = 3 of 4.
    expect(segments[2]?.text).toBe("Facts confirmed: 3 of 4.");
    // Uncertainties listed as-is; contradictions verbatim as questions.
    expect(segments[3]?.text).toBe("duration_days; known_allergies");
    expect(segments[4]?.text).toBe("Patient stopped the medicine last week — confirm with patient?");
  });

  it("maps each known red-flag state to its plain sentence and omits unknown states", () => {
    const stateText = (redFlagState: string) =>
      buildCaseBrief({ redFlagState }).find((s) => s.kind === "redflag")?.text;
    expect(stateText("triggered")).toBe("Warning sign answered yes.");
    expect(stateText("unclear")).toBe("Warning signs unclear.");
    expect(stateText("negative_by_explicit_answer")).toBe(
      "Explicit No answers recorded for warning signs.",
    );
    expect(stateText("not_screened")).toBe("Warning signs not asked.");
    expect(stateText("something_else")).toBeUndefined();
    expect(stateText("")).toBeUndefined();
  });

  it("omits empty sources but always reports the confirmed count", () => {
    expect(buildCaseBrief({})).toEqual([{ kind: "confirmed", text: "Facts confirmed: 0 of 0." }]);
    expect(
      buildCaseBrief({ transcriptOriginal: "   ", unknowns: [], contradictions: ["", "  "] }).map((s) => s.kind),
    ).toEqual(["confirmed"]);
  });
});

describe("hard ban: planted fields never leak into the brief", () => {
  it("planted top-level clinical fields and fact values stay out of every segment", () => {
    const planted = {
      ...fullCase,
      diagnosis: "PLANTED_MARKER_DIAGNOSIS",
      treatment: "PLANTED_MARKER_TREATMENT",
      dose: "PLANTED_MARKER_DOSE",
      facts: [
        { reviewStatus: "drafted", confirmed: false, value: "PLANTED_MARKER_FACTVALUE" },
      ],
    } as unknown as BriefCaseLike;
    const joined = buildCaseBrief(planted).map((s) => s.text).join("\n");
    expect(joined).not.toContain("PLANTED_MARKER_DIAGNOSIS");
    expect(joined).not.toContain("PLANTED_MARKER_TREATMENT");
    expect(joined).not.toContain("PLANTED_MARKER_DOSE");
    expect(joined).not.toContain("PLANTED_MARKER_FACTVALUE");
    // Only the allowlisted transcript words appear verbatim.
    expect(joined).toContain(fullCase.transcriptOriginal as string);
  });

  it("builder source contains no banned clinical strings at all", () => {
    const source = readFileSync(new URL("./clinicianBrief.ts", import.meta.url), "utf8").toLowerCase();
    for (const banned of ["diagnosis", "treatment", "dose"]) {
      expect(source).not.toContain(banned);
    }
    expect(source).not.toContain("%");
  });
});
