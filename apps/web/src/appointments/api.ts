/**
 * Appointment record types for the web sync engine (`./sync`).
 *
 * The record, status, and source types are `@sancho/core`'s own (PR-1),
 * re-exported here so `./sync` / `./googleCalendar` imports keep the names
 * they were ported with. No API client lives here: the sealed vault list
 * (`./vault`) is the web persistence model, and the server appointment
 * routes are exercised through `apps/api`, not from the browser sync path.
 */
export type { AppointmentRecordV1, AppointmentSource, AppointmentStatus } from "@sancho/core";
