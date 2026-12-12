import { describe, expect, it } from "vitest";
import {
  PHI_FIELD_NAMES,
  isPhiFieldName,
  normalizePhiFieldName,
} from "../../src/privacy/phi-fields.js";
import {
  PhiScanError,
  assertNoPhiInAnswerText,
  assertNoPhiInJobText,
  scanForPhi,
  validateAnswerText,
  validateJobText,
  type PhiFinding,
} from "../../src/privacy/phi-scan.js";

/**
 * Content-level PHI scanning: PHI inside question/answer *values* must be caught, in
 * every key spelling, and findings must never echo the matched PHI.
 * The field-name guard and pool wiring that live with the job model are deferred with
 * that model; this suite covers the scanner and the extracted field-name constants only.
 */

function kindsOf(findings: readonly PhiFinding[]): string[] {
  return findings.map((finding) => finding.kind);
}

function spanText(text: string, finding: PhiFinding): string {
  return text.slice(finding.start, finding.start + finding.length);
}

describe("scanForPhi", () => {
  it("passes clean de-identified text", () => {
    const scan = scanForPhi("Summarise the de-identified intake note in three bullet points.");
    expect(scan.clean).toBe(true);
    expect(scan.findings).toEqual([]);
    expect(validateAnswerText({ summary: "No acute red flags were reported.", score: 2 }).clean).toBe(true);
    expect(validateJobText({ question: "Summarise the de-identified intake note." }).clean).toBe(true);
  });

  it("catches the smuggled-PHI question by kind and span", () => {
    const text = "Patient Jane Doe MRN 12345 phone 98765 43210";
    const scan = scanForPhi(text);
    expect(scan.clean).toBe(false);
    expect(kindsOf(scan.findings)).toEqual(expect.arrayContaining(["named_patient", "mrn_label", "phone"]));
    for (const finding of scan.findings) {
      expect(Object.keys(finding).sort()).toEqual(["kind", "length", "start"]);
      if (finding.kind === "named_patient") expect(spanText(text, finding)).toBe("Patient Jane Doe");
      if (finding.kind === "phone") expect(spanText(text, finding)).toBe("98765 43210");
    }
  });

  it("never echoes matched PHI in findings or error messages", () => {
    const text = "Patient Jane Doe, phone 98765 43210, email jane@example.com";
    const scan = scanForPhi(text);
    const serialized = JSON.stringify(scan.findings);
    for (const secret of ["Jane", "Doe", "98765", "43210", "jane@example.com"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(() => assertNoPhiInJobText({ question: text })).toThrow(PhiScanError);
    try {
      assertNoPhiInJobText({ question: text });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      expect(message).toContain("phone");
      expect(error).toBeInstanceOf(PhiScanError);
      for (const secret of ["Jane", "Doe", "98765", "jane@example.com"]) {
        expect(message).not.toContain(secret);
      }
    }
  });

  it("catches honorific names, emails, grouped Aadhaar numbers and DOB labels", () => {
    expect(kindsOf(scanForPhi("Referred by Dr. Meera Verma yesterday.").findings)).toContain("honorific_name");
    expect(kindsOf(scanForPhi("Callback: meera.verma@clinic.example.org please.").findings)).toContain("email");
    expect(kindsOf(scanForPhi("Aadhaar 1234 5678 9012 on file.").findings)).toContain("aadhaar");
    expect(kindsOf(scanForPhi("DOB: 12/03/1990 recorded.").findings)).toContain("date_of_birth");
    expect(kindsOf(scanForPhi("UHID: AB-998877 confirmed.").findings)).toContain("mrn_label");
  });

  it("catches PHI key variants in text, case- and separator-insensitively", () => {
    for (const text of [
      '{"PatientName":"x"}',
      "patient_name: x",
      "PATIENT-NAME=x",
      "patientName = x",
      '{"phone_number":"9876543210"}',
    ]) {
      const scan = scanForPhi(text);
      expect(scan.clean, text).toBe(false);
      expect(kindsOf(scan.findings), text).toContain("phi_key");
    }
  });

  it("does not flag short digit runs, dates or ordinary prose", () => {
    expect(scanForPhi("Dose 500 mg twice daily for 7 days from 2026-12-09.").clean).toBe(true);
    expect(scanForPhi("Temperature 98.6 recorded twice.").clean).toBe(true);
  });

  it("rejects non-string input instead of scanning it", () => {
    expect(() => scanForPhi(42 as unknown as string)).toThrow(PhiScanError);
  });
});

describe("validateAnswerText / validateJobText", () => {
  it("scans nested answer values and object keys", () => {
    const byKey = validateAnswerText({ PatientName: "clean value" });
    expect(byKey.clean).toBe(false);
    expect(kindsOf(byKey.findings)).toContain("phi_key");

    const byValue = validateAnswerText({ note: ["call Mr. Ravi Shah at 98765 43210"] });
    expect(byValue.clean).toBe(false);
    expect(kindsOf(byValue.findings)).toEqual(expect.arrayContaining(["honorific_name", "phone"]));

    expect(() => assertNoPhiInAnswerText({ Patient_Name: "x" })).toThrow(PhiScanError);
  });

  it("scans the question through validateJobText with a plain structural shape", () => {
    const dirty = { question: "Patient Jane Doe MRN 12345 phone 98765 43210", unrelated: "ignored" };
    const scan = validateJobText(dirty);
    expect(scan.clean).toBe(false);
    expect(kindsOf(scan.findings)).toEqual(expect.arrayContaining(["named_patient", "mrn_label", "phone"]));
  });
});

describe("phi field names", () => {
  it("normalizes case and separator variants to one form", () => {
    for (const variant of ["PatientName", "patient_name", "patient-name", "PATIENT NAME", "patientname"]) {
      expect(normalizePhiFieldName(variant)).toBe("patientname");
      expect(isPhiFieldName(variant)).toBe(true);
    }
    expect(isPhiFieldName("PHONE_NUMBER")).toBe(true);
    expect(isPhiFieldName("fullName")).toBe(true);
    expect(isPhiFieldName("medical_record_number")).toBe(true);
  });

  it("does not flag operational or summary keys", () => {
    for (const key of ["jobId", "question", "summary", "score"]) {
      expect(isPhiFieldName(key), key).toBe(false);
    }
    expect(PHI_FIELD_NAMES).toContain("patientName");
    expect(PHI_FIELD_NAMES).toContain("aadhaar");
    expect(PHI_FIELD_NAMES).not.toContain("research_personal");
  });
});
