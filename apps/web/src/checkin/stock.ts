import type { DemoMedication } from "./fixture";

/**
 * PH1 stock core (pure) — pharmacy arc design §1/§6 PH1, simplified field
 * names per the PH1 brief. Patient-confirmed stock only: nothing here infers
 * stock from adherence or auto-decrements. The single decrement path is the
 * explicit patient tap `recordDoseTaken`, which subtracts one dosesPerDay
 * chunk (one scheduled day's doses) and is documented as such.
 */

export type StockSource = "patient_confirmed" | "clinic_record";
export type StockActor = "patient" | "clinic";

export interface MedStock {
  readonly medId: string;
  readonly dosesRemaining: number;
  readonly updatedAtISO: string;
  readonly source: StockSource;
}

export interface DoseSchedule {
  readonly medId: string;
  readonly dosesPerDay: number;
  readonly firstDoseAtISO?: string;
}

export type LowStockOffer = "offer" | "none";

function requireSchedule(stock: MedStock, schedule: DoseSchedule): void {
  if (stock.medId !== schedule.medId) {
    throw new RangeError(`stock/schedule medId mismatch: ${stock.medId} vs ${schedule.medId}`);
  }
  if (!Number.isFinite(schedule.dosesPerDay) || schedule.dosesPerDay <= 0) {
    throw new RangeError(`dosesPerDay must be a positive finite number, got ${schedule.dosesPerDay}`);
  }
  if (!Number.isFinite(stock.dosesRemaining)) {
    throw new RangeError(`dosesRemaining must be finite, got ${stock.dosesRemaining}`);
  }
}

/** Whole days of doses left: floor(dosesRemaining / dosesPerDay), never negative. */
export function daysLeft(stock: MedStock, schedule: DoseSchedule): number {
  requireSchedule(stock, schedule);
  return Math.max(0, Math.floor(Math.max(0, stock.dosesRemaining) / schedule.dosesPerDay));
}

/**
 * Low-stock offer rule: "offer" iff daysLeft <= thresholdDays (default 3).
 * Unknown/invalid stock or schedule (including missing records) never offers.
 */
export function lowStockOffer(
  stock: MedStock | undefined,
  schedule: DoseSchedule | undefined,
  thresholdDays = 3,
): LowStockOffer {
  if (!Number.isFinite(thresholdDays) || thresholdDays < 0) {
    throw new RangeError(`thresholdDays must be a non-negative finite number, got ${thresholdDays}`);
  }
  if (stock === undefined || schedule === undefined) return "none";
  try {
    return daysLeft(stock, schedule) <= thresholdDays ? "offer" : "none";
  } catch {
    return "none";
  }
}

/**
 * Patient-confirmed stock update. The source is derived from the actor
 * (patient -> patient_confirmed, clinic -> clinic_record); an explicit
 * source that contradicts the actor is refused — a patient actor can never
 * write a clinic_record, and vice versa.
 */
export function confirmStock(
  medId: string,
  dosesRemaining: number,
  actor: StockActor,
  source?: StockSource,
  updatedAtISO: string = new Date().toISOString(),
): MedStock {
  if (!Number.isInteger(dosesRemaining) || dosesRemaining < 0) {
    throw new RangeError(`dosesRemaining must be a non-negative integer, got ${dosesRemaining}`);
  }
  const derived: StockSource = actor === "clinic" ? "clinic_record" : "patient_confirmed";
  if (source !== undefined && source !== derived) {
    throw new TypeError(
      `${source} source requires the ${source === "clinic_record" ? "clinic" : "patient"} actor, not ${actor}`,
    );
  }
  return { medId, dosesRemaining, updatedAtISO, source: derived };
}

/**
 * Explicit patient tap "dose taken": decrements by one dosesPerDay chunk
 * (one scheduled day), clamped at zero. This is the ONLY decrement path —
 * med-status answers (taken/not_taken) never call it implicitly. The result
 * is a patient-confirmed record (the tap itself is the confirmation).
 */
export function recordDoseTaken(
  stock: MedStock,
  schedule: DoseSchedule,
  updatedAtISO: string = new Date().toISOString(),
): MedStock {
  requireSchedule(stock, schedule);
  return {
    medId: stock.medId,
    dosesRemaining: Math.max(0, stock.dosesRemaining - schedule.dosesPerDay),
    updatedAtISO,
    source: "patient_confirmed",
  };
}

/** Fixture/demo baseline: schedule derived from the med, stock from stockDays x dosesPerDay. */
export function scheduleForMed(med: DemoMedication): DoseSchedule {
  return { medId: med.id, dosesPerDay: med.dosesPerDay };
}

export function stockForMed(med: DemoMedication, updatedAtISO: string): MedStock {
  return {
    medId: med.id,
    dosesRemaining: Math.max(0, Math.round(med.stockDays * med.dosesPerDay)),
    updatedAtISO,
    source: "patient_confirmed",
  };
}

export const FIXTURE_STOCK_AT_ISO = "2026-12-13T00:00:00.000Z";
