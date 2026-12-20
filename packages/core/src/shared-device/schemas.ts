import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "../case/primitives.js";
import { DateOnly } from "../family/schemas.js";

/** Device profile for a shared phone (metadata only; never clinical content). */
export const DeviceProfile = z.strictObject({
  deviceId: UuidV4,
  label: NonEmpty.refine((value) => value.trim().length <= 80, "must be at most 80 characters"),
  shared: z.boolean(),
  lockAfterMinutes: z.number().int().min(0).max(1440),
  createdAtISO: IsoInstant,
});
export type DeviceProfile = z.infer<typeof DeviceProfile>;

export const DeviceSessionRole = z.enum(["patient", "caregiver_proxy", "minor"]);
export type DeviceSessionRole = z.infer<typeof DeviceSessionRole>;

/**
 * One unlocked or locked session on a device profile. A locked session holds no
 * active subject; a handover creates a fresh session id and epoch so a stale
 * screen or request cannot keep reading the previous subject's scope.
 */
export const DeviceSession = z
  .strictObject({
    deviceId: UuidV4,
    sessionId: UuidV4,
    activeSubjectId: NonEmpty.nullable(),
    role: DeviceSessionRole,
    locked: z.boolean(),
    epoch: z.number().int().min(1),
    updatedAtISO: IsoInstant,
  })
  .superRefine((session, ctx) => {
    if (session.locked && session.activeSubjectId !== null) {
      ctx.addIssue({ code: "custom", message: "locked session must not carry an active subject", path: ["activeSubjectId"] });
    }
    if (!session.locked && session.activeSubjectId === null) {
      ctx.addIssue({ code: "custom", message: "unlocked session requires an active subject", path: ["activeSubjectId"] });
    }
  });
export type DeviceSession = z.infer<typeof DeviceSession>;

/** Explicit consent from a patient allowing a named caregiver to act as proxy. */
export const CaregiverProxyConsent = z
  .strictObject({
    consentId: UuidV4,
    caregiverId: NonEmpty,
    subjectId: NonEmpty,
    scope: z.literal("care_proxy"),
    explicitConsent: z.boolean(),
    grantedBySubject: z.boolean(),
    grantedAtISO: IsoInstant,
    expiresAtISO: IsoInstant.optional(),
    revokedAtISO: IsoInstant.optional(),
  })
  .superRefine((consent, ctx) => {
    if (consent.caregiverId === consent.subjectId) {
      ctx.addIssue({ code: "custom", message: "caregiver must differ from subject", path: ["caregiverId"] });
    }
    if (consent.expiresAtISO !== undefined && Date.parse(consent.expiresAtISO) <= Date.parse(consent.grantedAtISO)) {
      ctx.addIssue({ code: "custom", message: "expiresAtISO must be after grantedAtISO", path: ["expiresAtISO"] });
    }
    if (consent.revokedAtISO !== undefined && Date.parse(consent.revokedAtISO) < Date.parse(consent.grantedAtISO)) {
      ctx.addIssue({ code: "custom", message: "revokedAtISO must not precede grantedAtISO", path: ["revokedAtISO"] });
    }
  });
export type CaregiverProxyConsent = z.infer<typeof CaregiverProxyConsent>;

/** Guardian consent flags for a minor's record on a shared device. */
export const MinorConsent = z
  .strictObject({
    consentId: UuidV4,
    subjectId: NonEmpty,
    guardianId: NonEmpty,
    dateOfBirth: DateOnly,
    guardianConsent: z.boolean(),
    minorAssent: z.boolean(),
    explicitConsent: z.boolean(),
    recordedAtISO: IsoInstant,
  })
  .superRefine((consent, ctx) => {
    if (consent.guardianId === consent.subjectId) {
      ctx.addIssue({ code: "custom", message: "guardian must differ from subject", path: ["guardianId"] });
    }
  });
export type MinorConsent = z.infer<typeof MinorConsent>;

export const SHARED_DEVICE_AUDIT_ACTIONS = [
  "device_profile_created",
  "session_locked",
  "session_unlocked",
  "handover_completed",
  "subject_access",
  "subject_access_denied",
  "subject_wiped",
  "caregiver_proxy_consent",
  "minor_guardian_consent",
] as const;
export type SharedDeviceAuditAction = (typeof SHARED_DEVICE_AUDIT_ACTIONS)[number];

const MetadataKey = z.string().regex(/^[a-z_]{1,32}$/);
const MetadataValue = z.union([z.number().finite(), z.boolean()]);

/** PHI-free structural audit event for shared-device actions. */
export const SharedDeviceAuditEvent = z.strictObject({
  id: UuidV4,
  atISO: IsoInstant,
  action: z.enum(SHARED_DEVICE_AUDIT_ACTIONS),
  /** Opaque hash/reference for the acting subject, never a raw name or identifier. */
  actorRef: NonEmpty.refine((value) => /^(?:[0-9a-f]{16,64}|[a-z0-9_-]{1,64})$/.test(value), "must be an opaque reference"),
  metadata: z.record(MetadataKey, MetadataValue),
});
export type SharedDeviceAuditEvent = z.infer<typeof SharedDeviceAuditEvent>;
