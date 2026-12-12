import type { FhirResource } from "../fhir.js";
import { AppointmentRecordV1, type AppointmentStatus } from "./schemas.js";

/**
 * Internal status -> FHIR R4 `Appointment.status` mapping. R4 has no `confirmed` or
 * `scheduled` value: a `scheduled` appointment is a booking request (`proposed`), a
 * `confirmed` one is `booked`, `completed` maps to `fulfilled` and `no_show` to `no-show`.
 */
export const FHIR_APPOINTMENT_STATUS_BY_STATUS: Readonly<Record<AppointmentStatus, string>> = {
  scheduled: "proposed",
  confirmed: "booked",
  cancelled: "cancelled",
  completed: "fulfilled",
  no_show: "no-show",
};

/** A FHIR R4 Appointment resource produced by {@link toFhirAppointment}. */
export interface FhirAppointment extends FhirResource {
  readonly resourceType: "Appointment";
  readonly status: string;
  readonly start: string;
  readonly end: string;
  readonly participant: readonly Record<string, unknown>[];
}

/**
 * Maps one appointment record to a standalone FHIR R4 `Appointment`.
 *
 * Participants carry relative actor references (`Patient/<patientSubjectId>`,
 * `Practitioner/<clinicianSubjectId>` when assigned). The tenant id is deliberately not
 * emitted: the resource is exported inside its own tenant and the identifier below is the
 * routing value. `serviceType` falls back to the department, then to `Appointment`;
 * `description` is the appointment notes when present.
 */
export function toFhirAppointment(record: AppointmentRecordV1): FhirAppointment {
  const parsed = AppointmentRecordV1.parse(record);
  const serviceText = parsed.serviceType ?? parsed.department ?? "Appointment";
  return {
    resourceType: "Appointment",
    id: parsed.id,
    identifier: [{ system: "urn:sancho:appointment", value: parsed.id }],
    status: FHIR_APPOINTMENT_STATUS_BY_STATUS[parsed.status],
    start: parsed.startsAt,
    end: parsed.endsAt,
    created: parsed.createdAt,
    serviceType: [{ text: serviceText }],
    ...(parsed.notes === undefined ? {} : { description: parsed.notes }),
    participant: [
      {
        actor: { reference: `Patient/${parsed.patientSubjectId}` },
        type: [{ text: "Patient" }],
        required: "required",
        status: "accepted",
      },
      ...(parsed.clinicianSubjectId === undefined
        ? []
        : [
            {
              actor: { reference: `Practitioner/${parsed.clinicianSubjectId}` },
              type: [{ text: "Clinician" }],
              required: "optional",
              status: "accepted",
            },
          ]),
    ],
    // Booking source rides in the standard R4 `serviceCategory` element
    // (custom coding system urn:sancho:appointment-source) rather than a
    // bespoke extension: an undefined extension fails base FHIR R4
    // validation, and `category` only exists in R5.
    serviceCategory: [
      { coding: [{ system: "urn:sancho:appointment-source", code: parsed.source }], text: parsed.source },
    ],
  };
}
