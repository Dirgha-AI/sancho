import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createBackup, restoreBackup, verifyBackup } from "../src/clinic/backup.js";
import { ClinicAccounts } from "../src/clinic/identity.js";
import { SqliteCaseStore } from "../src/store/sqlite-case-store.js";
import { clinicFixture, CLINIC_PASSWORD, post, prescriptionInput } from "./helpers/clinic.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), "sancho-restore-target-"));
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
      const bundle = JSON.parse(gunzipSync(readFileSync(backup.file)).toString("utf8")) as {
        receipts: Array<{ signature: string }>;
      };
      const receipt = bundle.receipts[0];
      if (receipt === undefined) throw new Error("expected a receipt");
      const last = receipt.signature.slice(-1);
      receipt.signature = `${receipt.signature.slice(0, -1)}${last === "A" ? "B" : "A"}`;
      const tampered = join(target, "tampered.json.gz");
      writeFileSync(tampered, gzipSync(Buffer.from(JSON.stringify(bundle))));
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
      const bundle = JSON.parse(gunzipSync(readFileSync(backup.file)).toString("utf8")) as {
        database: { base64: string };
      };
      const first = bundle.database.base64[0] === "A" ? "B" : "A";
      bundle.database.base64 = `${first}${bundle.database.base64.slice(1)}`;
      const tampered = join(target, "database-tampered.json.gz");
      writeFileSync(tampered, gzipSync(Buffer.from(JSON.stringify(bundle))));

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
});
