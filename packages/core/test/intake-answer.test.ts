import { describe, expect, it } from "vitest";
import { IntakeAnswer } from "../src/case/schemas.js";
import { createUuidV4 } from "../src/case/ids.js";

describe("F12: intake answers carry a transcript status", () => {
  it("accepts each transcript status from spec 05", () => {
    for (const transcriptStatus of ["none", "waiting", "done", "failed"]) {
      const parsed = IntakeAnswer.safeParse({
        questionId: "q_breathing",
        answer: "yes",
        audioBlobId: createUuidV4(),
        transcriptStatus,
      });
      expect(parsed.success, transcriptStatus).toBe(true);
    }
  });

  it("rejects an answer with no transcript status, so a missing status is never read as done", () => {
    expect(IntakeAnswer.safeParse({ questionId: "q_breathing", answer: "no" }).success).toBe(false);
  });

  it("rejects a transcript status outside the four spec 05 values", () => {
    for (const transcriptStatus of ["routine", "safe", "complete", ""]) {
      expect(
        IntakeAnswer.safeParse({ questionId: "q_breathing", answer: "no", transcriptStatus }).success,
        transcriptStatus,
      ).toBe(false);
    }
  });
});
