import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "../src/app.js";
import { ConfigError, loadConfig } from "../src/config.js";
import {
  parseSmartClientsJson,
  parseSmartLaunchContextsJson,
  SmartConfigError,
  type SmartClient,
} from "../src/smart/config.js";
import {
  hasPatientPermission,
  parseSmartScopes,
  scopeCovers,
  SmartScopeError,
} from "../src/smart/scopes.js";
import { SmartService } from "../src/smart/service.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

const ISSUER = "https://sancho.example";
const FHIR = "https://sancho.example/fhir";
const AUD = FHIR;
const VERIFIER = "synthetic-pkce-verifier-0123456789abcdefghijklmnop";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const SECRET = ["synthetic", "jwt", "secret", "fixture"].join("-");
const NOW = Date.parse("2026-12-19T14:00:00.000Z");

const CLIENTS: readonly SmartClient[] = [
  {
    clientId: "ehr-app",
    redirectUris: ["https://ehr.example/callback"],
    scopes: ["openid", "fhirUser", "launch", "patient/*.rs", "offline_access"],
    confidential: true,
    clientSecret: "synthetic-ehr-client-secret",
    organizationId: "org-a",
  },
  {
    clientId: "public-app",
    redirectUris: ["https://app.example/callback"],
    scopes: ["openid", "fhirUser", "launch/patient", "patient/*.rs", "offline_access"],
    confidential: false,
  },
  {
    clientId: "obs-app",
    redirectUris: ["https://obs.example/callback"],
    scopes: ["openid", "launch/patient", "patient/Observation.rs"],
    confidential: false,
  },
];

const LAUNCH_CONTEXTS = {
  "launch-token-synthetic-1": {
    patient: "patient-1",
    encounter: "encounter-1",
    fhirUser: "Practitioner/clinician-1",
    organizationId: "org-a",
  },
};

function smartOptions(now: () => number) {
  return {
    issuer: ISSUER,
    fhirBaseUrl: FHIR,
    clients: CLIENTS,
    launchContexts: LAUNCH_CONTEXTS,
    standalonePatientId: "patient-standalone",
    now,
  };
}

function setup(nowRef: { value: number }, options: Partial<AppOptions> = {}) {
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET, ...options },
    { store: new MemoryCaseStore(), now: () => nowRef.value, smart: new SmartService(smartOptions(() => nowRef.value)) },
  );
  return app;
}

function authorizeQuery(overrides: Record<string, string> = {}): URLSearchParams {
  const params = new URLSearchParams({
    client_id: "ehr-app",
    redirect_uri: "https://ehr.example/callback",
    response_type: "code",
    scope: "openid fhirUser launch patient/*.rs offline_access",
    state: "state-123",
    aud: AUD,
    launch: "launch-token-synthetic-1",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    ...overrides,
  });
  return params;
}

async function authorize(app: ReturnType<typeof createApp>, overrides: Record<string, string> = {}) {
  const response = await app.request(`/v1/smart/authorize?${authorizeQuery(overrides).toString()}`);
  const location = response.headers.get("location");
  const parsed = location === null ? null : new URL(location);
  return {
    response,
    location,
    code: parsed?.searchParams.get("code") ?? undefined,
    error: parsed?.searchParams.get("error") ?? undefined,
    state: parsed?.searchParams.get("state") ?? undefined,
  };
}

function formRequest(app: ReturnType<typeof createApp>, body: Record<string, string>, headers: Record<string, string> = {}) {
  return app.request("/v1/smart/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(body).toString(),
  });
}

