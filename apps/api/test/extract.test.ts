import { createUuidV4 } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { toReportedFacts } from "../src/extract.js";
import type { RawCandidate } from "../src/providers/types.js";

const transcript = "Synthetic patient: I take one test tablet each morning.";
const answerId = createUuidV4();

function candidate(overrides: Partial<RawCandidate> = {}): RawCandidate {
  return { key: "dosing_time", value: "each morning", span: "each morning", source: "patient_audio", ...overrides };
}

describe("toReportedFacts", () => {
  it("keeps a candidate whose span is verbatim in the transcript, as an unconfirmed draft with its evidence", () => {
    const result = toReportedFacts({
      transcript,
      language: "en",
      candidates: [candidate()],
      newId: createUuidV4,
      answerId,
    });

    expect(result.meta).toEqual({ received: 1, dropped: 0 });
    const start = transcript.indexOf("each morning");
    expect(result.facts).toEqual([
      expect.objectContaining({
        key: "dosing_time",
        value: "each morning",
        source: "patient_audio",
        confirmed: false,
        language: "en",
        originalText: "each morning",
        draftLabel: "AI-drafted",
        reviewStatus: "drafted",
        evidenceRef: {
          answerId,
          span: { start, end: start + "each morning".length, text: "each morning" },
        },
      }),
    ]);
  });

  it("drops a candidate whose span is not in the transcript and counts it", () => {
    const result = toReportedFacts({
      transcript,
      language: "en",
      candidates: [candidate({ span: "twice a day" }), candidate()],
      newId: createUuidV4,
      answerId,
    });

    expect(result.meta).toEqual({ received: 2, dropped: 1 });
    expect(result.facts).toHaveLength(1);
  });

  it("drops a patient-sourced candidate when no answer ID is given, because its evidence cannot be linked", () => {
    const result = toReportedFacts({
      transcript,
      language: "en",
      candidates: [candidate()],
      newId: createUuidV4,
    });

    expect(result.facts).toHaveLength(0);
    expect(result.meta).toEqual({ received: 1, dropped: 1 });
  });

  it("drops a candidate whose source a model may not name", () => {
    const result = toReportedFacts({
      transcript,
      language: "en",
      candidates: [candidate({ source: "clinician" })],
      newId: createUuidV4,
      answerId,
    });

    expect(result.facts).toHaveLength(0);
    expect(result.meta.dropped).toBe(1);
  });

  it("ignores urgency, diagnosis, triage and red-flag keys, and never sets a red-flag field", () => {
    const polluted = {
      ...candidate(),
      urgency: "emergency",
      diagnosis: "SYNTHETIC-DIAGNOSIS",
      triage: "routine",
      redFlag: true,
    } as unknown as RawCandidate;

    const result = toReportedFacts({ transcript, language: "en", candidates: [polluted], newId: createUuidV4, answerId });
    const [fact] = result.facts;

    expect(Object.keys(fact ?? {}).sort()).toEqual(
      [
        "confirmed",
        "draftLabel",
        "evidenceRef",
        "id",
        "key",
        "language",
        "originalText",
        "packId",
        "packReviewState",
        "reviewStatus",
        "source",
        "value",
      ].sort(),
    );
    expect(JSON.stringify(result)).not.toContain("SYNTHETIC-DIAGNOSIS");
  });

  it("F1: names the language pack that produced the fact, and null when no pack covers the language", () => {
    const covered = toReportedFacts({
      transcript,
      language: "hi-Latn",
      candidates: [candidate()],
      newId: createUuidV4,
      answerId,
    });
    expect(covered.facts[0]).toMatchObject({ packId: "hi-Latn", packReviewState: "machine_draft" });

    const uncovered = toReportedFacts({ transcript, language: "en", candidates: [candidate()], newId: createUuidV4, answerId });
    expect(uncovered.facts[0]).toMatchObject({ packId: null, packReviewState: null });
  });

  it("drops a candidate whose key names a red flag, diagnosis, triage or urgency in any letter case", () => {
    const keys = ["redFlag", "red_flag", "RED-FLAG", "urgency", "Diagnosis", "triage"];
    const result = toReportedFacts({
      transcript,
      language: "en",
      candidates: keys.map((key) => candidate({ key })),
      newId: createUuidV4,
      answerId,
    });

    expect(result.facts).toHaveLength(0);
    expect(result.meta).toEqual({ received: keys.length, dropped: keys.length });
  });
});
