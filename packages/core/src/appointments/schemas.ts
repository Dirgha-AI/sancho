import { z } from "zod";
import { IsoInstant, UuidV4 } from "../case/primitives.js";
import { OrganizationId } from "../tenant.js";

function boundedText(max: number) {
  return z.string().trim().min(1).max(max);
}

/** Lifecycle of one appointment. `cancelled`, `completed` and `no_show` are terminal. */
export const AppointmentStatus = z.enum(["scheduled", "confirmed", "cancelled", "completed", "no_show"]);
export type AppointmentStatus = z.infer<typeof AppointmentStatus>;

/** How the booking reached the system. Server-owned on create except for this client-supplied hint. */
export const AppointmentSource = z.enum(["voice", "walkin", "api"]);
export type AppointmentSource = z.infer<typeof AppointmentSource>;

/** When an appointment reminder fires relative to the visit (E2-T19 PR-1). */
export const AppointmentReminderKind = z.enum(["t_minus_24h", "day_of_morning", "t_minus_2h"]);
export type AppointmentReminderKind = z.infer<typeof AppointmentReminderKind>;

/**
 * Delivery channel for an appointment reminder. Priority is in-app, then
 * local notification, then external — external is used only when the
 * patient has explicitly opted in (PR-1 models the field only; no external
 * sending exists yet).
 */
export const AppointmentReminderChannel = z.enum(["in_app", "local_notification", "external"]);
export type AppointmentReminderChannel = z.infer<typeof AppointmentReminderChannel>;

/** Patient response to a delivered reminder, recorded verbatim (ternary). */
export const AppointmentReminderConfirmation = z.enum(["confirmed", "didnt_catch", "unsure"]);
export type AppointmentReminderConfirmation = z.infer<typeof AppointmentReminderConfirmation>;

/**
 * Per-appointment reminder channel preferences (additive, PR-1). Every flag
 * is optional; absent means the default: in-app on, local notification off,
 * external off (not opted in).
 */
export const AppointmentReminderPreferences = z.strictObject({
  inApp: z.boolean().optional(),
  localNotification: z.boolean().optional(),
  externalOptedIn: z.boolean().optional(),
});
export type AppointmentReminderPreferences = z.infer<typeof AppointmentReminderPreferences>;

/**
 * One tenant-scoped appointment.
 *
 * `tenantId` is the organization (the same identifier `TenantContext.organizationId` carries).
 * `patientSubjectId` is the subject the appointment belongs to and `clinicianSubjectId`, when
 * present, is the assigned clinician. `notes` is PHI-adjacent free text: implementations that
 * persist this record must encrypt it at rest. `caseId`, when present, is an opaque link to a
 * case in the same tenant; this schema does not prove the case exists.
 */
export const AppointmentRecordV1 = z
  .strictObject({
    id: UuidV4,
    tenantId: OrganizationId,
    caseId: UuidV4.optional(),
    patientSubjectId: boundedText(256),
    clinicianSubjectId: boundedText(256).optional(),
    department: boundedText(128).optional(),
    serviceType: boundedText(200).optional(),
    notes: z.string().max(2000).optional(),
    startsAt: IsoInstant,
    endsAt: IsoInstant,
    status: AppointmentStatus,
    source: AppointmentSource,
    /** Patient-local IANA time zone for reminder triggers (E2-T19 PR-1, additive). */
    patientTimeZone: boundedText(64).optional(),
    /** Reminder channel preferences (E2-T19 PR-1, additive). */
    reminderPreferences: AppointmentReminderPreferences.optional(),
    createdBy: boundedText(256),
    createdAt: IsoInstant,
    updatedAt: IsoInstant,
  })
  .superRefine((record, context) => {
    if (Date.parse(record.endsAt) <= Date.parse(record.startsAt)) {
      context.addIssue({ code: "custom", message: "endsAt must be after startsAt", path: ["endsAt"] });
    }
    if (Date.parse(record.updatedAt) < Date.parse(record.createdAt)) {
      context.addIssue({ code: "custom", message: "updatedAt must not be before createdAt", path: ["updatedAt"] });
    }
  });
export type AppointmentRecordV1 = z.infer<typeof AppointmentRecordV1>;

/** Statuses from which an appointment can still move: only these may be rescheduled or cancelled. */
export const APPOINTMENT_ACTIVE_STATUSES: readonly AppointmentStatus[] = ["scheduled", "confirmed"];

/** True when the appointment may be rescheduled (terminal appointments return false). */
export function canRescheduleAppointment(record: Pick<AppointmentRecordV1, "status">): boolean {
  return APPOINTMENT_ACTIVE_STATUSES.includes(record.status);
}

/** True when the appointment may be cancelled (terminal appointments return false). */
export function canCancelAppointment(record: Pick<AppointmentRecordV1, "status">): boolean {
  return APPOINTMENT_ACTIVE_STATUSES.includes(record.status);
}
