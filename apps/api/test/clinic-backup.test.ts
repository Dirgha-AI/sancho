import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FhirResource, FhirWriteContext } from "@sancho/core";
import { createBackup, openBackupPayload, restoreBackup, sealBackupPayload, verifyBackup } from "../src/clinic/backup.js";
import { ClinicAccounts } from "../src/clinic/identity.js";
import { SqliteFhirStore } from "../src/providers/sqlite-fhir-store.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";
import { clinicFixture, CLINIC_PASSWORD, post, prescriptionInput } from "./helpers/clinic.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const FHIR_AT = "2026-12-05T09:00:00.000Z";
const FHIR_CONTEXT: FhirWriteContext = {
  actorId: "dr-asha",
  actorRole: "clinician",
  atISO: FHIR_AT,
  sessionId: "day-2026-12-05-opd",
};

const FHIR_PATIENT: FhirResource = {
  resourceType: "Patient",
  id: "patient-backup-1",
  identifier: [{ system: "urn:sancho:pseudonymous-case", value: "patient-backup-1" }],
};

const FHIR_OBSERVATION: FhirResource = {
  resourceType: "Observation",
  id: "observation-backup-1",
  status: "preliminary",
  code: { text: "fever" },
  subject: { reference: "urn:uuid:patient-backup-1" },
  effectiveDateTime: FHIR_AT,
  valueString: "teen din se bukhaar hai",
};

function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), "sancho-restore-target-"));
}

/** Decrypts a v3 backup, mutates the inner bundle, re-seals it (F1 tamper path). */
function tamperedBackup(file: string, mutate: (bundle: Record<string, unknown>) => void): Buffer {
  const bundle = JSON.parse(gunzipSync(openBackupPayload(readFileSync(file))).toString("utf8")) as Record<string, unknown>;
  mutate(bundle);
  return sealBackupPayload(gzipSync(Buffer.from(JSON.stringify(bundle))));
}

async function approvedFixture(): Promise<{
  readonly fixture: ReturnType<typeof clinicFixture>;
  readonly caseId: string;
}> {
  const fixture = clinicFixture();
  const login = await fixture.app.request(
    "/v1/clinic/login",
    post({ clinicianId: "dr-asha", password: CLINIC_PASSWORD }),
  );
  const session = (await login.json()) as { token: string };
  const record = makeSyntheticCase();
  await fixture.app.request("/v1/cases", post(record));
  const approved = await fixture.app.request(
    `/v1/cases/${record.id}/approve`,
    post({ prescription: prescriptionInput() }, { authorization: `Bearer ${session.token}` }),
  );
  expect(approved.status).toBe(200);
  return { fixture, caseId: record.id };
}

