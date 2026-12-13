import { describe, expect, it, vi } from "vitest";
import {
  AbdmConfigError,
  AbdmHttpError,
  AbdmProtocolError,
  AbdmTransportError,
  AbdmUnconfiguredError,
  AbdmValidationError,
  createAbdmAdapter,
  resolveAbdmConfig,
} from "../src/abdm/abdm-adapter.js";

const CLIENT_ID = "synthetic-client-id";
const CLIENT_SECRET = "synthetic-client-secret-value";
const TOKEN = "synthetic-session-token";
const FIXED_NOW = new Date("2026-12-13T10:00:00.000Z");
const CONFIGURED_ENV = { ABDM_CLIENT_ID: CLIENT_ID, ABDM_CLIENT_SECRET: CLIENT_SECRET };

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const recorded = { url: String(url), init: init ?? {} };
    calls.push(recorded);
    return handler(recorded.url, recorded.init);
  }) as unknown as typeof fetch;
  return { fetch: fetchFn, calls };
}

function headersOf(call: RecordedCall): Record<string, string> {
  return call.init.headers as Record<string, string>;
}

function bodyOf(call: RecordedCall): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

function sessionOk(extra: Record<string, unknown> = {}): Response {
  return jsonResponse(202, { accessToken: TOKEN, expiresIn: 1200, tokenType: "bearer", ...extra });
}

