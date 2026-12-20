import { redactText } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { consentAuditEvent, serializeConsentAuditLine } from "./consentAudit";

describe("privacy-safe consent audit lines", () => {
  it("projects only the allowlisted consent fields and drops injected PHI", () => {
    const polluted = {
      kind: "microphone" as const,
      granted: false,
      language: "hi",
      recordedAtISO: "2026-12-19T10:00:00.000Z",
      textVersion: "dpdp-notice-v1",
      patientName: "SYNTH-PATIENT-NAME",
      phone: "SYNTH-PHONE-9876543210",
      transcript: "SYNTH-TRANSCRIPT",
      aadhaar: "1234 5678 9012",
      email: "synth@example.org",
    };
    const line = serializeConsentAuditLine("consent_withdrawn", polluted);
    expect(JSON.parse(line)).toEqual({
      event: "consent_withdrawn",
      kind: "microphone",
      granted: false,
      language: "hi",
      noticeVersion: "dpdp-notice-v1",
      atISO: "2026-12-19T10:00:00.000Z",
    });
    expect(line).not.toContain("SYNTH-");
    expect(line).not.toContain("1234 5678 9012");
    expect(line).not.toContain("synth@example.org");
  });

  it("defaults a missing notice version to unknown rather than guessing", () => {
    const event = consentAuditEvent("consent_recorded", {
      kind: "camera",
      granted: true,
      language: "en",
      recordedAtISO: "2026-12-19T10:00:00.000Z",
    });
    expect(event.noticeVersion).toBe("unknown");
  });

  it("redacts structured identifiers before a free-text privacy note is logged", () => {
    const result = redactText("Synthetic note: Aadhaar 1234 5678 9012, phone +91 9876543210, PAN ABCDE1234F, email asha.k@example.org");
    expect(result.redacted).not.toContain("1234 5678 9012");
    expect(result.redacted).not.toContain("9876543210");
    expect(result.redacted).not.toContain("ABCDE1234F");
    expect(result.redacted).not.toContain("asha.k@example.org");
    expect(result.packReview).toBe("machine_draft");
  });
});