describe("clinic backup and restore", () => {
  beforeAll(() => {
    process.env.CLINIC_BACKUP_PASSPHRASE = "clinic-backup-test-passphrase";
  });
  afterAll(() => {
    delete process.env.CLINIC_BACKUP_PASSPHRASE;
  });

  it("round-trips the store, clinician keys and signed receipts", async () => {
    const { fixture, caseId } = await approvedFixture();
    const target = temporaryDirectory();
    try {
      const backup = createBackup({ clinicDir: fixture.dir });
      expect(existsSync(backup.file)).toBe(true);
      expect(backup.receipts).toBe(1);

      const verified = verifyBackup(backup.file);
      expect(verified.receiptsVerified).toBe(1);
      expect(verified.cases).toBe(1);

      writeFileSync(join(target, "sentinel.txt"), "keep me");
      const restored = restoreBackup({ clinicDir: target, file: backup.file });
      expect(restored.receiptsVerified).toBe(1);
      expect(readFileSync(join(target, "sentinel.txt"), "utf8")).toBe("keep me");

      const store = new SqliteCaseStore(join(target, "data", "sancho.db"));
      try {
        const record = await store.get(caseId);
        expect(record?.clinicianStatus).toBe("approved");
        expect(record?.prescriptions).toHaveLength(1);
        expect(store.integrityCheck()).toBe("ok");
      } finally {
        store.close();
      }

      const accounts = new ClinicAccounts(join(target, "accounts"));
      expect(accounts.authenticate("dr-asha", CLINIC_PASSWORD)).toBe(true);
      expect(accounts.hasSigningKey("dr-asha")).toBe(true);
    } finally {
      fixture.close();
      rmSync(target, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses a backup with a tampered receipt and leaves the target untouched", async () => {
    const { fixture } = await approvedFixture();
    const target = temporaryDirectory();
    try {
      const backup = createBackup({ clinicDir: fixture.dir });
      const tampered = join(target, "tampered.json.gz");
      writeFileSync(tampered, tamperedBackup(backup.file, (bundle) => {
        const receipts = bundle["receipts"] as Array<{ signature: string }>;
        const receipt = receipts[0];
        if (receipt === undefined) throw new Error("expected a receipt");
        const last = receipt.signature.slice(-1);
        receipt.signature = `${receipt.signature.slice(0, -1)}${last === "A" ? "B" : "A"}`;
      }));
      writeFileSync(join(target, "sentinel.txt"), "keep me");

      expect(() => restoreBackup({ clinicDir: target, file: tampered })).toThrow(/invalid receipt/i);
      expect(readFileSync(join(target, "sentinel.txt"), "utf8")).toBe("keep me");
      expect(existsSync(join(target, "data", "sancho.db"))).toBe(false);
    } finally {
      fixture.close();
      rmSync(target, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses a backup whose database bytes do not match the manifest hash", async () => {
    const { fixture } = await approvedFixture();
    const target = temporaryDirectory();
    try {
      const backup = createBackup({ clinicDir: fixture.dir });
      const tampered = join(target, "database-tampered.json.gz");
      writeFileSync(tampered, tamperedBackup(backup.file, (bundle) => {
        const database = bundle["database"] as { base64: string };
        const first = database.base64[0] === "A" ? "B" : "A";
        database.base64 = `${first}${database.base64.slice(1)}`;
      }));

      expect(() => restoreBackup({ clinicDir: target, file: tampered })).toThrow(/SHA-256/);
      expect(existsSync(join(target, "data", "sancho.db"))).toBe(false);
    } finally {
      fixture.close();
      rmSync(target, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses to archive an account whose signing key file is missing", async () => {
    const { fixture } = await approvedFixture();
    try {
      unlinkSync(join(fixture.dir, "accounts", "dr-asha.key"));
      expect(() => createBackup({ clinicDir: fixture.dir })).toThrow(/no signing key/);
    } finally {
      fixture.close();
    }
  }, 20_000);

  it("archives the FHIR store with the same SQLite snapshot and restores it searchable", async () => {
    const { fixture } = await approvedFixture();
    const target = temporaryDirectory();
    const sourceStore = new SqliteFhirStore(join(fixture.dir, "data", "fhir.db"));
    try {
      await sourceStore.create(FHIR_PATIENT, FHIR_CONTEXT);
      await sourceStore.create(FHIR_OBSERVATION, FHIR_CONTEXT);
      await sourceStore.update("Patient", FHIR_PATIENT.id, { ...FHIR_PATIENT, name: [{ family: "Synthetic" }] }, FHIR_CONTEXT);
      expect((await sourceStore.history("Patient", FHIR_PATIENT.id)).map((entry) => entry.versionId)).toEqual(["1", "2"]);
    } finally {
      sourceStore.close();
    }

    try {
      const backup = createBackup({ clinicDir: fixture.dir });
      expect(backup.fhirRecords).toBe(2);
      expect(backup.fhirDatabaseBytes).toBeGreaterThan(0);
      const verified = verifyBackup(backup.file);
      expect(verified.fhirRecords).toBe(2);

      restoreBackup({ clinicDir: target, file: backup.file });
      const restored = new SqliteFhirStore(join(target, "data", "fhir.db"));
      try {
        const found = await restored.search({ patientId: FHIR_PATIENT.id });
        expect(found.map((entry) => `${entry.resource.resourceType}/${entry.resource.id}`)).toEqual([
          "Observation/observation-backup-1",
          "Patient/patient-backup-1",
        ]);
        expect((await restored.history("Patient", FHIR_PATIENT.id)).map((entry) => entry.versionId)).toEqual(["1", "2"]);
        expect((await restored.read("Observation", FHIR_OBSERVATION.id))?.resource.valueString).toBe(
          "teen din se bukhaar hai",
        );
        expect(restored.integrityCheck()).toBe("ok");
      } finally {
        restored.close();
      }
    } finally {
      fixture.close();
      rmSync(target, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses a backup whose FHIR database bytes do not match the manifest hash, and writes nothing", async () => {
    const { fixture } = await approvedFixture();
    const sourceStore = new SqliteFhirStore(join(fixture.dir, "data", "fhir.db"));
    try {
      await sourceStore.create(FHIR_PATIENT, FHIR_CONTEXT);
    } finally {
      sourceStore.close();
    }
    const target = temporaryDirectory();
    try {
      const backup = createBackup({ clinicDir: fixture.dir });
      const tampered = join(target, "fhir-database-tampered.json.gz");
      writeFileSync(tampered, tamperedBackup(backup.file, (bundle) => {
        const fhirDatabase = bundle["fhirDatabase"] as { base64: string };
        const first = fhirDatabase.base64[0] === "A" ? "B" : "A";
        fhirDatabase.base64 = `${first}${fhirDatabase.base64.slice(1)}`;
      }));
      writeFileSync(join(target, "sentinel.txt"), "keep me");

      expect(() => verifyBackup(tampered)).toThrowError(
        expect.objectContaining({ code: "clinic_backup_fhir_database_tampered" }),
      );
      expect(() => restoreBackup({ clinicDir: target, file: tampered })).toThrowError(
        expect.objectContaining({ code: "clinic_backup_fhir_database_tampered" }),
      );
      expect(readFileSync(join(target, "sentinel.txt"), "utf8")).toBe("keep me");
      expect(existsSync(join(target, "data", "sancho.db"))).toBe(false);
      expect(existsSync(join(target, "data", "fhir.db"))).toBe(false);
    } finally {
      fixture.close();
      rmSync(target, { recursive: true, force: true });
    }
  }, 20_000);

  it("refuses an archive that predates the FHIR store instead of restoring it short", async () => {
    const target = temporaryDirectory();
    try {
      const legacy = join(target, "legacy.json.gz");
      writeFileSync(
        legacy,
        gzipSync(Buffer.from(JSON.stringify({ format: "sancho-clinic-backup", version: 1, createdAtISO: FHIR_AT }))),
      );
      expect(() => verifyBackup(legacy)).toThrowError(
        expect.objectContaining({ code: "clinic_backup_version_unsupported" }),
      );
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it("refuses a plaintext v2 bundle (F1): readable PHI/keys are no longer restorable", async () => {
    const target = temporaryDirectory();
    try {
      const legacy = join(target, "plain-v2.json.gz");
      writeFileSync(
        legacy,
        gzipSync(Buffer.from(JSON.stringify({ format: "sancho-clinic-backup", version: 2, createdAtISO: FHIR_AT }))),
      );
      expect(() => verifyBackup(legacy)).toThrowError(
        expect.objectContaining({ code: "clinic_backup_encryption_required" }),
      );
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it("refuses to create a backup with no encryption key configured (F1)", async () => {
    const { fixture } = await approvedFixture();
    const saved = process.env.CLINIC_BACKUP_PASSPHRASE;
    delete process.env.CLINIC_BACKUP_PASSPHRASE;
    delete process.env.CLINIC_BACKUP_RECIPIENT_PEM;
    try {
      expect(() => createBackup({ clinicDir: fixture.dir })).toThrowError(
        expect.objectContaining({ code: "clinic_backup_key_required" }),
      );
    } finally {
      process.env.CLINIC_BACKUP_PASSPHRASE = saved;
      fixture.close();
    }
  });

  it("writes only ciphertext to disk and fails decryption with a wrong passphrase (F1)", async () => {
    const { fixture } = await approvedFixture();
    try {
      const backup = createBackup({ clinicDir: fixture.dir });
      const raw = readFileSync(backup.file, "utf8");
      expect(raw).not.toContain("PRIVATE KEY");
      expect(raw).not.toContain("clinicians");
      expect(() => verifyBackup(backup.file, { passphrase: "wrong-passphrase" })).toThrowError(
        expect.objectContaining({ code: "clinic_backup_decrypt_failed" }),
      );
    } finally {
      fixture.close();
    }
  });
});