async function ehrToken(app: ReturnType<typeof createApp>) {
  const auth = await authorize(app);
  expect(auth.response.status).toBe(302);
  expect(auth.code).toBeTruthy();
  const response = await formRequest(app, {
    grant_type: "authorization_code",
    code: auth.code!,
    redirect_uri: "https://ehr.example/callback",
    client_id: "ehr-app",
    client_secret: "synthetic-ehr-client-secret",
    code_verifier: VERIFIER,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    access_token: string;
    token_type: string;
    expires_in: number;
    scope: string;
    refresh_token?: string;
  };
}

function payloadOf(token: string): Record<string, unknown> {
  const [, payload] = token.split(".");
  return JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<string, unknown>;
}

describe("SMART scope parser (granular v2)", () => {
  it("parses patient/*.rs, fhirUser, launch and refresh scopes and enforces permissions", () => {
    const scopes = parseSmartScopes("openid fhirUser launch launch/patient offline_access patient/*.rs user/Observation.read");
    expect(hasPatientPermission(scopes, "Patient", "r")).toBe(true);
    expect(hasPatientPermission(scopes, "Patient", "s")).toBe(true);
    expect(hasPatientPermission(scopes, "Patient", "c")).toBe(false);
    const readOnly = parseSmartScopes("openid launch/patient patient/Patient.r");
    expect(hasPatientPermission(readOnly, "Patient", "r")).toBe(true);
    expect(hasPatientPermission(readOnly, "Patient", "s")).toBe(false);
    expect(scopeCovers(parseSmartScopes("patient/*.rs")[0]!, parseSmartScopes("patient/Patient.r")[0]!)).toBe(true);
    expect(scopeCovers(parseSmartScopes("patient/Patient.r")[0]!, parseSmartScopes("patient/*.rs")[0]!)).toBe(false);
  });

  it("rejects malformed, duplicate-permission and unknown scopes", () => {
    for (const raw of ["", "admin", "patient/Patient.rr", "patient/Patient.rw", "patient/patient.r", "patient/*.rsx", "openid openid bad/Thing.r"]) {
      expect(() => parseSmartScopes(raw), raw).toThrow(SmartScopeError);
    }
  });
});

describe("SMART client registration and launch context config", () => {
  it("parses valid registrations and fails closed on bad ones without echoing secrets", () => {
    const raw = JSON.stringify([
      { clientId: "app-1", redirectUris: ["https://app.example/cb"], scopes: ["openid", "launch/patient", "patient/*.rs"], confidential: false },
      { clientId: "app-2", redirectUris: ["http://127.0.0.1:9999/cb"], clientSecret: "synthetic-secret-value", organizationId: "org-a" },
    ]);
    const parsed = parseSmartClientsJson(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]).toMatchObject({ clientId: "app-2", confidential: true, organizationId: "org-a" });
    for (const bad of [
      "not json",
      "[]",
      JSON.stringify([{ clientId: "x", redirectUris: ["https://app.example/cb"] }]),
      JSON.stringify([{ clientId: "app-1", redirectUris: ["http://app.example/cb"] }]),
      JSON.stringify([{ clientId: "app-1", redirectUris: ["https://app.example/cb"], confidential: true }]),
      JSON.stringify([{ clientId: "app-1", redirectUris: ["https://app.example/cb"], confidential: false, clientSecret: "synthetic-secret-value" }]),
      JSON.stringify([{ clientId: "app-1", redirectUris: ["https://app.example/cb"], scopes: ["not-a-scope"] }]),
      JSON.stringify([
        { clientId: "app-1", redirectUris: ["https://app.example/cb"] },
        { clientId: "app-1", redirectUris: ["https://app.example/cb"] },
      ]),
    ]) {
      let message = "";
      try {
        parseSmartClientsJson(bad);
      } catch (error) {
        expect(error).toBeInstanceOf(SmartConfigError);
        message = (error as Error).message;
      }
      expect(message).not.toContain("synthetic-secret-value");
    }
    expect(parseSmartLaunchContextsJson(JSON.stringify({ "launch-token-123": { patient: "p1", encounter: "e1" } }))).toEqual({
      "launch-token-123": { patient: "p1", encounter: "e1" },
    });
    expect(() => parseSmartLaunchContextsJson(JSON.stringify({ "launch-token-123": {} }))).toThrow(SmartConfigError);
    expect(() => parseSmartLaunchContextsJson(JSON.stringify({ short: { patient: "p1" } }))).toThrow(SmartConfigError);
  });

  it("validates SMART/OIDC/MFA env config fail-closed and never stores client secrets", () => {
    const secret = "synthetic-secret-value";
    const config = loadConfig({
      DEMO_MODE: "true",
      SMART_CLIENTS_JSON: JSON.stringify([{ clientId: "app-1", redirectUris: ["https://app.example/cb"], clientSecret: secret }]),
      SMART_LAUNCH_CONTEXT_JSON: JSON.stringify({ "launch-token-123": { patient: "p1" } }),
      SMART_ISSUER_URL: "https://sancho.example/",
      SMART_FHIR_BASE_URL: "https://sancho.example/fhir",
      SANCHO_MFA_REQUIRED: "true",
      SANCHO_SESSION_TTL_SECONDS: "900",
    });
    expect(config).toMatchObject({
      smartClientsJsonPresent: true,
      smartLaunchContextsJsonPresent: true,
      smartIssuerUrl: "https://sancho.example",
      smartFhirBaseUrl: "https://sancho.example/fhir",
      mfaRequired: true,
      sessionTtlSeconds: 900,
    });
    expect(JSON.stringify(config)).not.toContain(secret);

    expect(() => loadConfig({ DEMO_MODE: "true", SMART_CLIENTS_JSON: "not json" })).toThrow(ConfigError);
    expect(() => loadConfig({ DEMO_MODE: "true", SMART_LAUNCH_CONTEXT_JSON: "[]" })).toThrow(ConfigError);
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_MFA_REQUIRED: "yes" })).toThrow(ConfigError);
    expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_SESSION_TTL_SECONDS: "5" })).toThrow(ConfigError);
    expect(() => loadConfig({ DEMO_MODE: "true", OIDC_CLIENT_ID: "web" })).toThrow(/OIDC_ISSUER_URL/);
    expect(() => loadConfig({ DEMO_MODE: "true", OIDC_CLIENT_SECRET: "secret" })).toThrow(/OIDC_CLIENT_ID/);
    const login = loadConfig({
      DEMO_MODE: "true",
      OIDC_ISSUER_URL: "https://idp.example.test/realms/clinic",
      OIDC_CLIENT_ID: "sancho-web",
      OIDC_CLIENT_SECRET: secret,
    });
    expect(login).toMatchObject({
      oidcClientId: "sancho-web",
      oidcClientSecretPresent: true,
      oidcRedirectUri: "http://127.0.0.1:5173/v1/auth/callback",
    });
    expect(JSON.stringify(login)).not.toContain(secret);
  });
});

