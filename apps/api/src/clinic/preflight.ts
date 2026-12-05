import { statfsSync } from "node:fs";

export interface IntegrityCheckable {
  integrityCheck(): string;
}

export class ClinicPreflightError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ClinicPreflightError";
    this.code = code;
  }
}

type Statfs = (path: string) => ReturnType<typeof statfsSync>;

/** Free bytes available to this user on the filesystem that holds `path`. */
export function freeBytes(path: string, statfs: Statfs = statfsSync): number {
  const stats = statfs(path);
  return Number(stats.bavail) * Number(stats.bsize);
}

/**
 * Refuses to start with a named reason when the disk is below the stated
 * threshold. The threshold is printed in bytes so the message is exact.
 */
export function assertFreeSpace(path: string, minFreeBytes: number, statfs: Statfs = statfsSync): number {
  const available = freeBytes(path, statfs);
  if (available < minFreeBytes) {
    throw new ClinicPreflightError(
      "clinic_low_disk",
      `clinic_low_disk: ${available} bytes free at ${path}; at least ${minFreeBytes} required`,
    );
  }
  return available;
}

/** SQLite's own integrity check must pass before the box serves a request. */
export function assertStoreIntegrity(store: IntegrityCheckable, label = "case store"): void {
  const verdict = store.integrityCheck();
  if (verdict !== "ok") {
    throw new ClinicPreflightError(
      "clinic_store_corrupt",
      `clinic_store_corrupt: the ${label} failed its integrity check (${verdict})`,
    );
  }
}

export interface ClinicPreflight {
  readonly dir: string;
  readonly minFreeBytes: number;
  readonly store?: IntegrityCheckable;
  /** The box's FHIR store. Its integrity check gates the boot exactly like the case store's. */
  readonly fhirStore?: IntegrityCheckable;
  /** Clinic approvals require a real signing secret; an empty one is a named refusal, not a 401 later. */
  readonly jwtSecret?: string;
}

export function runClinicPreflight(options: ClinicPreflight, statfs: Statfs = statfsSync): number {
  const available = assertFreeSpace(options.dir, options.minFreeBytes, statfs);
  if (options.jwtSecret !== undefined && options.jwtSecret.trim().length === 0) {
    throw new ClinicPreflightError(
      "clinic_auth_secret_missing",
      "clinic_auth_secret_missing: AUTH_JWT_SECRET is required for local clinician sessions",
    );
  }
  if (options.store !== undefined) assertStoreIntegrity(options.store);
  if (options.fhirStore !== undefined) assertStoreIntegrity(options.fhirStore, "FHIR store");
  return available;
}
