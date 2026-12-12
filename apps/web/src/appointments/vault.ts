import { createDataKey, open, seal } from "@/store/crypto";
import { SanchoDb } from "@/store/db";
import {
  parseLegacyAppointment,
  sanitizeAppointments,
  scrubLegacyAppointment,
  sortAppointments,
  type AppointmentStorageLike,
  type ClinicAppointment,
} from "./store";

/**
 * Encrypted multi-appointment persistence in the EXISTING Sancho vault,
 * following the `reminders/store.ts` pattern: the same Dexie
 * database (`SanchoDb`, database `sancho`), the same AES-GCM data key
 * (`keys` table, id `dek`), and the same `seal`/`open` envelope helpers.
 * No `store/local.ts` edit is needed and none is made.
 *
 * Storage shape: the whole appointment list is sealed as one JSON payload in
 * a single reserved vault row (`APPOINTMENTS_VAULT_ROW_ID`) in the generic
 * `audit` EnvRow table. LIMITATION (see merge notes): the vault schema has
 * no dedicated appointments table yet, so this reuses a generic envelope
 * table with a reserved id prefix that no other writer uses. The proper
 * follow-up is a future Dexie `appointments` table owned by the vault
 * owner; moving the row then is a data-only change because the payload is
 * self-describing. `deleteEverything()` in `store/local.ts` clears `db.tables`,
 * which includes this row, so consent-withdrawal purge covers appointments.
 */

export const APPOINTMENTS_VAULT_ROW_ID = "appt:list-v1";

export interface AppointmentVault {
  list(): Promise<readonly ClinicAppointment[]>;
  saveAll(appointments: readonly ClinicAppointment[]): Promise<void>;
}

export function createAppointmentVault(db: SanchoDb, key: CryptoKey): AppointmentVault {
  return {
    async list() {
      const row = await db.audit.get(APPOINTMENTS_VAULT_ROW_ID);
      if (!row) return [];
      const value = (await open(key, row.env)) as { readonly appointments?: unknown };
      return sanitizeAppointments(value?.appointments);
    },
    async saveAll(appointments) {
      await db.audit.put({
        id: APPOINTMENTS_VAULT_ROW_ID,
        createdAt: new Date().toISOString(),
        env: await seal(key, { appointments: [...appointments] }),
      });
    },
  };
}

/**
 * Opens the encrypted appointment vault on the app database, creating the
 * shared `dek` data key on first use. Uses add-then-read instead of
 * put-then-use: `openLocalStore`/`openReminderStore` may create the same key
 * concurrently, and `add` lets exactly one writer win — the loser re-reads
 * the stored key instead of sealing with a key nobody else has.
 */
export async function openAppointmentVault(db = new SanchoDb()): Promise<AppointmentVault> {
  let row = await db.keys.get("dek");
  if (!row) {
    const key = await createDataKey();
    try {
      await db.keys.add({ id: "dek", key });
    } catch {
      // Lost the create race to another store opener; the stored key wins.
    }
    row = await db.keys.get("dek");
  }
  if (!row) throw new Error("appointment vault: data key unavailable after create");
  return createAppointmentVault(db, row.key);
}

/**
 * One-time legacy migration: imports the legacy plaintext single appointment
 * into the vault list (it becomes the first upcoming appointment by date
 * order), then scrubs the plaintext key. The key is removed only after the
 * vault save succeeds, so a failed save never loses the only copy.
 */
export async function migrateLegacyAppointments(
  storage: AppointmentStorageLike | null | undefined,
  vault: AppointmentVault,
): Promise<readonly ClinicAppointment[]> {
  const legacy = parseLegacyAppointment(storage);
  const current = await vault.list();
  if (!legacy) return current;
  const merged = sortAppointments(
    current.some((item) => item.id === legacy.id) ? current : [legacy, ...current],
  );
  await vault.saveAll(merged);
  scrubLegacyAppointment(storage);
  return merged;
}
