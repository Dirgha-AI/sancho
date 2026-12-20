import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MfaService } from "../src/auth/mfa.js";
import { base32Decode, base32Encode, generateTotp, generateTotpSecret, hotp, totpCounter, verifyTotp } from "../src/auth/totp.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const SECRET = ["synthetic", "jwt", "secret", "fixture"].join("-");
const NOW = Date.parse("2026-12-19T12:00:00.000Z");

function bearer(subjectId: string, roles: string[] = ["patient"], claims: Record<string, unknown> = {}): string {
  return signJwtForTests({
    secret: SECRET,
    organizationId: "org-a",
    subjectId,
    roles: roles as never,
    expiresAt: Math.floor(NOW / 1000) + 3600,
    claims,
  });
}

function headers(token: string, extra: Record<string, string> = {}): HeadersInit {
  return { "content-type": "application/json", authorization: `Bearer ${token}`, ...extra };
}

describe("TOTP primitive (RFC 6238)", () => {
  it("matches the RFC 6238 SHA-1 test vector and round-trips base32", () => {
    const secret = base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Encode(secret)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(hotp(secret, Math.floor(59 / 30), 8)).toBe("94287082");
  });

  it("verifies within the ±1 step window and rejects outside it or malformed input", () => {
    const secret = generateTotpSecret();
    const code = generateTotp(secret, NOW);
    expect(verifyTotp(secret, code, NOW)).toMatchObject({ valid: true, counter: totpCounter(NOW) });
    expect(verifyTotp(secret, generateTotp(secret, NOW - 30_000), NOW).valid).toBe(true);
    expect(verifyTotp(secret, generateTotp(secret, NOW + 30_000), NOW).valid).toBe(true);
    expect(verifyTotp(secret, generateTotp(secret, NOW - 90_000), NOW).valid).toBe(false);
    expect(verifyTotp(secret, generateTotp(secret, NOW + 90_000), NOW).valid).toBe(false);
    expect(verifyTotp(secret, "12345", NOW).valid).toBe(false);
    expect(verifyTotp("not-base32!", code, NOW).valid).toBe(false);
  });
});

describe("MfaService enrollment and step-up", () => {
  it("enrolls, confirms, issues a bound short-lived step-up token and blocks replay", () => {
    let now = NOW;
    const mfa = new MfaService({ now: () => now, stepUpTtlMs: 60_000 });
    const enrollment = mfa.enroll("org-a", "subject-1");
    expect(enrollment.otpauthUri).toContain("otpauth://totp/");
    expect(enrollment.otpauthUri).toContain("secret=");
    expect(mfa.isEnrolled("org-a", "subject-1")).toBe(false);

    const code = generateTotp(enrollment.secret, now);
    expect(() => mfa.confirm("org-a", "subject-1", "000000" === code ? "111111" : "000000")).toThrow();
    mfa.confirm("org-a", "subject-1", code);
    expect(mfa.isEnrolled("org-a", "subject-1")).toBe(true);
    expect(() => mfa.enroll("org-a", "subject-1")).toThrow();

    const nextCode = generateTotp(enrollment.secret, now + 30_000);
    now += 30_000;
    const grant = mfa.stepUp("org-a", "subject-1", nextCode);
    expect(mfa.verifyStepUp(grant.token, "org-a", "subject-1")).toBe(true);
    expect(mfa.verifyStepUp(grant.token, "org-b", "subject-1")).toBe(false);
    expect(mfa.verifyStepUp(grant.token, "org-a", "subject-2")).toBe(false);
    // Same TOTP code cannot be replayed.
    expect(() => mfa.stepUp("org-a", "subject-1", nextCode)).toThrow();

    now += 61_000;
    expect(mfa.verifyStepUp(grant.token, "org-a", "subject-1")).toBe(false);
  });

  it("throttles repeated failed codes", () => {
    let now = NOW;
    const mfa = new MfaService({ now: () => now, maxFailures: 3 });
    const enrollment = mfa.enroll("org-a", "subject-1");
    mfa.confirm("org-a", "subject-1", generateTotp(enrollment.secret, now));
    const wrong = generateTotp(enrollment.secret, now).replace(/\d/u, (d) => (d === "9" ? "0" : String(Number(d) + 1)));
    now += 30_000;
    const fresh = generateTotp(enrollment.secret, now);
    const bad = fresh === wrong ? "000000" : "111111";
    for (let i = 0; i < 3; i += 1) expect(() => mfa.stepUp("org-a", "subject-1", bad)).toThrow();
    expect(() => mfa.stepUp("org-a", "subject-1", fresh)).toThrow(/rate_limited|too many/i);
  });
});

