import { describe, expect, it } from "vitest";
import { createDataKey } from "@/store/crypto";
import type { SanchoDb } from "@/store/db";
import {
  APPOINTMENT_STORAGE_KEY,
  bookAppointment,
  cancelAppointment,
  nextAppointment,
  rescheduleAppointment,
  type AppointmentStorageLike,
  type ClinicAppointment,
} from "./store";
import {
  APPOINTMENTS_VAULT_ROW_ID,
  createAppointmentVault,
  migrateLegacyAppointments,
  openAppointmentVault,
  type AppointmentVault,
} from "./vault";

interface FakeRow {
  id: string;
  createdAt: string;
  env: unknown;
}

/** In-memory stand-in for the vault's Dexie `audit` EnvRow + `keys` tables (reminders/store.test.ts pattern). */
function fakeDb() {
  const rows = new Map<string, FakeRow>();
  const keys = new Map<string, { id: string; key: CryptoKey }>();
  const db = {
    audit: {
      get: async (id: string) => rows.get(id),
      put: async (row: FakeRow) => {
        rows.set(row.id, row);
      },
    },
    keys: {
      get: async (id: string) => keys.get(id),
      put: async (row: { id: string; key: CryptoKey }) => {
        keys.set(row.id, row);
      },
      add: async (row: { id: string; key: CryptoKey }) => {
        if (keys.has(row.id)) throw new Error("ConstraintError");
        keys.set(row.id, row);
      },
    },
  } as unknown as SanchoDb;
  return { db, rows, keys };
}

function fakeStorage(initial: ReadonlyMap<string, string> = new Map()) {
  const map = new Map(initial);
  const storage: AppointmentStorageLike & { setItem(k: string, v: string): void } = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
  return { map, storage };
}

function makeAppt(id: string, dateISO: string, timeSlot: string, doctorName = "Dr. Sealed Test"): ClinicAppointment {
  return {
    id,
    dateISO,
    timeSlot,
    doctorName,
    locationEn: "Sealed PHC",
    locationHi: "सीलबंद केंद्र",
    mode: "clinic",
    status: "booked",
  };
}

const BASE = new Date(2026, 11, 9);

describe("encrypted appointment vault", () => {
  it("persists a multi-appointment list across vault instances over the same db+key", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault = createAppointmentVault(db, key);

    let list: readonly ClinicAppointment[] = [];
    list = bookAppointment(list, makeAppt("a1", "2026-12-10", "11:00 AM"));
    list = bookAppointment(list, makeAppt("a2", "2026-12-12", "02:30 PM"));
    await vault.saveAll(list);

    const reopened = createAppointmentVault(db, key);
    const loaded = await reopened.list();
    expect(loaded.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(nextAppointment(loaded, BASE)?.id).toBe("a1");
  });

  it("seals at rest: stored ciphertext contains no doctor name or location plaintext", async () => {
    const { db, rows } = fakeDb();
    const key = await createDataKey();
    const vault = createAppointmentVault(db, key);
    await vault.saveAll([makeAppt("a1", "2026-12-10", "11:00 AM")]);

    const row = rows.get(APPOINTMENTS_VAULT_ROW_ID);
    expect(row).toBeDefined();
    const ct = (row?.env as { ct: ArrayBuffer }).ct;
    const plaintext = new TextDecoder().decode(ct);
    expect(plaintext).not.toContain("Dr. Sealed Test");
    expect(plaintext).not.toContain("Sealed PHC");
    expect(plaintext).not.toContain("2026-12-10");
  });

  it("reschedule + cancel survive a vault round-trip", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault: AppointmentVault = createAppointmentVault(db, key);

    let list: readonly ClinicAppointment[] = [];
    list = bookAppointment(list, makeAppt("a1", "2026-12-10", "11:00 AM"));
    list = bookAppointment(list, makeAppt("a2", "2026-12-12", "11:00 AM"));
    list = rescheduleAppointment(list, "a1", { dateISO: "2026-12-11", timeSlot: "04:00 PM", mode: "voice" });
    list = cancelAppointment(list, "a2");
    await vault.saveAll(list);

    const loaded = await createAppointmentVault(db, key).list();
    expect(loaded.find((a) => a.id === "a1")).toMatchObject({
      dateISO: "2026-12-11",
      timeSlot: "04:00 PM",
      mode: "voice",
      status: "booked",
    });
    expect(loaded.find((a) => a.id === "a2")?.status).toBe("cancelled");
    expect(nextAppointment(loaded, BASE)?.id).toBe("a1");
  });

  it("migrates the legacy plaintext appointment into the vault and scrubs the plaintext key", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault = createAppointmentVault(db, key);
    const legacy = makeAppt("appt-legacy", "2026-12-10", "11:00 AM", "Dr. Legacy");
    const { map, storage } = fakeStorage(
      new Map([[APPOINTMENT_STORAGE_KEY, JSON.stringify(legacy)]]),
    );
    expect(map.get(APPOINTMENT_STORAGE_KEY)).toContain("Dr. Legacy");

    const merged = await migrateLegacyAppointments(storage, vault);

    expect(merged.map((a) => a.id)).toEqual(["appt-legacy"]);
    // Plaintext scrubbed only after the sealed vault save succeeded.
    expect(map.has(APPOINTMENT_STORAGE_KEY)).toBe(false);
    const persisted = await createAppointmentVault(db, key).list();
    expect(persisted.map((a) => a.id)).toEqual(["appt-legacy"]);
    expect(nextAppointment(persisted, BASE)?.id).toBe("appt-legacy");
  });

  it("migration is idempotent and a failed vault save keeps the legacy key", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault = createAppointmentVault(db, key);
    const legacy = makeAppt("appt-legacy", "2026-12-10", "11:00 AM");
    const { map, storage } = fakeStorage(
      new Map([[APPOINTMENT_STORAGE_KEY, JSON.stringify(legacy)]]),
    );
    await migrateLegacyAppointments(storage, vault);
    // Second run: legacy key already gone, list unchanged (no duplicate).
    const again = await migrateLegacyAppointments(storage, vault);
    expect(again).toHaveLength(1);
    expect(map.has(APPOINTMENT_STORAGE_KEY)).toBe(false);

    const failingVault: AppointmentVault = {
      list: async () => [],
      saveAll: async () => {
        throw new Error("quota");
      },
    };
    const retry = fakeStorage(new Map([[APPOINTMENT_STORAGE_KEY, JSON.stringify(legacy)]]));
    await expect(migrateLegacyAppointments(retry.storage, failingVault)).rejects.toThrow("quota");
    expect(retry.map.has(APPOINTMENT_STORAGE_KEY)).toBe(true);
  });

  it("openAppointmentVault creates the shared dek once and reopens with a working key", async () => {
    const { db, keys } = fakeDb();
    const first = await openAppointmentVault(db);
    await first.saveAll([makeAppt("a1", "2026-12-10", "11:00 AM")]);
    const second = await openAppointmentVault(db);
    expect(keys.size).toBe(1);
    expect((await second.list()).map((a) => a.id)).toEqual(["a1"]);
  });

  it("drops invalid rows on read instead of throwing", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vault = createAppointmentVault(db, key);
    await vault.saveAll([
      makeAppt("ok", "2026-12-10", "11:00 AM"),
      { id: "bad" } as ClinicAppointment,
    ]);
    const loaded = await vault.list();
    expect(loaded.map((a) => a.id)).toEqual(["ok"]);
  });
});
