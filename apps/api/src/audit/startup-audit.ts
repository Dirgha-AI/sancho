import { createAuditId } from "@sancho/core";
import type { AuditLedgerStore } from "./audit-ledger.js";

/**
 * E5 PR3 startup catalogue rows (design §1.6): `config_applied`, `boot_refused`,
 * and the KMS refusal kinds the `CmekManager` surfaces through its callback.
 *
 * `boot_refused` cannot be a ledger row — at a fail-closed startup exit no
 * store may exist yet — so it is emitted as one PHI-free structured startup
 * log line for the SIEM, catalogued here so the class is not silently missing.
 * The line carries only a fixed reason enum and boolean/number metadata:
 * never config values, URLs, key ids, or error text.
 *
 * `config_applied` is written to the tenant-less (sentinel) ledger partition
 * by `server.ts` after a successful boot; it records posture booleans only.
 * Emission is fail-open: a startup audit outage must not refuse a boot whose
 * configuration is otherwise valid (the refusal rows above are the
 * fail-closed signal).
 */

export type BootRefusalReason =
  | "config_invalid"
  | "receipt_key_invalid"
  | "clinician_trusted_keys_invalid"
  | "store_unavailable"
  | "postgres_store_unavailable"
  | "cmek_provider_missing"
  | "cmek_provider_invalid";

export function bootRefusedLogLine(
  reason: BootRefusalReason,
  metadata: Readonly<Record<string, number | boolean>>,
): string {
  return JSON.stringify({
    action: "boot_refused",
    outcome: "refused",
    reason_code: reason,
    actor_type: "system",
    actor_id: "sancho-server",
    metadata: { ...metadata },
  });
}

/** Non-secret boot posture handed to `configAppliedMetadata` (presence booleans, store kind). */
export interface ConfigPosture {
  readonly demoMode: boolean;
  readonly cmekEnabled: boolean;
  readonly caseStore: "json" | "file" | "memory" | "sqlite" | "postgres";
  readonly databaseUrlPresent: boolean;
  readonly sarvamKeyPresent: boolean;
  readonly whisperKeyPresent: boolean;
  readonly wisprflowKeyPresent: boolean;
  readonly geminiKeyPresent: boolean;
  readonly authJwtSecretPresent: boolean;
  readonly dirghaCrewUrlPresent: boolean;
}

/** Exhaustive boolean posture vocabulary for `config_applied` — no values, URLs or secret names beyond presence. */
export function configAppliedMetadata(posture: ConfigPosture): Record<string, number | boolean> {
  return {
    demo_mode: posture.demoMode,
    cmek_enabled: posture.cmekEnabled,
    json_store: posture.caseStore === "json" || posture.caseStore === "file",
    memory_store: posture.caseStore === "memory",
    sqlite_store: posture.caseStore === "sqlite",
    postgres_store: posture.caseStore === "postgres",
    database_url_present: posture.databaseUrlPresent,
    sarvam_key_present: posture.sarvamKeyPresent,
    whisper_key_present: posture.whisperKeyPresent,
    wisprflow_key_present: posture.wisprflowKeyPresent,
    gemini_key_present: posture.geminiKeyPresent,
    auth_secret_present: posture.authJwtSecretPresent,
    crew_url_present: posture.dirghaCrewUrlPresent,
  };
}

/**
 * Appends the `config_applied` row to the ledger's pre-auth sentinel partition
 * (there is no tenant at boot). Fail-open: returns `false` instead of throwing
 * when the ledger refuses, so boot posture never blocks a valid startup.
 */
export async function emitConfigApplied(
  ledger: AuditLedgerStore,
  now: () => number,
  posture: ConfigPosture,
): Promise<boolean> {
  try {
    await ledger.append({
      eventId: createAuditId(),
      atISO: new Date(now()).toISOString(),
      actorType: "system",
      actorId: "sancho-server",
      action: "config_applied",
      metadata: configAppliedMetadata(posture),
    });
    return true;
  } catch {
    return false;
  }
}
