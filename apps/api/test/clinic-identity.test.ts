import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { signJwt } from "../src/middleware/auth.js";
import { verifyReceipt } from "../src/clinic/receipts.js";
import { clinicFixture, CLINIC_ORG, CLINIC_PASSWORD, CLINIC_SECRET, post, prescriptionInput } from "./helpers/clinic.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

describe("clinic clinician identity", () => {
  it("has one signing key per clinician and refuses a duplicate account", () => {
    const fixture = clinicFixture();
    try {
      const keyFile = join(fixture.dir, "accounts", "dr-asha.key");
      expect(readFileSync(keyFile, "utf8")).toContain("BEGIN PRIVATE KEY");
      if (process.platform !== "win32") {
        expect(statSync(keyFile).mode & 0o777).toBe(0o600);
      }
      expect(() =>
        fixture.accounts.add({ id: "dr-asha", name: "Duplicate", password: CLINIC_PASSWORD }),
      ).toThrow(/already exists/);
      expect(() => fixture.accounts.add({ id: "dr-b", name: "Dr B", password: "short" })).toThrow(
        /at least 8/,
      );
      expect(fixture.accounts.authenticate("dr-asha", CLINIC_PASSWORD)).toBe(true);
      expect(fixture.accounts.authenticate("dr-asha", "wrong-password")).toBe(false);
    } finally {
      fixture.close();
    }
  });

  it("signs an approval with the clinician key and writes a verifiable receipt", async () => {
    const fixture = clinicFixture();
    try {
      const login = await fixture.app.request(
        "/v1/clinic/login",
        post({ clinicianId: "dr-asha", password: CLINIC_PASSWORD }),
      );
      expect(login.status).toBe(200);
      const session = (await login.json()) as { token: string };

      const me = await fixture.app.request("/v1/clinic/me", {
        headers: { authorization: `Bearer ${session.token}` },
      });
      expect(await me.json()).toMatchObject({ clinicianId: "dr-asha", name: "Dr Asha", hasSigningKey: true });

      const record = makeSyntheticCase();
      expect(
        (await fixture.app.request("/v1/cases", post(record))).status,
      ).toBe(201);

      const input = prescriptionInput();
      const approved = await fixture.app.request(
        `/v1/cases/${record.id}/approve`,
        post({ prescription: input }, { authorization: `Bearer ${session.token}` }),
      );
      expect(approved.status).toBe(200);
      const body = (await approved.json()) as { receipt: unknown };
      const publicKey = fixture.accounts.publicKeyFor("dr-asha");
      expect(verifyReceipt(body.receipt, publicKey)).toEqual({ ok: true });

      const stored = await fixture.store.get(record.id);
      expect(stored?.clinicianStatus).toBe("approved");
      expect(stored?.prescriptions).toHaveLength(1);

      const receipts = fixture.receipts.list(record.id);
      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.payload.prescriptionId).toBe(input.id);
    } finally {
      fixture.close();
    }
  });

  it("refuses an approval with no session, a foreign organization or a missing key", async () => {
    const fixture = clinicFixture();
    try {
      const record = makeSyntheticCase();
      await fixture.app.request("/v1/cases", post(record));

      const anonymous = await fixture.app.request(
        `/v1/cases/${record.id}/approve`,
        post({ prescription: prescriptionInput() }),
      );
      expect(anonymous.status).toBe(401);

      const foreign = signJwt({
        secret: CLINIC_SECRET,
        issuer: "sancho-local",
        subjectId: "dr-asha",
        organizationId: "another-clinic",
        roles: ["clinician"],
      });
      const crossTenant = await fixture.app.request(
        `/v1/cases/${record.id}/approve`,
        post({ prescription: prescriptionInput() }, { authorization: `Bearer ${foreign}` }),
      );
      expect(crossTenant.status).toBe(403);

      const ghost = signJwt({
        secret: CLINIC_SECRET,
        issuer: "sancho-local",
        subjectId: "dr-ghost",
        organizationId: CLINIC_ORG,
        roles: ["clinician"],
      });
      const missingKey = await fixture.app.request(
        `/v1/cases/${record.id}/approve`,
        post({ prescription: prescriptionInput() }, { authorization: `Bearer ${ghost}` }),
      );
      expect(missingKey.status).toBe(503);
      expect(await missingKey.json()).toEqual({
        error: {
          code: "clinic_key_missing",
          message: "This clinician has no signing key on this box. Approval is refused.",
        },
      });

      const stored = await fixture.store.get(record.id);
      expect(stored?.clinicianStatus).toBe("needs_review");
      expect(stored?.prescriptions).toEqual([]);
      expect(fixture.receipts.count()).toBe(0);
    } finally {
      fixture.close();
    }
  });

  it("rejects a wrong password without revealing whether the account exists", async () => {
    const fixture = clinicFixture();
    try {
      for (const body of [
        { clinicianId: "dr-asha", password: "wrong-password" },
        { clinicianId: "nobody-here", password: CLINIC_PASSWORD },
      ]) {
        const response = await fixture.app.request("/v1/clinic/login", post(body));
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({
          error: {
            code: "unauthenticated",
            message: "A verified bearer token is required for this request.",
          },
        });
      }
    } finally {
      fixture.close();
    }
  });
});
