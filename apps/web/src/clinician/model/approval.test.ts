import { describe, expect, it } from "vitest";
import { approvalErrorMessage } from "./approval";

const text = (key: string): string => `catalog:${key}`;
const MARKER = "raw-secret-marker-do-not-show";

describe("approvalErrorMessage (X23 plain approval errors)", () => {
  it("maps internal incomplete-approval errors to the incomplete catalog text", () => {
    expect(approvalErrorMessage(new Error(`incomplete_approval:medicineName ${MARKER}`), text)).toBe(
      "catalog:clinicianCase.approvalIncomplete",
    );
  });

  it("maps a missing case to the case-not-found catalog text", () => {
    expect(approvalErrorMessage(new Error("case not found"), text)).toBe(
      "catalog:clinicianCase.approvalCaseNotFound",
    );
  });

  it("collapses unknown errors and non-Errors to the generic text, never echoing the raw message", () => {
    const fromError = approvalErrorMessage(new Error(MARKER), text);
    const fromString = approvalErrorMessage(MARKER, text);
    const fromObject = approvalErrorMessage({ message: MARKER }, text);
    for (const mapped of [fromError, fromString, fromObject]) {
      expect(mapped).toBe("catalog:clinicianCase.approvalFailed");
      expect(mapped).not.toContain(MARKER);
    }
  });
});
