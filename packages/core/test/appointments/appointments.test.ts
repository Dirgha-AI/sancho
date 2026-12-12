import { describe, expect, it } from "vitest";
import {
  AppointmentRecordV1,
  FHIR_APPOINTMENT_STATUS_BY_STATUS,
  canCancelAppointment,
  canRescheduleAppointment,
  createUuidV4,
  toFhirAppointment,
  type AppointmentRecordV1 as AppointmentRecordV1Type,
  type AppointmentStatus,
} from "../../src/index.js";

function rawRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: createUuidV4(),
    tenantId: "org-a",
    patientSubjectId: "synthetic-patient",
    clinicianSubjectId: "synthetic-clinician",
    department: "General medicine",
    startsAt: "2026-12-20T10:00:00.000Z",
    endsAt: "2026-12-20T10:30:00.000Z",
    status: "scheduled",
    source: "api",
    createdBy: "synthetic-patient",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    ...overrides,
  };
}

function makeRecord(overrides: Partial<AppointmentRecordV1Type> = {}): AppointmentRecordV1Type {
  return AppointmentRecordV1.parse(rawRecord(overrides));
}

describe("AppointmentRecordV1", () => {
  it("accepts a minimal valid record and derives the type", () => {
    const record = makeRecord({ clinicianSubjectId: undefined, department: undefined });
    expect(record.status).toBe("scheduled");
    expect(AppointmentRecordV1.safeParse(record).success).toBe(true);
  });

  it("rejects endsAt at or before startsAt, bad status, unknown keys and bad tenant", () => {
    expect(AppointmentRecordV1.safeParse(rawRecord({ endsAt: "2026-12-20T10:00:00.000Z" })).success).toBe(false);
    expect(AppointmentRecordV1.safeParse(rawRecord({ status: "pending" })).success).toBe(false);
    expect(AppointmentRecordV1.safeParse(rawRecord({ extra: true })).success).toBe(false);
    expect(AppointmentRecordV1.safeParse(rawRecord({ tenantId: "Org A!" })).success).toBe(false);
    expect(AppointmentRecordV1.safeParse(rawRecord({ updatedAt: "2026-11-01T09:00:00.000Z" })).success).toBe(false);
  });

  it("allows reschedule/cancel only from scheduled or confirmed", () => {
    const cases: readonly (readonly [AppointmentStatus, boolean])[] = [
      ["scheduled", true],
      ["confirmed", true],
      ["cancelled", false],
      ["completed", false],
      ["no_show", false],
    ];
    for (const [status, allowed] of cases) {
      expect(canRescheduleAppointment({ status })).toBe(allowed);
      expect(canCancelAppointment({ status })).toBe(allowed);
    }
  });
});

describe("toFhirAppointment", () => {
  it("maps every internal status to a valid FHIR R4 Appointment status", () => {
    expect(FHIR_APPOINTMENT_STATUS_BY_STATUS).toEqual({
      scheduled: "proposed",
      confirmed: "booked",
      cancelled: "cancelled",
      completed: "fulfilled",
      no_show: "no-show",
    });
    for (const status of Object.keys(FHIR_APPOINTMENT_STATUS_BY_STATUS) as AppointmentStatus[]) {
      expect(toFhirAppointment(makeRecord({ status })).status).toBe(FHIR_APPOINTMENT_STATUS_BY_STATUS[status]);
    }
  });

  it("emits participant actor references, serviceType text, description and created", () => {
    const record = makeRecord({ serviceType: "Follow-up visit", notes: "Synthetic note" });
    const fhir = toFhirAppointment(record);
    expect(fhir).toMatchObject({
      resourceType: "Appointment",
      id: record.id,
      start: record.startsAt,
      end: record.endsAt,
      created: record.createdAt,
      serviceType: [{ text: "Follow-up visit" }],
      description: "Synthetic note",
      identifier: [{ system: "urn:sancho:appointment", value: record.id }],
    });
    expect(fhir.participant).toEqual([
      expect.objectContaining({ actor: { reference: "Patient/synthetic-patient" }, status: "accepted" }),
      expect.objectContaining({ actor: { reference: "Practitioner/synthetic-clinician" }, status: "accepted" }),
    ]);
    // The tenant routing id is not part of the exported resource.
    expect(JSON.stringify(fhir)).not.toContain("org-a");
  });

  it("falls back serviceType to department then Appointment, and omits description without notes", () => {
    const withDepartment = toFhirAppointment(makeRecord({ serviceType: undefined }));
    expect(withDepartment.serviceType).toEqual([{ text: "General medicine" }]);
    expect(withDepartment).not.toHaveProperty("description");

    const bare = toFhirAppointment(
      makeRecord({ serviceType: undefined, department: undefined, clinicianSubjectId: undefined, notes: undefined }),
    );
    expect(bare.serviceType).toEqual([{ text: "Appointment" }]);
    expect(bare.participant).toHaveLength(1);
    expect(bare.participant[0]).toMatchObject({ actor: { reference: "Patient/synthetic-patient" } });
  });

  it("rejects an invalid record instead of emitting a resource", () => {
    expect(() => toFhirAppointment({ ...makeRecord(), endsAt: "2026-12-20T09:00:00.000Z" })).toThrow();
  });
});
