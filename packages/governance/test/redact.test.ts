import { describe, expect, it } from "vitest";
import { ARNIKO_PACK_REVIEW, redactText, redactionRuleIds } from "../src/redact.js";

describe("Arniko redaction", () => {
  it("marks itself as a machine draft so it is never presented as clinically reviewed", () => {
    expect(ARNIKO_PACK_REVIEW).toBe("machine_draft");
    expect(redactText("no identifiers here").packReview).toBe("machine_draft");
  });

  it("redacts a spaced Aadhaar as one identifier, not as a phone number", () => {
    const result = redactText("Aadhaar 1234 5678 9012 on file");
    expect(result.redacted).toBe("Aadhaar [AADHAAR] on file");
    expect(result.findings).toEqual([{ rule: "aadhaar", count: 1 }]);
  });

  it("redacts an unspaced Aadhaar", () => {
    expect(redactText("987654321098").redacted).toBe("[AADHAAR]");
  });

  it("redacts Indian mobile numbers, with and without a country code", () => {
    expect(redactText("call 9876543210 now").redacted).toBe("call [PHONE] now");
    expect(redactText("call +91 9876543210 now").redacted).toBe("call [PHONE] now");
  });

  it("redacts a PAN", () => {
    expect(redactText("PAN ABCDE1234F issued").redacted).toBe("PAN [PAN] issued");
  });

  it("redacts an e-mail address", () => {
    expect(redactText("write to asha.k@example.org today").redacted).toBe("write to [EMAIL] today");
  });

  it("reports one finding per rule that matched, with counts", () => {
    const result = redactText("9876543210 and 9123456780 or a@b.co");
    expect(result.findings).toEqual([
      { rule: "phone", count: 2 },
      { rule: "email", count: 1 },
    ]);
  });

  it("leaves text with no identifiers untouched", () => {
    const result = redactText("patient reports two days of fever");
    expect(result.redacted).toBe("patient reports two days of fever");
    expect(result.findings).toEqual([]);
  });

  it("documents the rule ids it covers", () => {
    expect(redactionRuleIds()).toEqual(["aadhaar", "pan", "phone", "email"]);
  });
});