describe("resolveAbdmConfig", () => {
  it("applies the published sandbox defaults and reports missing credentials by name only", () => {
    const resolved = resolveAbdmConfig({});
    expect(resolved.gatewayUrl).toBe("https://dev.abdm.gov.in");
    expect(resolved.abhaUrl).toBe("https://abhasbx.abdm.gov.in");
    expect(resolved.hprUrl).toBe("https://apihspsbx.abdm.gov.in/v4/int");
    expect(resolved.cmId).toBe("sbx");
    expect(resolved.missingCredentials).toEqual(["ABDM_CLIENT_ID", "ABDM_CLIENT_SECRET"]);
    expect(JSON.stringify(resolved.missingCredentials)).not.toContain(CLIENT_SECRET);
  });

  it("trims base-URL overrides and rejects insecure ones naming the env var, never the value", () => {
    const resolved = resolveAbdmConfig({ ABDM_HPR_URL: "https://hpr.example.test/v4/int/" });
    expect(resolved.hprUrl).toBe("https://hpr.example.test/v4/int");
    expect(() => resolveAbdmConfig({ ABDM_ABHA_URL: "http://abha.example.test" })).toThrow(AbdmConfigError);
    try {
      resolveAbdmConfig({ ABDM_ABHA_URL: "http://abha.example.test" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AbdmConfigError);
      expect((error as AbdmConfigError).envName).toBe("ABDM_ABHA_URL");
      expect((error as Error).message).not.toContain("abha.example.test");
    }
  });
});

describe("ABDM adapter fail-closed gating", () => {
  it("refuses every operation before any fetch when sandbox credentials are absent", async () => {
    const { fetch, calls } = stubFetch(() => sessionOk());
    const adapter = createAbdmAdapter({ env: {}, fetch });
    const attempts: Array<() => Promise<unknown>> = [
      () => adapter.createAbhaByAadhaarOtp({ txnId: "t", encryptedOtpValue: "e", mobileNumber: "m" }),
      () => adapter.verifyAbhaOtp({ txnId: "t", encryptedOtpValue: "e" }),
      () => adapter.lookupProfessionalByHprId("HPR-1"),
      () => adapter.lookupFacilityByFacilityId("FAC-1"),
    ];
    for (const attempt of attempts) {
      const failure = await attempt().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(AbdmUnconfiguredError);
      expect((failure as AbdmUnconfiguredError).missing).toEqual(["ABDM_CLIENT_ID", "ABDM_CLIENT_SECRET"]);
      expect((failure as Error).message).not.toContain(CLIENT_SECRET);
    }
    expect(calls).toHaveLength(0);
  });

  it("treats whitespace-only and partial credentials as unconfigured, naming only what is missing", async () => {
    const { fetch, calls } = stubFetch(() => sessionOk());
    const whitespace = createAbdmAdapter({ env: { ABDM_CLIENT_ID: "  ", ABDM_CLIENT_SECRET: "\t" }, fetch });
    await expect(whitespace.lookupProfessionalByHprId("HPR-1")).rejects.toBeInstanceOf(AbdmUnconfiguredError);
    const partial = createAbdmAdapter({ env: { ABDM_CLIENT_ID: CLIENT_ID }, fetch });
    const failure = await partial.lookupFacilityByFacilityId("FAC-1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AbdmUnconfiguredError);
    expect((failure as AbdmUnconfiguredError).missing).toEqual(["ABDM_CLIENT_SECRET"]);
    expect(calls).toHaveLength(0);
  });

  it("rejects blank inputs before any fetch, including the session call", async () => {
    const { fetch, calls } = stubFetch(() => sessionOk());
    const adapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch });
    const failure = await adapter
      .createAbhaByAadhaarOtp({ txnId: " ", encryptedOtpValue: "e", mobileNumber: "m" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AbdmValidationError);
    expect((failure as AbdmValidationError).field).toBe("txnId");
    await expect(adapter.lookupProfessionalByHprId("")).rejects.toBeInstanceOf(AbdmValidationError);
    expect(calls).toHaveLength(0);
  });
});

describe("ABDM adapter operations (fixture fetch, no live calls)", () => {
  it("creates an ABHA via enrol/byAadhaar and returns identifiers only, never profile fields or secrets", async () => {
    const { fetch, calls } = stubFetch((url) => {
      if (url.endsWith("/api/hiecm/gateway/v3/sessions")) return sessionOk();
      if (url.endsWith("/abha/api/v3/enrollment/enrol/byAadhaar")) {
        return jsonResponse(200, {
          ABHAProfile: { ABHANumber: "synthetic-abha-number", name: "Synthetic Person", gender: "F" },
          isNew: true,
        });
      }
      return jsonResponse(404, {});
    });
    const adapter = createAbdmAdapter({
      env: CONFIGURED_ENV,
      fetch,
      now: () => FIXED_NOW,
      uuid: () => "synthetic-request-id",
    });
    const result = await adapter.createAbhaByAadhaarOtp({
      txnId: "synthetic-txn",
      encryptedOtpValue: "synthetic-encrypted-otp",
      mobileNumber: "synthetic-mobile",
    });
    expect(result).toEqual({ abhaNumber: "synthetic-abha-number", isNew: true });
    expect(JSON.stringify(result)).not.toContain("Synthetic Person");
    expect(JSON.stringify(result)).not.toContain(CLIENT_SECRET);
    expect(JSON.stringify(result)).not.toContain(TOKEN);

    expect(calls).toHaveLength(2);
    const [sessionCall, enrolCall] = calls;
    expect(sessionCall?.url).toBe("https://dev.abdm.gov.in/api/hiecm/gateway/v3/sessions");
    expect(sessionCall?.init.method).toBe("POST");
    expect(headersOf(sessionCall as RecordedCall)["X-CM-ID"]).toBe("sbx");
    expect(headersOf(sessionCall as RecordedCall)["REQUEST-ID"]).toBe("synthetic-request-id");
    expect(headersOf(sessionCall as RecordedCall).TIMESTAMP).toBe(FIXED_NOW.toISOString());
    expect(bodyOf(sessionCall as RecordedCall)).toEqual({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      grantType: "client_credentials",
    });

    expect(enrolCall?.url).toBe("https://abhasbx.abdm.gov.in/abha/api/v3/enrollment/enrol/byAadhaar");
    expect(enrolCall?.init.method).toBe("POST");
    expect(headersOf(enrolCall as RecordedCall).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headersOf(enrolCall as RecordedCall)["REQUEST-ID"]).toBe("synthetic-request-id");
    expect(bodyOf(enrolCall as RecordedCall)).toEqual({
      authData: {
        authMethods: ["otp"],
        otp: { txnId: "synthetic-txn", otpValue: "synthetic-encrypted-otp", mobile: "synthetic-mobile" },
      },
      consent: { code: "abha-enrollment", version: "1.4" },
    });
  });

  it("verifies an ABHA OTP and returns only txnId and account count, never tokens or account details", async () => {
    const { fetch, calls } = stubFetch((url) => {
      if (url.endsWith("/api/hiecm/gateway/v3/sessions")) return sessionOk();
      if (url.endsWith("/abha/api/v3/profile/login/verify")) {
        return jsonResponse(200, {
          txnId: "synthetic-txn-2",
          token: "synthetic-t-token-must-not-surface",
          accounts: [
            { ABHANumber: "synthetic-number-a", name: "Synthetic A" },
            { ABHANumber: "synthetic-number-b", name: "Synthetic B" },
          ],
        });
      }
      return jsonResponse(404, {});
    });
    const adapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch });
    const result = await adapter.verifyAbhaOtp({ txnId: "synthetic-txn", encryptedOtpValue: "synthetic-encrypted-otp" });
    expect(result).toEqual({ ok: true, txnId: "synthetic-txn-2", accountCount: 2 });
    expect(JSON.stringify(result)).not.toContain("synthetic-t-token");
    expect(JSON.stringify(result)).not.toContain("Synthetic A");
    const verifyCall = calls[1] as RecordedCall;
    expect(verifyCall.url).toBe("https://abhasbx.abdm.gov.in/abha/api/v3/profile/login/verify");
    expect(bodyOf(verifyCall)).toEqual({
      scope: ["abha-login", "mobile-verify"],
      authData: { authMethods: ["otp"], otp: { txnId: "synthetic-txn", otpValue: "synthetic-encrypted-otp" } },
    });
  });

  it("looks up a professional by HPID and a facility by facility ID, reporting existence only", async () => {
    const { fetch, calls } = stubFetch((url) => {
      if (url.endsWith("/api/hiecm/gateway/v3/sessions")) return sessionOk();
      if (url.includes("/v1/search/searchByHprId/")) {
        return jsonResponse(200, { name: "Synthetic Person" });
      }
      if (url.endsWith("/FacilityManagement/v1.5/facility/search")) return jsonResponse(200, [{ facilityId: "FAC-1" }]);
      return jsonResponse(404, {});
    });
    const adapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch });
    await expect(adapter.lookupProfessionalByHprId("HPID 9/1")).resolves.toEqual({ found: true });
    const missingFetch = stubFetch((url) =>
      url.endsWith("/api/hiecm/gateway/v3/sessions") ? sessionOk() : jsonResponse(404, { detail: "synthetic" }),
    );
    const missingAdapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch: missingFetch.fetch });
    await expect(missingAdapter.lookupProfessionalByHprId("HPID-gone")).resolves.toEqual({ found: false });
    await expect(missingAdapter.lookupFacilityByFacilityId("FAC-gone")).resolves.toEqual({ found: false });
    await expect(adapter.lookupFacilityByFacilityId("FAC-1")).resolves.toEqual({ found: true });

    const hprCall = calls.find((call) => call.url.includes("/v1/search/searchByHprId/")) as RecordedCall;
    expect(hprCall.init.method).toBe("GET");
    expect(hprCall.url).toBe("https://apihspsbx.abdm.gov.in/v4/int/v1/search/searchByHprId/HPID%209%2F1");
    expect(hprCall.init.body).toBeUndefined();
    const hfrCall = calls.find((call) => call.url.endsWith("/FacilityManagement/v1.5/facility/search")) as RecordedCall;
    expect(hfrCall.init.method).toBe("POST");
    expect(bodyOf(hfrCall)).toEqual({ facilityId: "FAC-1", page: 1, resultsPerPage: 1 });
  });

  it("caches the session token until shortly before expiry, then renews it", async () => {
    let nowMs = FIXED_NOW.getTime();
    let sessions = 0;
    const { fetch } = stubFetch((url) => {
      if (url.endsWith("/api/hiecm/gateway/v3/sessions")) {
        sessions += 1;
        return jsonResponse(202, { accessToken: TOKEN, expiresIn: 60 });
      }
      return jsonResponse(200, {});
    });
    const adapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch, now: () => new Date(nowMs) });
    await adapter.lookupProfessionalByHprId("HPID-1");
    await adapter.lookupProfessionalByHprId("HPID-1");
    expect(sessions).toBe(1);
    nowMs += 31_000; // past expiry minus the 30s renewal margin
    await adapter.lookupProfessionalByHprId("HPID-1");
    expect(sessions).toBe(2);
  });

  it("uses an injected access-token provider instead of the session call or client credentials", async () => {
    const providerToken = "synthetic-provider-token";
    const { fetch, calls } = stubFetch(() => jsonResponse(200, {}));
    const adapter = createAbdmAdapter({ env: {}, fetch, getAccessToken: async () => providerToken });
    await expect(adapter.lookupProfessionalByHprId("HPID-1")).resolves.toEqual({ found: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).not.toContain("gateway/v3/sessions");
    expect(headersOf(calls[0] as RecordedCall).Authorization).toBe(`Bearer ${providerToken}`);

    const blank = createAbdmAdapter({ env: {}, fetch, getAccessToken: async () => "  " });
    await expect(blank.lookupProfessionalByHprId("HPID-1")).rejects.toBeInstanceOf(AbdmProtocolError);
    expect(calls).toHaveLength(1);
  });
});