describe("SMART App Launch 2.x (standalone + EHR)", () => {
  it("advertises discovery metadata and public JWKS without secrets", async () => {
    const app = setup({ value: NOW });
    const config = await app.request("/.well-known/smart-configuration");
    expect(config.status).toBe(200);
    const meta = (await config.json()) as Record<string, unknown>;
    expect(meta).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/v1/smart/authorize`,
      token_endpoint: `${ISSUER}/v1/smart/token`,
      jwks_uri: `${ISSUER}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
    });
    expect((meta.capabilities as string[])).toEqual(
      expect.arrayContaining(["launch-ehr", "launch-standalone", "permission-v2"]),
    );
    expect(JSON.stringify(meta)).not.toContain("synthetic-ehr-client-secret");
    const jwks = await app.request("/.well-known/jwks.json");
    const body = (await jwks.json()) as { keys: Record<string, unknown>[] };
    expect(body.keys[0]).toMatchObject({ kty: "EC", crv: "P-256", alg: "ES256", use: "sig" });
    expect(body.keys[0]).not.toHaveProperty("d");
  });

  it("completes an EHR launch with launch context, granular scopes, fhirUser and Patient read/search", async () => {
    const app = setup({ value: NOW });
    const auth = await authorize(app);
    expect(auth.state).toBe("state-123");
    const token = await ehrToken(app);
    expect(token.token_type).toBe("Bearer");
    expect(token.expires_in).toBe(300);
    expect(token.refresh_token).toMatch(/^rt_/);
    const claims = payloadOf(token.access_token);
    expect(claims).toMatchObject({
      iss: ISSUER,
      aud: FHIR,
      patient: "patient-1",
      encounter: "encounter-1",
      fhirUser: "Practitioner/clinician-1",
      organizationId: "org-a",
      client_id: "ehr-app",
      token_use: "smart",
    });
    expect(String(claims.scope)).toContain("patient/*.rs");

    const context = await app.request("/v1/smart/context", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(context.status).toBe(200);
    expect(await context.json()).toEqual(
      expect.objectContaining({
        patient: "patient-1",
        encounter: "encounter-1",
        fhirUser: "Practitioner/clinician-1",
        organizationId: "org-a",
        clientId: "ehr-app",
      }),
    );

    const patient = await app.request("/v1/smart/fhir/Patient/patient-1", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(patient.status).toBe(200);
    expect(patient.headers.get("content-type")).toContain("application/fhir+json");
    expect(await patient.json()).toMatchObject({ resourceType: "Patient", id: "patient-1" });

    const search = await app.request("/v1/smart/fhir/Patient", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(search.status).toBe(200);
    expect(await search.json()).toMatchObject({ resourceType: "Bundle", type: "searchset", total: 1 });

    // Patient context cannot read another patient.
    const other = await app.request("/v1/smart/fhir/Patient/patient-2", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: "insufficient_scope" });
  });

  it("supports standalone launch, read-only granular scope negatives and fhirUser omission", async () => {
    const app = setup({ value: NOW });
    const auth = await authorize(app, {
      client_id: "public-app",
      redirect_uri: "https://app.example/callback",
      scope: "openid fhirUser launch/patient patient/*.r",
      launch: "",
    });
    expect(auth.response.status).toBe(302);
    expect(auth.code).toBeTruthy();
    const tokenResponse = await formRequest(app, {
      grant_type: "authorization_code",
      code: auth.code!,
      redirect_uri: "https://app.example/callback",
      client_id: "public-app",
      code_verifier: VERIFIER,
    });
    expect(tokenResponse.status).toBe(200);
    const token = (await tokenResponse.json()) as { access_token: string; refresh_token?: string };
    const context = await app.request("/v1/smart/context", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(await context.json()).toMatchObject({ patient: "patient-standalone", fhirUser: "Patient/patient-standalone" });
    // `.r` allows read but not search.
    expect((await app.request("/v1/smart/fhir/Patient/patient-standalone", {
      headers: { authorization: `Bearer ${token.access_token}` },
    })).status).toBe(200);
    const search = await app.request("/v1/smart/fhir/Patient", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(search.status).toBe(403);
    expect(await search.json()).toEqual({ error: "insufficient_scope" });

    // Without fhirUser in the granted scope the context omits it.
    const noFhir = await authorize(app, {
      client_id: "public-app",
      redirect_uri: "https://app.example/callback",
      scope: "openid launch/patient patient/*.rs",
      launch: "",
    });
    const noFhirToken = await formRequest(app, {
      grant_type: "authorization_code",
      code: noFhir.code!,
      redirect_uri: "https://app.example/callback",
      client_id: "public-app",
      code_verifier: VERIFIER,
    });
    const parsed = (await noFhirToken.json()) as { access_token: string };
    const noFhirContext = await app.request("/v1/smart/context", {
      headers: { authorization: `Bearer ${parsed.access_token}` },
    });
    expect(await noFhirContext.json()).not.toHaveProperty("fhirUser");
    expect(payloadOf(parsed.access_token)).not.toHaveProperty("fhirUser");

    // Granular scope mismatch: Observation-only client cannot read Patient.
    const obsAuth = await authorize(app, {
      client_id: "obs-app",
      redirect_uri: "https://obs.example/callback",
      scope: "openid launch/patient patient/Observation.rs",
      launch: "",
    });
    const obsToken = await formRequest(app, {
      grant_type: "authorization_code",
      code: obsAuth.code!,
      redirect_uri: "https://obs.example/callback",
      client_id: "obs-app",
      code_verifier: VERIFIER,
    });
    const obs = (await obsToken.json()) as { access_token: string };
    const denied = await app.request("/v1/smart/fhir/Patient/patient-standalone", {
      headers: { authorization: `Bearer ${obs.access_token}` },
    });
    expect(denied.status).toBe(403);
  });

  it("rotates refresh tokens, allows narrowing only, and rejects replay/widening/expired refresh", async () => {
    const nowRef = { value: NOW };
    const app = setup(nowRef);
    const first = await ehrToken(app);
    const refresh = first.refresh_token!;
    expect(refresh).toBeTruthy();

    const narrowed = await formRequest(app, {
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      scope: "openid launch patient/Patient.r",
    });
    expect(narrowed.status).toBe(200);
    const next = (await narrowed.json()) as { access_token: string; refresh_token: string; scope: string };
    expect(next.scope).toBe("openid launch patient/Patient.r");
    expect(next.refresh_token).not.toBe(refresh);

    // Old refresh token is single-use.
    const replay = await formRequest(app, {
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
    });
    expect(replay.status).toBe(400);
    expect(await replay.json()).toEqual({ error: "invalid_grant" });

    // Widening scope on refresh is refused and leaves the current refresh token usable.
    const widening = await formRequest(app, {
      grant_type: "refresh_token",
      refresh_token: next.refresh_token,
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      scope: "openid launch patient/*.rs patient/Patient.cruds",
    });
    expect(widening.status).toBe(400);
    expect(await widening.json()).toEqual({ error: "invalid_scope" });

    // Refresh expiry.
    nowRef.value += 31 * 24 * 60 * 60 * 1000;
    const expired = await formRequest(app, {
      grant_type: "refresh_token",
      refresh_token: next.refresh_token,
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
    });
    expect(expired.status).toBe(400);
    expect(await expired.json()).toEqual({ error: "invalid_grant" });
  });

  it("rejects bad authorize requests (client, redirect, aud, scope, launch, PKCE)", async () => {
    const app = setup({ value: NOW });
    const unknownClient = await authorize(app, { client_id: "nope" });
    expect(unknownClient.response.status).toBe(400);
    const badRedirect = await authorize(app, { redirect_uri: "https://evil.example/cb" });
    expect(badRedirect.response.status).toBe(400);
    expect((await authorize(app, { aud: "https://other.example/fhir" })).error).toBe("invalid_request");
    expect((await authorize(app, { response_type: "token" })).error).toBe("unsupported_response_type");
    expect((await authorize(app, { scope: "launch patient/*.rs" })).error).toBe("invalid_scope");
    expect((await authorize(app, { scope: "openid launch patient/*.rs", launch: "" })).error).toBe("invalid_scope");
    expect((await authorize(app, { launch: "unknown-launch-token" })).error).toBe("invalid_request");
    expect((await authorize(app, { launch: "" })).error).toBe("invalid_scope");
    expect((await authorize(app, { code_challenge: "", code_challenge_method: "S256" })).error).toBe("invalid_request");
    expect((await authorize(app, { code_challenge_method: "plain" })).error).toBe("invalid_request");
    // Client scope ceiling: obs-app may not ask for Patient.
    expect((await authorize(app, {
      client_id: "obs-app",
      redirect_uri: "https://obs.example/callback",
      scope: "openid launch/patient patient/Patient.rs",
      launch: "",
    })).error).toBe("invalid_scope");
  });

  it("rejects token negative cases: client auth, code reuse/verifier/redirect/expiry, unsupported grant, origin", async () => {
    const nowRef = { value: NOW };
    const app = setup(nowRef);

    const badSecretAuth = await authorize(app);
    const badSecret = await formRequest(app, {
      grant_type: "authorization_code",
      code: badSecretAuth.code!,
      redirect_uri: "https://ehr.example/callback",
      client_id: "ehr-app",
      client_secret: "wrong-secret",
      code_verifier: VERIFIER,
    });
    expect(badSecret.status).toBe(401);
    expect(await badSecret.json()).toEqual({ error: "invalid_client" });

    const wrongVerifierAuth = await authorize(app);
    const wrongVerifier = await formRequest(app, {
      grant_type: "authorization_code",
      code: wrongVerifierAuth.code!,
      redirect_uri: "https://ehr.example/callback",
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      code_verifier: "another-synthetic-verifier-0123456789abcdefghijklmn",
    });
    expect(wrongVerifier.status).toBe(400);
    expect(await wrongVerifier.json()).toEqual({ error: "invalid_grant" });

    const reuseAuth = await authorize(app);
    const first = await formRequest(app, {
      grant_type: "authorization_code",
      code: reuseAuth.code!,
      redirect_uri: "https://ehr.example/callback",
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      code_verifier: VERIFIER,
    });
    expect(first.status).toBe(200);
    const reused = await formRequest(app, {
      grant_type: "authorization_code",
      code: reuseAuth.code!,
      redirect_uri: "https://ehr.example/callback",
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      code_verifier: VERIFIER,
    });
    expect(reused.status).toBe(400);
    expect(await reused.json()).toEqual({ error: "invalid_grant" });

    const wrongRedirectAuth = await authorize(app);
    const wrongRedirect = await formRequest(app, {
      grant_type: "authorization_code",
      code: wrongRedirectAuth.code!,
      redirect_uri: "https://ehr.example/other",
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      code_verifier: VERIFIER,
    });
    expect(wrongRedirect.status).toBe(400);

    const expiredAuth = await authorize(app);
    nowRef.value += 6 * 60 * 1000;
    const expiredCode = await formRequest(app, {
      grant_type: "authorization_code",
      code: expiredAuth.code!,
      redirect_uri: "https://ehr.example/callback",
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      code_verifier: VERIFIER,
    });
    expect(expiredCode.status).toBe(400);
    expect(await expiredCode.json()).toEqual({ error: "invalid_grant" });

    const unsupported = await formRequest(app, {
      grant_type: "client_credentials",
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
    });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toEqual({ error: "unsupported_grant_type" });

    const wrongContentType = await app.request("/v1/smart/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(wrongContentType.status).toBe(400);

    const fresh = await authorize(app);
    const foreignOrigin = await formRequest(app, {
      grant_type: "authorization_code",
      code: fresh.code!,
      redirect_uri: "https://ehr.example/callback",
      client_id: "ehr-app",
      client_secret: "synthetic-ehr-client-secret",
      code_verifier: VERIFIER,
    }, { origin: "https://evil.example" });
    expect(foreignOrigin.status).toBe(403);
    expect(await foreignOrigin.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "origin_not_allowed" }) }),
    );
  });

  it("rejects tampered, unsigned, expired, revoked and foreign SMART access tokens and keeps SMART tokens off tenant routes", async () => {
    const nowRef = { value: NOW };
    const smart = new SmartService(smartOptions(() => nowRef.value));
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { store: new MemoryCaseStore(), now: () => nowRef.value, smart },
    );
    const token = await ehrToken(app);
    const access = token.access_token;
    const [header, payload, signature] = access.split(".") as [string, string, string];

    // Tampered payload.
    const tamperedPayload = Buffer.from(JSON.stringify({ ...payloadOf(access), patient: "patient-2" })).toString("base64url");
    expect((await app.request("/v1/smart/context", {
      headers: { authorization: `Bearer ${header}.${tamperedPayload}.${signature}` },
    })).status).toBe(401);
    // Unsigned alg none.
    const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    expect((await app.request("/v1/smart/context", {
      headers: { authorization: `Bearer ${none}.${payload}.` },
    })).status).toBe(401);
    // Missing token.
    expect((await app.request("/v1/smart/context")).status).toBe(401);

    // Revoked token.
    const jti = String(payloadOf(access).jti);
    expect(smart.revokeAccessToken(jti)).toBe(true);
    expect((await app.request("/v1/smart/context", {
      headers: { authorization: `Bearer ${access}` },
    })).status).toBe(401);

    // Expired token.
    const fresh = await ehrToken(app);
    nowRef.value += 301_000;
    expect((await app.request("/v1/smart/context", {
      headers: { authorization: `Bearer ${fresh.access_token}` },
    })).status).toBe(401);

    // SMART access tokens never authenticate tenant routes.
    const tenant = await app.request("/v1/cases", { headers: { authorization: `Bearer ${fresh.access_token}` } });
    expect(tenant.status).toBe(401);
  });
});
