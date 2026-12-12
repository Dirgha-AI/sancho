import type { CheckInOptIns, MedAnswer } from "./flow";
import type { MedStock } from "./stock";

/**
 * Check-in session store (PR1 memory implementation).
 *
 * The screen writes through this interface at each event; a durable
 * implementation (server sync) replaces the class behind the same shape
 * in a later PR. Arrays are exposed read-only-by-convention for tests —
 * the store is the only writer.
 */

export interface SymptomLogEntry {
  readonly text: string;
  readonly atISO: string;
}

export interface MedStatusEntry {
  readonly medId: string;
  readonly status: MedAnswer;
  readonly atISO: string;
}

export interface EscalationEntry {
  readonly reasonText: string;
  readonly atISO: string;
}

export interface BookingEntry {
  readonly slotId: string;
  readonly atISO: string;
}

export interface OptInEntry {
  readonly optIns: CheckInOptIns;
  readonly atISO: string;
}

export interface PharmacyEventEntry {
  readonly kind:
    | "draft_created" | "payment_opened" | "placed_demo" | "cancelled"
    | "substitution_pending" | "substitution_accepted" | "substitution_rejected"
    | "payment_intent_created" | "payment_confirmed" | "cod_confirmed";
  readonly atISO: string;
}

export interface CheckInStore {
  logSymptom(entry: SymptomLogEntry): void;
  logMedStatus(entry: MedStatusEntry): void;
  escalate(entry: EscalationEntry): void;
  bookDemo(entry: BookingEntry): void;
  setOptIns(entry: OptInEntry): void;
  recordPharmacyEvent(entry: PharmacyEventEntry): void;
  /** PH1: persist a patient-confirmed (or clinic-record) stock update. */
  setMedStock(stock: MedStock): void;
}

export class MemoryCheckInStore implements CheckInStore {
  readonly symptoms: SymptomLogEntry[] = [];
  readonly medStatuses: MedStatusEntry[] = [];
  readonly escalations: EscalationEntry[] = [];
  readonly bookings: BookingEntry[] = [];
  readonly optInHistory: OptInEntry[] = [];
  readonly pharmacyEvents: PharmacyEventEntry[] = [];
  readonly medStocks: MedStock[] = [];

  logSymptom(entry: SymptomLogEntry): void {
    this.symptoms.push(entry);
  }

  logMedStatus(entry: MedStatusEntry): void {
    this.medStatuses.push(entry);
  }

  escalate(entry: EscalationEntry): void {
    this.escalations.push(entry);
  }

  bookDemo(entry: BookingEntry): void {
    this.bookings.push(entry);
  }

  setOptIns(entry: OptInEntry): void {
    this.optInHistory.push(entry);
  }

  recordPharmacyEvent(entry: PharmacyEventEntry): void {
    this.pharmacyEvents.push(entry);
  }

  setMedStock(stock: MedStock): void {
    const idx = this.medStocks.findIndex((s) => s.medId === stock.medId);
    if (idx >= 0) this.medStocks[idx] = stock;
    else this.medStocks.push(stock);
  }
}