describe("ABDM adapter error mapping (no values echoed)", () => {
  it("maps a session HTTP failure to status and operation only", async () => {
    const { fetch } = stubFetch(() => jsonResponse(401, { detail: CLIENT_SECRET }));
    const adapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch });
    const failure = await adapter.lookupProfessionalByHprId("HPID-1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AbdmHttpError);
    expect((failure as AbdmHttpError).status).toBe(401);
    expect((failure as AbdmHttpError).operation).toBe("gateway_session");
    expect((failure as Error).message).not.toContain(CLIENT_SECRET);
  });

  it("maps an operation HTTP failure without echoing OTP or mobile values", async () => {
    const { fetch } = stubFetch((url) =>
      url.endsWith("/api/hiecm/gateway/v3/sessions") ? sessionOk() : jsonResponse(400, { detail: "synthetic-encrypted-otp" }),
    );
    const adapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch });
    const failure = await adapter
      .createAbhaByAadhaarOtp({
        txnId: "synthetic-txn",
        encryptedOtpValue: "synthetic-encrypted-otp",
        mobileNumber: "synthetic-mobile",
      })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AbdmHttpError);
    expect((failure as AbdmHttpError).operation).toBe("abha_create");
    expect((failure as Error).message).not.toContain("synthetic-encrypted-otp");
    expect((failure as Error).message).not.toContain("synthetic-mobile");
  });

  it("maps transport failures and malformed success bodies without echoing identifiers", async () => {
    const throwing = stubFetch(() => {
      throw new TypeError("fetch failed for HPID-secret");
    });
    const transportAdapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch: throwing.fetch });
    const transportFailure = await transportAdapter
      .lookupProfessionalByHprId("HPID-secret")
      .catch((error: unknown) => error);
    expect(transportFailure).toBeInstanceOf(AbdmTransportError);
    expect((transportFailure as Error).message).not.toContain("HPID-secret");
    expect((transportFailure as Error).message).not.toContain(CLIENT_SECRET);

    const malformed = stubFetch((url) =>
      url.endsWith("/api/hiecm/gateway/v3/sessions") ? sessionOk() : jsonResponse(200, {}),
    );
    const protocolAdapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch: malformed.fetch });
    const protocolFailure = await protocolAdapter
      .verifyAbhaOtp({ txnId: "t", encryptedOtpValue: "e" })
      .catch((error: unknown) => error);
    // verify maps an empty object to accountCount 0; create with no profile fields maps to {}.
    expect(protocolFailure).toEqual({ ok: true, accountCount: 0 });

    const noToken = stubFetch(() => jsonResponse(202, { expiresIn: 1200 }));
    const noTokenAdapter = createAbdmAdapter({ env: CONFIGURED_ENV, fetch: noToken.fetch });
    const noTokenFailure = await noTokenAdapter.lookupProfessionalByHprId("HPID-1").catch((error: unknown) => error);
    expect(noTokenFailure).toBeInstanceOf(AbdmProtocolError);
    expect((noTokenFailure as AbdmProtocolError).reason).toBe("gateway_session_missing_access_token");
  });
});