describe("MFA step-up enforcement on API routes", () => {
  it("gates sensitive actions when mfaRequired, accepts amr or a live step-up token, and rejects replay/binding/expiry", async () => {
    let now = NOW;
    const store = new MemoryCaseStore();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET, mfaRequired: true },
      { store, now: () => now },
    );
    const patient = bearer("patient-1", ["patient"]);
    const record = makeSyntheticCase();
    const created = await app.request("/v1/cases", {
      method: "POST",
      headers: headers(patient),
      body: JSON.stringify(record),
    });
    expect(created.status).toBe(201);

    // No MFA signal -> sensitive export is refused with step_up_required.
    const denied = await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(patient) });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "step_up_required" }) }),
    );

    // Identity-provider MFA claim satisfies step-up.
    const amrToken = bearer("patient-1", ["patient"], { amr: ["pwd", "otp"] });
    expect((await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(amrToken) })).status).toBe(200);

    // Local TOTP enrollment + step-up.
    const enroll = await app.request("/v1/auth/mfa/enroll", { method: "POST", headers: headers(patient) });
    expect(enroll.status).toBe(201);
    const { secret } = (await enroll.json()) as { secret: string };
    const code = generateTotp(secret, now);
    const wrongCode = generateTotp(generateTotpSecret(), now);
    const wrong = await app.request("/v1/auth/mfa/step-up", {
      method: "POST",
      headers: headers(patient),
      body: JSON.stringify({ code: wrongCode === code ? "000000" : wrongCode }),
    });
    expect(wrong.status).toBe(403);

    const verify = await app.request("/v1/auth/mfa/verify", {
      method: "POST",
      headers: headers(patient),
      body: JSON.stringify({ code }),
    });
    expect(verify.status).toBe(200);
    const status = await app.request("/v1/auth/mfa/status", { headers: headers(patient) });
    expect(await status.json()).toEqual({ enabled: true, required: true });

    now += 30_000;
    const freshCode = generateTotp(secret, now);
    const stepUp = await app.request("/v1/auth/mfa/step-up", {
      method: "POST",
      headers: headers(patient),
      body: JSON.stringify({ code: freshCode }),
    });
    expect(stepUp.status).toBe(200);
    const { stepUpToken } = (await stepUp.json()) as { stepUpToken: string };
    expect((await app.request(`/v1/cases/${record.id}/fhir`, {
      headers: headers(patient, { "X-Step-Up-Token": stepUpToken }),
    })).status).toBe(200);

    // Bound to subject: another patient cannot reuse it.
    const other = bearer("patient-2", ["patient"]);
    expect((await app.request(`/v1/cases/${record.id}/fhir`, {
      headers: headers(other, { "X-Step-Up-Token": stepUpToken }),
    })).status).toBe(403);

    // Same TOTP code cannot mint a second step-up token.
    const replay = await app.request("/v1/auth/mfa/step-up", {
      method: "POST",
      headers: headers(patient),
      body: JSON.stringify({ code: freshCode }),
    });
    expect(replay.status).toBe(403);

    // Expired step-up token is refused.
    now += 5 * 60 * 1000 + 1000;
    expect((await app.request(`/v1/cases/${record.id}/fhir`, {
      headers: headers(patient, { "X-Step-Up-Token": stepUpToken }),
    })).status).toBe(403);

    // Sensitive delete is gated too; unauthenticated MFA endpoints are 401.
    const deleteDenied = await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers(patient) });
    expect(deleteDenied.status).toBe(403);
    expect((await app.request("/v1/auth/mfa/enroll", { method: "POST" })).status).toBe(401);
  });

  it("leaves sensitive actions ungated when mfaRequired is false", async () => {
    const store = new MemoryCaseStore();
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store, now: () => NOW });
    const patient = bearer("patient-1", ["patient"]);
    const record = makeSyntheticCase();
    expect((await app.request("/v1/cases", {
      method: "POST",
      headers: headers(patient),
      body: JSON.stringify(record),
    })).status).toBe(201);
    expect((await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(patient) })).status).toBe(200);
  });
});
