import { resolve } from "node:path";
import { OrganizationId } from "@sancho/core";
import { ConfigError } from "../config.js";

export interface ClinicConfig {
  readonly enabled: boolean;
  readonly airGapped: boolean;
  /** The self-contained box directory: store, accounts, receipts and backups live here. */
  readonly dir: string;
  /** Refuse to start below this many free bytes on the box filesystem. */
  readonly minFreeBytes: number;
  readonly organizationId: string;
}

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off"]);
const DEFAULT_MIN_FREE_BYTES = 1_000_000_000;
const DEFAULT_ORGANIZATION_ID = "clinic-local";
const CANONICAL_INTEGER = /^[0-9]+$/;

function flag(env: Readonly<Record<string, string | undefined>>, name: string, fallback: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const value = raw.trim().toLowerCase();
  if (TRUE_VALUES.has(value)) return true;
  if (FALSE_VALUES.has(value)) return false;
  throw new ConfigError(`${name} must be true or false`);
}

/**
 * Reads the clinic-box settings. They are separate from `ApiConfig` so the
 * hosted demo contract does not grow fields it never uses. A blank
 * CLINIC_MIN_FREE_BYTES means the default; a value that is not a decimal
 * integer is rejected rather than silently treated as zero.
 */
export function loadClinicConfig(
  env: Readonly<Record<string, string | undefined>>,
  repoRoot: string,
): ClinicConfig {
  const enabled = flag(env, "CLINIC_BOX", false);
  const dirValue = env.CLINIC_DIR ?? ".clinic";
  if (dirValue.trim().length === 0) throw new ConfigError("CLINIC_DIR must not be blank");
  const dir = resolve(repoRoot, dirValue);

  const rawFree = env.CLINIC_MIN_FREE_BYTES;
  let minFreeBytes = DEFAULT_MIN_FREE_BYTES;
  if (rawFree !== undefined && rawFree.trim().length > 0) {
    if (!CANONICAL_INTEGER.test(rawFree)) {
      throw new ConfigError("CLINIC_MIN_FREE_BYTES must be a whole number of bytes");
    }
    minFreeBytes = Number(rawFree);
    if (!Number.isSafeInteger(minFreeBytes)) {
      throw new ConfigError("CLINIC_MIN_FREE_BYTES is too large");
    }
  }

  const organizationId = env.CLINIC_ORG_ID ?? DEFAULT_ORGANIZATION_ID;
  if (!OrganizationId.safeParse(organizationId).success) {
    throw new ConfigError("CLINIC_ORG_ID must be a lowercase organization ID");
  }

  return {
    enabled,
    airGapped: enabled && flag(env, "AIR_GAPPED", true),
    dir,
    minFreeBytes,
    organizationId,
  };
}
