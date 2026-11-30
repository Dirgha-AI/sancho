import { describe, expect, it, vi } from "vitest";
import type { ApprovedInstruction } from "@sancho/core";
import { scheduleApprovedInstruction } from "./nativeSchedule";

const nowMs = new Date(2026, 10, 25, 7).getTime();

const instruction: ApprovedInstruction = {
  prescriptionId: "10000000-0000-4000-8000-000000000001",
  clinicianId: "20000000-0000-4000-8000-000000000001",
  approvedAtISO: new Date(nowMs).toISOString(),
  medicineName: "Test Medicine A",
  strength: "10 mg",
  dose: "1 tablet",
  frequency: "twice a day",
  duration: "1 day",
  schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-25", durationDays: 1 },
  patientLanguage: "en",
  instructionText: "Take with water",
  instructionReview: "reviewed",
  acknowledgedUnreviewed: false,
};

describe("approved native reminder scheduling", () => {
  it("sends only opaque IDs and future due timestamps", async () => {
    const schedule = vi.fn(async (_id: string, _dueAtMs: number) => ({ scheduled: true, exact: true }));
    let id = 0;
    const summary = await scheduleApprovedInstruction(instruction, { now: () => nowMs, schedule, newId: () => `reminder-${++id}` });
    expect(summary).toEqual({ requested: 2, scheduled: 2, exact: true });
    expect(schedule).toHaveBeenCalledTimes(2);
    for (const [reminderId, dueAtMs] of schedule.mock.calls) {
      expect(reminderId).toMatch(/^reminder-[A-Za-z0-9_-]+$/);
      expect(reminderId).not.toContain("Test Medicine");
      expect(dueAtMs).toBeGreaterThan(nowMs);
    }
  });

  it("stops gracefully when exact alarm permission is unavailable", async () => {
    const schedule = vi.fn(async (_id: string, _dueAtMs: number) => ({ scheduled: false, exact: false, reason: "exact_alarm_permission_required" }));
    const summary = await scheduleApprovedInstruction(instruction, { now: () => nowMs, schedule, newId: () => "reminder-opaque" });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ requested: 2, scheduled: 0, exact: false, reason: "exact_alarm_permission_required" });
  });
});
