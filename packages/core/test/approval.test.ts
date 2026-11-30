import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bundledGreetings, loadGreetings, reviewedGreeting } from "../src/approval/greetings.js";
import { buildReminder, createApprovedInstruction } from "../src/approval/instructions.js";
import { createUuidV4 } from "../src/case/ids.js";
import { ApprovedInstruction, Reminder } from "../src/case/schemas.js";
import { CoreValidationError } from "../src/errors.js";

const SEED = 20241118;
const RUNS = 200;
const REQUIRED = [
  "id",
  "clinicianId",
  "approvedAtISO",
  "medicineName",
  "strength",
  "dose",
  "frequency",
  "duration",
  "schedule",
  "patientLanguage",
  "instructionText",
  "instructionReview",
] as const;

// Synthetic medicine and instruction text in several scripts, including a long string for layout checks.
const medicineText = fc.constantFrom(
  "Synthetic Medicine A",
  "सिंथेटिक दवा",
  "மருந்து",
  "Synthetic Medicine With A Much Longer Name For Layout Checks",
);
const strengthText = fc.constantFrom("500 mg", "250 mg", "1/2 tablet", "10 ml");
const instructionText = fc.constantFrom(
  "Take one tablet twice a day after food.",
  "ஒரு மாத்திரை சாப்பிடவும்.",
  "खाने के बाद एक गोली लें।",
  "خذ قرصا واحدا مرتين يوميا بعد الطعام.",
);

const complete = fc
  .record({
    id: fc.uuid({ version: 4 }),
    clinicianId: fc.constant("clinician-synthetic-1"),
    approvedAtISO: fc.constant("2026-11-18T10:00:00.000Z"),
    medicineName: medicineText,
    strength: strengthText,
    dose: fc.constantFrom("1 tablet", "½ tablet"),
    frequency: fc.constantFrom("twice a day", "once at night"),
    duration: fc.constantFrom("7 days", "until review"),
    schedule: fc.constant({ timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 }),
    patientLanguage: fc.constantFrom("en", "hi", "ta", "ar"),
    instructionText,
    instructionReview: fc.constant("reviewed" as const),
  })
  .map((value) => ({ ...value }));

describe("approved instructions", () => {
  it("P8: an incomplete prescription returns exactly the missing fields and creates no instruction", () => {
    fc.assert(
      fc.property(complete, fc.subarray([...REQUIRED], { minLength: 1 }), fc.boolean(), (prescription, removed, blank) => {
        const broken: Record<string, unknown> = { ...prescription };
        for (const field of removed) {
          if (blank && field !== "id") {
            broken[field] = "   ";
          } else {
            delete broken[field];
          }
        }
        const result = createApprovedInstruction(broken);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect([...result.missing].sort()).toEqual([...removed].sort());
        }
        expect("value" in result).toBe(false);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P8: a complete reviewed prescription keeps medicine name, strength and instruction exactly", () => {
    fc.assert(
      fc.property(complete, (prescription) => {
        const result = createApprovedInstruction(prescription);
        expect(result.ok).toBe(true);
        if (!result.ok) {
          return;
        }
        expect(result.value.medicineName).toBe(prescription.medicineName);
        expect(result.value.strength).toBe(prescription.strength);
        expect(result.value.instructionText).toBe(prescription.instructionText);
        expect(result.value.prescriptionId).toBe(prescription.id);

        const reminder = buildReminder(result.value);
        expect(reminder.text).toBe(
          [prescription.medicineName, prescription.strength, prescription.instructionText].join("\n"),
        );
        expect(reminder.medicineName).toBe(prescription.medicineName);
        expect(reminder.strength).toBe(prescription.strength);
        expect(reminder.instructionText).toBe(prescription.instructionText);
        expect(reminder.greetingText).toBeUndefined();
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("requires a clinician acknowledgement before a machine draft becomes an approved instruction", () => {
    fc.assert(
      fc.property(complete, (prescription) => {
        const draft = { ...prescription, instructionReview: "machine_draft" };
        expect(createApprovedInstruction({ ...draft, acknowledgedUnreviewed: false })).toEqual({
          ok: false,
          missing: ["instructionReview"],
        });
        expect(createApprovedInstruction({ ...draft, acknowledgedUnreviewed: true }).ok).toBe(true);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("rejects a non-object input with every required field missing", () => {
    expect(createApprovedInstruction(null)).toEqual({ ok: false, missing: [...REQUIRED] });
  });
});

describe("reminders and greetings", () => {
  it("adds only a reviewed greeting in the patient's language", () => {
    const reviewed = loadGreetings({ en: { text: "Hello.", review: "reviewed" } });
    const greeting = reviewedGreeting(reviewed, "en");
    const result = createApprovedInstruction({
      id: createUuidV4(),
      clinicianId: "clinician-synthetic-1",
      approvedAtISO: "2026-11-18T10:00:00.000Z",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "twice a day",
      duration: "7 days",
      schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 },
      patientLanguage: "en",
      instructionText: "Take one tablet twice a day after food.",
      instructionReview: "reviewed",
    });
    if (!result.ok) {
      throw new Error("fixture must be approvable");
    }
    const reminder = buildReminder(result.value, greeting);
    expect(reminder.text).toBe("Hello.\nSynthetic Medicine A\n500 mg\nTake one tablet twice a day after food.");
    expect(Reminder.safeParse(reminder).success).toBe(true);
  });

  it("F5: refuses a greeting object that reviewedGreeting did not create, even when its shape matches", () => {
    const result = createApprovedInstruction({
      id: createUuidV4(),
      clinicianId: "clinician-synthetic-1",
      approvedAtISO: "2026-11-18T10:00:00.000Z",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "twice a day",
      duration: "7 days",
      schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 },
      patientLanguage: "en",
      instructionText: "Take one tablet.",
      instructionReview: "reviewed",
    });
    if (!result.ok) {
      throw new Error("fixture must be approvable");
    }
    const handMade = { language: "en", text: "Any unreviewed words." };
    expect(() => buildReminder(result.value, handMade)).toThrow(CoreValidationError);
    expect(() => buildReminder(result.value, { language: "en", text: "Any words." })).toThrow(CoreValidationError);
  });

  it("never returns a greeting that is not reviewed", () => {
    for (const tag of ["en", "hi", "ta", "fr"]) {
      expect(reviewedGreeting(bundledGreetings, tag)).toBeUndefined();
    }
  });

  it("refuses a greeting for a different language than the patient's", () => {
    const reviewed = loadGreetings({ hi: { text: "नमस्ते।", review: "reviewed" } });
    const greeting = reviewedGreeting(reviewed, "hi");
    const result = createApprovedInstruction({
      id: createUuidV4(),
      clinicianId: "clinician-synthetic-1",
      approvedAtISO: "2026-11-18T10:00:00.000Z",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "twice a day",
      duration: "7 days",
      schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 },
      patientLanguage: "en",
      instructionText: "Take one tablet.",
      instructionReview: "reviewed",
    });
    if (!result.ok) {
      throw new Error("fixture must be approvable");
    }
    expect(() => buildReminder(result.value, greeting)).toThrow(CoreValidationError);
  });

  it("rejects an instruction that does not match the approved schema", () => {
    expect(ApprovedInstruction.safeParse({ prescriptionId: "not-a-uuid" }).success).toBe(false);
    expect(() => buildReminder({ medicineName: "x" } as never)).toThrow(CoreValidationError);
  });
});
