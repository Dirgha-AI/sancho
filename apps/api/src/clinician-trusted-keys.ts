import { bootRefusedLogLine } from "./audit/startup-audit.js";

/**
 * `CLINICIAN_TRUSTED_KEYS` parsing (W5): a JSON array of PEM public keys
 * accepted for clinician approvals.
 *
 * Fail-closed contract:
 * - Blank/unset keeps the historic demo behaviour (no trusted keys; unsigned
 *   approvals stay allowed in demo mode only) but emits one loud warning
 *   line so the posture is never silent. In live mode no signature can
 *   verify against an empty key list, so approvals are refused there until
 *   keys are pinned (R3) — startup itself still succeeds, so the sovereign
 *   compose blank default keeps booting.
 * - A non-blank but invalid value (malformed JSON, a non-array, or an array
 *   with a non-string element) refuses startup instead of silently dropping
 *   to no trusted keys: the operator meant to pin keys, and a typo must not
 *   quietly disable signature verification. The refusal carries only a
 *   `boot_refused` reason enum plus booleans — never the configured value.
 * - A valid array (including an explicit empty array) is used as-is.
 */

export const CLINICIAN_TRUSTED_KEYS_BLANK_WARNING =
  "WARNING: CLINICIAN_TRUSTED_KEYS is blank or unset; no clinician public keys are trusted, so no approval signature can verify (unsigned approvals are allowed only in demo mode and are refused in live mode). Set CLINICIAN_TRUSTED_KEYS to a JSON array of PEM public keys to enable signed clinician approvals." as const;

export type TrustedClinicianKeysInvalidReason = "malformed_json" | "non_array" | "non_string_element";

export type TrustedClinicianKeysParse =
  | { status: "blank" }
  | { status: "valid"; keys: readonly string[] }
  | { status: "invalid"; reason: TrustedClinicianKeysInvalidReason };

export function parseTrustedClinicianKeys(raw: string | undefined): TrustedClinicianKeysParse {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return { status: "blank" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return { status: "invalid", reason: "malformed_json" };
  }
  if (!Array.isArray(parsed)) return { status: "invalid", reason: "non_array" };
  if (!parsed.every((value) => typeof value === "string")) {
    return { status: "invalid", reason: "non_string_element" };
  }
  return { status: "valid", keys: parsed as string[] };
}

export interface TrustedClinicianKeysEffects {
  /** Emit the one-line blank warning. */
  warn(line: string): void;
  /** Refuse startup: emit the `boot_refused` line and exit 1. Must never return. */
  refuse(line: string, message: string): never;
}

export function resolveTrustedClinicianKeys(
  raw: string | undefined,
  effects: TrustedClinicianKeysEffects,
): string[] {
  const parsed = parseTrustedClinicianKeys(raw);
  if (parsed.status === "blank") {
    effects.warn(CLINICIAN_TRUSTED_KEYS_BLANK_WARNING);
    return [];
  }
  if (parsed.status === "invalid") {
    return effects.refuse(
      bootRefusedLogLine("clinician_trusted_keys_invalid", { clinician_trusted_keys_invalid: true }),
      "CLINICIAN_TRUSTED_KEYS must be a JSON array of strings (PEM public keys)",
    );
  }
  return [...parsed.keys];
}
