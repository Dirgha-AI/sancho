import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { bundledRegistry } from "@sancho/core";
import { applyFactDecision, chipFor } from "./facts";
import { nextApprovalStep } from "./approval";
import { ageHours, sortQueue, type QueueItem } from "./queue";
import { approvalState, type PrescriptionDraft } from "./prescription";
import { DEMO_CLINICIAN_ID, matchClinicianRoute } from "./routes";
import { DEMO_CASE } from "../screens/ClinicianScreens";

const seed = 707;
const iso = (hours: number) => new Date(Date.parse("2026-11-19T12:00:00.000Z") - hours * 3_600_000).toISOString();
const field = (value = "x") => ({ value, source: "typed" as const, confirmed: true });
const completeDraft = (overrides: Partial<PrescriptionDraft> = {}): PrescriptionDraft => ({
  caseId: DEMO_CASE.id, languageTag: "en", fields: { medicineName: field("Test Medicine A"), strength: field("10 mg"), dose: field("1"), frequency: field("twice"), duration: field("7 days"), instructionText: field("Take with water") },
  schedule: { timesOfDay: ["08:00"], startDate: "2026-11-19", durationDays: 7 }, instructionReview: "reviewed", acknowledgedUnreviewed: false, ...overrides,
});

describe("clinician model properties", () => {
  it("orders every queue priority group oldest first", () => {
    fc.assert(fc.property(fc.array(fc.record({ id: fc.uuid(), createdAtISO: fc.integer({ min: 0, max: 1000 }), redFlagState: fc.constantFrom("triggered", "unclear", "negative_by_explicit_answer", "not_screened") })), (rows) => {
      const items: QueueItem[] = rows.map((row) => ({ ...row, languageTag: "en", createdAtISO: iso(row.createdAtISO), unknownCount: 0 }));
      const sorted = sortQueue(items);
      for (let i = 1; i < sorted.length; i += 1) {
        const previous = sorted[i - 1]; const current = sorted[i];
        if (previous === undefined || current === undefined) continue;
        const rank = (state: string) => state === "triggered" ? 0 : state === "unclear" ? 1 : 2;
        expect(rank(previous.redFlagState)).toBeLessThanOrEqual(rank(current.redFlagState));
        if (rank(previous.redFlagState) === rank(current.redFlagState)) expect(previous.createdAtISO <= current.createdAtISO).toBe(true);
      }
    }), { seed, numRuns: 200 });
  });
  it("computes elapsed age", () => fc.assert(fc.property(fc.integer({ min: 0, max: 1000 }), (hours) => { const actual = ageHours(iso(hours), new Date("2026-11-19T12:00:00.000Z")); expect(actual === hours).toBe(true); }), { seed, numRuns: 200 }));
  it("keeps route identity private and maps every source", () => {
    expect(DEMO_CLINICIAN_ID).toBe("00000000-0000-4000-8000-000000000007");
    expect(matchClinicianRoute(`/clinician/cases/${DEMO_CASE.id}`)?.kind).toBe("case");
    for (const source of ["patient_audio", "patient_text", "ocr_candidate", "caregiver", "clinician"] as const) expect(chipFor(source)).toBeTruthy();
  });
  it("preserves evidence through every fact decision", () => {
    fc.assert(fc.property(fc.array(fc.constantFrom("confirm", "reject", "edit"), { minLength: 1, maxLength: 8 }), (decisions) => {
      let record = DEMO_CASE; const original = record.facts[0];
      if (original === undefined) throw new Error("demo case must include a fact");
      decisions.forEach((kind, index) => { record = applyFactDecision(record, original.id, kind === "edit" ? { kind, value: `Edited ${index}` } : { kind }, { clinicianId: DEMO_CLINICIAN_ID, now: iso(index) }, () => `60000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`).record; });
      const finalFact = record.facts[0];
      if (finalFact === undefined) throw new Error("fact decision removed the fact");
      expect(finalFact.value).toBe(original.value); expect(finalFact.originalText).toBe(original.originalText); expect(record.auditEvents.length).toBe(decisions.length);
    }), { seed, numRuns: 200 });
  });
  it("requires two approval actions and complete fields", () => {
    expect(nextApprovalStep("idle", "dialog_confirm")).toBe("idle"); expect(nextApprovalStep("idle", "press_approve")).toBe("confirming"); expect(nextApprovalStep("confirming", "dialog_confirm")).toBe("approving");
    expect(approvalState(completeDraft({ fields: { ...completeDraft().fields, strength: field("") } }), bundledRegistry).enabled).toBe(false);
    expect(approvalState(completeDraft(), bundledRegistry).enabled).toBe(true);
  });
});
