import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

const CLIENT_ID = "sancho-web";
const CLIENT_SECRET = "synthetic-oidc-client-secret-0123456789";
const REDIRECT_URI = "http://127.0.0.1:5173/v1/auth/callback";
const WEB_ORIGIN = "http://127.0.0.1:5173";

interface MockIdp {
  readonly baseUrl: string;
  readonly requests: { authorize: number; token: number; discovery: number };
  setTokenOverrides(overrides: { nonce?: string; audience?: string; expired?: boolean; wrongKey?: boolean; omitIdToken?: boolean; failToken?: boolean }): void;
  close(): Promise<void>;
}

async function startMockIdp(): Promise<MockIdp> {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "mock-idp-1";
  const jwk = { ...(rsa.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid, use: "sig", alg: "RS256" };
  const codes = new Map<string, { nonce: string; codeChallenge: string; redirectUri: string; clientId: string }>();
  const requests = { authorize: 0, token: 0, discovery: 0 };
  let overrides: Parameters<MockIdp["setTokenOverrides"]>[0] = {};
  let baseUrl = "";
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/realms/clinic/.well-known/openid-configuration") {
      requests.discovery += 1;
      send(200, {
        issuer: `${baseUrl}/realms/clinic`,
        authorization_endpoint: `${baseUrl}/realms/clinic/protocol/openid-connect/auth`,
        token_endpoint: `${baseUrl}/realms/clinic/protocol/openid-connect/token`,
        jwks_uri: `${baseUrl}/realms/clinic/protocol/openid-connect/certs`,
      });
      return;
    }
    if (url.pathname === "/realms/clinic/protocol/openid-connect/certs") {
      send(200, { keys: [jwk] });
      return;
    }
    if (url.pathname === "/realms/clinic/protocol/openid-connect/auth") {
      requests.authorize += 1;
      const code = randomBytes(16).toString("base64url");
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      codes.set(code, {
        nonce: url.searchParams.get("nonce") ?? "",
        codeChallenge: url.searchParams.get("code_challenge") ?? "",
        redirectUri,
        clientId: url.searchParams.get("client_id") ?? "",
      });
      const location = new URL(redirectUri);
      location.searchParams.set("code", code);
      location.searchParams.set("state", url.searchParams.get("state") ?? "");
      res.writeHead(302, { location: location.toString() });
      res.end();
      return;
    }
    if (url.pathname === "/realms/clinic/protocol/openid-connect/token" && req.method === "POST") {
      requests.token += 1;
      if (overrides.failToken === true) {
        send(503, { error: "temporarily_unavailable" });
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const code = form.get("code") ?? "";
      const record = codes.get(code);
      codes.delete(code);
      if (
        record === undefined ||
        form.get("grant_type") !== "authorization_code" ||
        form.get("client_id") !== CLIENT_ID ||
        form.get("client_secret") !== CLIENT_SECRET ||
        form.get("redirect_uri") !== record.redirectUri ||
        createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== record.codeChallenge
      ) {
        send(400, { error: "invalid_grant" });
        return;
      }
      const nowSeconds = Math.floor(Date.now() / 1000);
      const claims = {
        iss: `${baseUrl}/realms/clinic`,
        aud: overrides.audience ?? CLIENT_ID,
        sub: "clinician-1",
        nonce: overrides.nonce ?? record.nonce,
        organizationId: "org-a",
        roles: ["clinician", "org_admin", "offline_access"],
        amr: ["pwd", "otp"],
        iat: nowSeconds,
        exp: nowSeconds + (overrides.expired === true ? -60 : 300),
      };
      const header = b64({ alg: "RS256", typ: "JWT", kid });
      const payload = b64(claims);
      const key: KeyObject = overrides.wrongKey === true ? other.privateKey : rsa.privateKey;
      const signature = cryptoSign("RSA-SHA256", Buffer.from(`${header}.${payload}`), {
        key,
        padding: 1,
      }).toString("base64url");
      const body: Record<string, unknown> = {
        access_token: "synthetic-idp-access-token",
        token_type: "Bearer",
        expires_in: 300,
      };
      if (overrides.omitIdToken !== true) body.id_token = `${header}.${payload}.${signature}`;
      send(200, body);
      return;
    }
    send(404, { error: "not_found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("mock IdP failed to bind");
  baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    get baseUrl() {
      return baseUrl;
    },
    requests,
    setTokenOverrides(next) {
      overrides = next;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let idp: MockIdp | undefined;

afterEach(async () => {
  if (idp !== undefined) {
    await idp.close();
    idp = undefined;
  }
});

async function setup(nowRef: { value: number }, options: { login?: boolean } = {}) {
  idp = await startMockIdp();
  const store = new MemoryCaseStore();
  const app = createApp(
    {
      demoMode: false,
      webOrigin: WEB_ORIGIN,
      oidcIssuerUrl: `${idp.baseUrl}/realms/clinic`,
      oidcClientId: options.login === false ? undefined : CLIENT_ID,
      oidcClientSecret: options.login === false ? undefined : CLIENT_SECRET,
      oidcRedirectUri: REDIRECT_URI,
      sessionTtlSeconds: 60,
    },
    { store, now: () => nowRef.value },
  );
  return { app, store };
}

async function loginAndCallback(app: ReturnType<typeof createApp>, idpInstance: MockIdp, format?: "json") {
  const login = await app.request("/v1/auth/login");
  expect(login.status).toBe(302);
  const authorizeUrl = login.headers.get("location");
  expect(authorizeUrl).toBeTruthy();
  const idpResponse = await fetch(authorizeUrl!, { redirect: "manual" });
  expect(idpResponse.status).toBe(302);
  const callbackUrl = new URL(idpResponse.headers.get("location")!);
  const callback = await app.request(`${callbackUrl.pathname}${callbackUrl.search}${format === "json" ? "&format=json" : ""}`);
  return { callback, callbackUrl, authorizeUrl: authorizeUrl! };
}

function cookieFrom(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  expect(setCookie).toContain("sancho_session=");
  return setCookie!.split(";")[0]!;
}

describe("OIDC live login (mock IdP e2e)", () => {
  it("runs discovery -> authorize -> callback -> token validation -> session -> tenant API, then expires", async () => {
    const nowRef = { value: Date.parse("2026-12-19T10:00:00.000Z") };
    const { app } = await setup(nowRef);
    const idpInstance = idp!;

    const configResponse = await app.request("/v1/auth/config");
    expect(configResponse.status).toBe(200);
    const config = (await configResponse.json()) as Record<string, unknown>;
    expect(config).toMatchObject({
      loginEnabled: true,
      oidcEnabled: true,
      clientId: CLIENT_ID,
      mfaRequired: false,
    });
    expect(JSON.stringify(config)).not.toContain(CLIENT_SECRET);

    const { callback, callbackUrl } = await loginAndCallback(app, idpInstance);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(`${WEB_ORIGIN}/?auth=complete`);
    const setCookie = callback.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).not.toContain("synthetic-idp-access-token");
    const cookie = cookieFrom(callback);

    const session = await app.request("/v1/auth/session", { headers: { cookie } });
    expect(session.status).toBe(200);
    const body = (await session.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      authenticated: true,
      subjectId: "clinician-1",
      organizationId: "org-a",
      roles: ["clinician", "org_admin"],
      mfa: true,
    });
    expect(JSON.stringify(body)).not.toContain(CLIENT_SECRET);

    // The HttpOnly session authenticates tenant API calls without a bearer token.
    const list = await app.request("/v1/cases", { headers: { cookie } });
    expect(list.status).toBe(200);

    // An explicit bad Authorization header fails closed; there is no fallback to the cookie.
    const mixed = await app.request("/v1/cases", {
      headers: { cookie, authorization: "Bearer not-a-jwt" },
    });
    expect(mixed.status).toBe(401);

    // Replaying the callback (consumed state + code) is refused.
    const replay = await app.request(`${callbackUrl.pathname}${callbackUrl.search}`);
    expect(replay.status).toBe(401);

    // Session expiry: server clock advances past the 60 s TTL.
    nowRef.value += 61_000;
    const expired = await app.request("/v1/auth/session", { headers: { cookie } });
    expect(expired.status).toBe(401);
    expect(await expired.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "session_expired" }) }),
    );
    const denied = await app.request("/v1/cases", { headers: { cookie } });
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "unauthenticated" }) }),
    );
  });

  it("rejects wrong nonce, bad signature, wrong audience, expired id_token, token endpoint failure and unknown state", async () => {
    const nowRef = { value: Date.now() };
    const { app } = await setup(nowRef);
    const idpInstance = idp!;

    for (const override of [
      { nonce: "wrong-nonce" },
      { wrongKey: true },
      { audience: "another-client" },
      { expired: true },
      { omitIdToken: true },
      { failToken: true },
    ]) {
      idpInstance.setTokenOverrides(override);
      const { callback } = await loginAndCallback(app, idpInstance);
      expect(callback.status).toBe(401);
    }

    idpInstance.setTokenOverrides({});
    const login = await app.request("/v1/auth/login");
    const authorizeUrl = login.headers.get("location")!;
    const idpResponse = await fetch(authorizeUrl, { redirect: "manual" });
    const callbackUrl = new URL(idpResponse.headers.get("location")!);
    const tampered = await app.request(`${callbackUrl.pathname}?code=${callbackUrl.searchParams.get("code")}&state=wrong-state`);
    expect(tampered.status).toBe(401);
  });

  it("returns JSON session metadata without tokens when format=json, and logout revokes the session", async () => {
    const nowRef = { value: Date.parse("2026-12-19T10:00:00.000Z") };
    const { app } = await setup(nowRef);
    const { callback } = await loginAndCallback(app, idp!, "json");
    expect(callback.status).toBe(200);
    const text = await callback.text();
    expect(text).not.toContain("id_token");
    expect(text).not.toContain("access_token");
    expect(text).not.toContain(CLIENT_SECRET);
    const cookie = cookieFrom(callback);

    const logout = await app.request("/v1/auth/logout", { method: "POST", headers: { cookie } });
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    const after = await app.request("/v1/auth/session", { headers: { cookie } });
    expect(after.status).toBe(401);
  });

  it("fails closed when login is not configured or discovery is unavailable", async () => {
    const nowRef = { value: Date.parse("2026-12-19T10:00:00.000Z") };
    const { app } = await setup(nowRef, { login: false });
    const config = await app.request("/v1/auth/config");
    expect(await config.json()).toEqual(expect.objectContaining({ loginEnabled: false, loginUrl: null }));
    const login = await app.request("/v1/auth/login");
    expect(login.status).toBe(503);
    const callback = await app.request("/v1/auth/callback?code=x&state=y");
    expect(callback.status).toBe(404);

    const failing = createApp(
      {
        demoMode: false,
        oidcIssuerUrl: "https://idp.example.test/realms/clinic",
        oidcClientId: CLIENT_ID,
        oidcRedirectUri: REDIRECT_URI,
      },
      { store: new MemoryCaseStore(), fetch: (async () => new Response("down", { status: 503 })) as typeof fetch },
    );
    const unavailable = await failing.request("/v1/auth/login");
    expect(unavailable.status).toBe(502);
  });
});
