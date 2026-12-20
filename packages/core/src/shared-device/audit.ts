import { createUuidV4 } from "../case/ids.js";
import {
  SHARED_DEVICE_AUDIT_ACTIONS,
  SharedDeviceAuditEvent,
  type SharedDeviceAuditAction,
} from "./schemas.js";

/**
 * Builds a validated PHI-free shared-device audit event. Callers pass an opaque
 * actor reference (hash) and number/boolean metadata only; anything else is refused.
 */
export function createSharedDeviceAuditEvent(input: {
  readonly action: SharedDeviceAuditAction;
  readonly actorRef: string;
  readonly atISO: string;
  readonly metadata?: Readonly<Record<string, number | boolean>>;
  readonly id?: string;
}): SharedDeviceAuditEvent {
  if (!(SHARED_DEVICE_AUDIT_ACTIONS as readonly string[]).includes(input.action)) {
    throw new TypeError(`unknown shared-device audit action: ${String(input.action)}`);
  }
  const metadata: Record<string, number | boolean> = {};
  for (const [key, value] of Object.entries(input.metadata ?? {})) {
    if (!/^[a-z_]{1,32}$/.test(key)) throw new TypeError(`invalid audit metadata key: ${key}`);
    if (typeof value !== "number" && typeof value !== "boolean") {
      throw new TypeError(`invalid audit metadata value for ${key}`);
    }
    metadata[key] = value;
  }
  return SharedDeviceAuditEvent.parse({
    id: input.id ?? createUuidV4(),
    atISO: input.atISO,
    action: input.action,
    actorRef: input.actorRef,
    metadata,
  });
}
