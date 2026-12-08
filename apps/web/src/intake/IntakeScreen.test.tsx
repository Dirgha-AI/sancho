import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { questionViewKey } from "./IntakeScreen";

/**
 * QuestionView is reused across questions, so any per-question state it holds
 * (recorder, level, remaining time, recorder error) survives a question change
 * unless the element's key changes. These tests pin the key's contract: it must
 * change whenever the visible question changes, and stay stable otherwise.
 */
describe("question view remount key", () => {
  it("is stable for the same pathway, question and occurrence", () => {
    expect(questionViewKey("fever_cough", "q_note", 2)).toBe(questionViewKey("fever_cough", "q_note", 2));
  });

  it("changes when the pathway changes", () => {
    expect(questionViewKey("fever_cough", "q_note", 0)).not.toBe(questionViewKey("stomach_ors", "q_note", 0));
  });

  it("changes when the question changes", () => {
    expect(questionViewKey("fever_cough", "q_note", 1)).not.toBe(questionViewKey("fever_cough", "q_breathing", 1));
  });

  it("changes when the same question id occurs at a different position", () => {
    expect(questionViewKey("fever_cough", "q_note", 1)).not.toBe(questionViewKey("fever_cough", "q_note", 2));
  });

  it("is passed to QuestionView, so a question change remounts the surface", () => {
    const source = readFileSync(fileURLToPath(new URL("./IntakeScreen.tsx", import.meta.url)), "utf8");

    expect(source).toMatch(/<QuestionView\b[^>]*\bkey=\{questionViewKey\(/s);
  });
});
