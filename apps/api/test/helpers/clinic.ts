import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app.js";
import { createUuidV4 } from "@sancho/core";
import { ClinicAccounts } from "../../src/clinic/identity.js";
import { ReceiptStore } from "../../src/clinic/receipts.js";
import { ClinicRuntime } from "../../src/clinic/runtime.js";
import { SqliteFhirStore } from "../../src/providers/sqlite-fhir-store.js";
import { SqliteCaseStore } from "../../src/store/sqlite-case-store.js";

export const CLINIC_SECRET = "synthetic-clinic-jwt-secret-0123456789";
export const CLINIC_ORG = "clinic-local";
export const CLINIC_PASSWORD = "synthetic-password";

export interface ClinicFixture {
  readonly dir: string;
  readonly store: SqliteCaseStore;
  readonly fhirStore: SqliteFhirStore | undefined;
  readonly accounts: ClinicAccounts;
  readonly receipts: ReceiptStore;
  readonly runtime: ClinicRuntime;
  readonly app: ReturnType<typeof createApp>;
  /** Closes the FHIR store once, so a test can simulate a process exit and reopen it. */
  closeFhirStore(): void;
  close(): void;
}

export function clinicFixture(
  options: { readonly airGapped?: boolean; readonly fhir?: boolean } = {},
): ClinicFixture {
  const dir = mkdtempSync(join(tmpdir(), "sancho-clinic-test-"));
  mkdirSync(join(dir, "data"), { recursive: true, mode: 0o700 });
  const accounts = new ClinicAccounts(join(dir, "accounts"));
  accounts.add({ id: "dr-asha", name: "Dr Asha", password: CLINIC_PASSWORD });
  const receipts = new ReceiptStore(join(dir, "receipts"));
  const store = new SqliteCaseStore(join(dir, "data", "sancho.db"));
  const fhirStore = options.fhir === true ? new SqliteFhirStore(join(dir, "data", "fhir.db")) : undefined;
  const runtime = new ClinicRuntime({
    directory: dir,
    organizationId: CLINIC_ORG,
    airGapped: options.airGapped ?? true,
    minFreeBytes: 0,
    accounts,
    receipts,
    auth: { jwtSecret: CLINIC_SECRET, jwtIssuer: "sancho-local" },
  });
  const app = createApp(
    {
      demoMode: true,
      jwtSecret: CLINIC_SECRET,
      jwtIssuer: "sancho-local",
      clinic: runtime,
    },
    { store, ...(fhirStore === undefined ? {} : { fhirStore }) },
  );
  let fhirOpen = fhirStore !== undefined;
  const closeFhirStore = (): void => {
    if (!fhirOpen) return;
    fhirOpen = false;
    fhirStore?.close();
  };
  return {
    dir,
    store,
    fhirStore,
    accounts,
    receipts,
    runtime,
    app,
    closeFhirStore,
    close() {
      store.close();
      closeFhirStore();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function post(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

export function prescriptionInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: createUuidV4(),
    medicineName: "Synthetic Medicine",
    strength: "10 mg",
    dose: "1 tablet",
    frequency: "once a day",
    duration: "7 days",
    schedule: { timesOfDay: ["08:00"], startDate: "2026-11-18", durationDays: 7 },
    patientLanguage: "en",
    instructionText: "Take one tablet each morning.",
    instructionReview: "reviewed",
    acknowledgedUnreviewed: false,
    ...overrides,
  };
}
