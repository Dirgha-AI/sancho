import {
  constants,
  createHmac,
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "../src/app.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { OidcConfigError, parseJwks, signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const ISSUER = "https://idp.example.test/realms/clinic";
const AUDIENCE = "sancho-api";
const SECRET = "synthetic-jwt-secret-0123456789abcdef";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaOther = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });

function jwkFor(publicKey: KeyObject, kid: string): Record<string, unknown> {
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  return { ...jwk, kid, use: "sig" };
}

const RSA_JWK = jwkFor(rsa.publicKey, "rsa-1");
const EC_JWK = jwkFor(ec.publicKey, "ec-1");
const JWKS_JSON = JSON.stringify({ keys: [RSA_JWK, EC_JWK] });

function b64url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

interface SignOptions {
  readonly alg?: string;
  readonly kid?: string;
  readonly key?: KeyObject;
  readonly claims?: Record<string, unknown>;
}

function signOidc(options: SignOptions = {}): string {
  const alg = options.alg ?? "RS256";
  const header: Record<string, unknown> = {
    alg,
    typ: "JWT",
    ...(options.kid === undefined ? {} : { kid: options.kid }),
  };
  const payload: Record<string, unknown> = {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: "oidc-subject",
    exp: Math.floor(Date.now() / 1000) + 300,
    organizationId: "org-a",
    roles: ["patient"],
    ...options.claims,
  };
  const head = b64url(JSON.stringify(header));
  const body = b64url(JSON.stringify(payload));
  const data = Buffer.from(`${head}.${body}`, "utf8");
  let signature: Buffer;
  if (alg === "RS256") {
    signature = cryptoSign("RSA-SHA256", data, {
      key: options.key ?? rsa.privateKey,
      padding: constants.RSA_PKCS1_PADDING,
    });
  } else if (alg === "ES256") {
    signature = cryptoSign("SHA256", data, { key: options.key ?? ec.privateKey, dsaEncoding: "ieee-p1363" });
  } else if (alg === "HS256") {
    signature = createHmac("sha256", (options.key ?? SECRET) as never).update(data).digest();
  } else {
    signature = Buffer.from("unsigned");
  }
  return `${head}.${body}.${signature.toString("base64url")}`;
}

function oidcApp(overrides: Partial<AppOptions> = {}, fetchImpl?: typeof fetch) {
  return createApp(
    {
      demoMode: false,
      oidcIssuerUrl: ISSUER,
      oidcJwksJson: JWKS_JSON,
      oidcAudience: AUDIENCE,
      ...overrides,
    },
    { store: new MemoryCaseStore(), ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }) },
  );
}

function headers(token: string): HeadersInit {
  return { "content-type": "application/json", authorization: `Bearer ${token}` };
}

async function postCase(app: ReturnType<typeof createApp>, token: string) {
  return app.request("/v1/cases", {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify(makeSyntheticCase()),
  });
}

describe("X5 OIDC bearer tokens (inline JWKS)", () => {
  it("accepts a valid RS256 token and maps sub/organizationId/roles onto the tenant context", async () => {
    const app = oidcApp();
    const token = signOidc({ kid: "rsa-1" });
    const created = await postCase(app, token);
    expect(created.status).toBe(201);
    const record = (await created.json()) as { id: string };
    const read = await app.request(`/v1/cases/${record.id}`, { headers: headers(token) });
    expect(read.status).toBe(200);
  });

  it("accepts ES256 by kid from a multi-key JWKS", async () => {
    const app = oidcApp();
    const response = await postCase(app, signOidc({ alg: "ES256", kid: "ec-1" }));
    expect(response.status).toBe(201);
  });

  it("rejects wrong-signature, tampered, expired, wrong-issuer and wrong-audience tokens with 401", async () => {
    const app = oidcApp();
    const valid = signOidc({ kid: "rsa-1" });
    const [h, , s] = valid.split(".") as [string, string, string];
    const tamperedPayload = b64url(
      JSON.stringify({
        iss: ISSUER,
        aud: AUDIENCE,
        sub: "oidc-subject",
        exp: Math.floor(Date.now() / 1000) + 300,
        organizationId: "org-b",
        roles: ["org_admin"],
      }),
    );
    const tokens = [
      signOidc({ kid: "rsa-1", key: rsaOther.privateKey }),
      `${h}.${tamperedPayload}.${s}`,
      signOidc({ kid: "rsa-1", claims: { exp: Math.floor(Date.now() / 1000) - 60 } }),
      signOidc({ kid: "rsa-1", claims: { iss: "https://evil.example.test" } }),
      signOidc({ kid: "rsa-1", claims: { aud: "someone-else" } }),
      signOidc({ kid: "rsa-1", claims: { aud: ["other", AUDIENCE] } }), // aud array containing ours: valid, handled below
      signOidc({ kid: "unknown-kid" }),
      signOidc({ alg: "none" }),
    ];
    for (const token of tokens.slice(0, 5)) {
      const response = await postCase(app, token);
      expect(response.status).toBe(401);
    }
    // aud as an array containing the configured audience is accepted.
    expect((await postCase(app, tokens[5]!)).status).toBe(201);
    expect((await postCase(app, tokens[6]!)).status).toBe(401);
    expect((await postCase(app, tokens[7]!)).status).toBe(401);
  });

  it("keeps the shared-secret HS256 path when a secret is also configured, and refuses alg confusion", async () => {
    const app = oidcApp({ jwtSecret: SECRET });
    const hsToken = signJwtForTests({ secret: SECRET, organizationId: "org-a", roles: ["patient"] });
    expect((await postCase(app, hsToken)).status).toBe(201);
    // HS256 signed with the public RSA modulus (classic alg-confusion) must not verify.
    const confusion = signOidc({ alg: "HS256", kid: "rsa-1", key: String(RSA_JWK.n) as never });
    expect((await postCase(app, confusion)).status).toBe(401);
    // RS256 against an app with no OIDC verifier configured is refused.
    const hsOnly = createApp({ demoMode: false, jwtSecret: SECRET }, { store: new MemoryCaseStore() });
    expect((await postCase(hsOnly, signOidc({ kid: "rsa-1" }))).status).toBe(401);
  });

  it("maps roles/org from configurable dotted claims and drops unknown IdP roles", async () => {
    const app = oidcApp({ oidcRolesClaim: "realm_access.roles", oidcOrgClaim: "organizationId" });
    const token = signOidc({
      kid: "rsa-1",
      claims: { roles: undefined, realm_access: { roles: ["patient", "offline_access", "uma_protection"] } },
    });
    expect((await postCase(app, token)).status).toBe(201);

    const unknownOnly = signOidc({
      kid: "rsa-1",
      claims: { roles: undefined, realm_access: { roles: ["offline_access"] } },
    });
    const denied = await postCase(app, unknownOnly);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "tenant_context_required" }) }),
    );
  });

  it("fails closed on a bad inline JWKS at app construction", () => {
    for (const bad of [
      "not json",
      JSON.stringify({ keys: [] }),
      JSON.stringify({ keys: [{ kty: "oct", k: "AA" }] }),
      JSON.stringify({ keys: [{ ...RSA_JWK, d: "AA" }] }),
      JSON.stringify({ keys: [{ ...RSA_JWK, use: "enc" }] }),
    ]) {
      expect(() => oidcApp({ oidcJwksJson: bad })).toThrow(ConfigError);
      expect(() => oidcApp({ oidcJwksJson: bad })).toThrow(/OIDC_JWKS_JSON/);
    }
    expect(() => parseJwks("[]")).toThrow(OidcConfigError);
  });
});

describe("X5 OIDC discovery via OIDC_ISSUER_URL", () => {
  it("discovers the JWKS, verifies, and fails closed when discovery fails or the kid stays unknown", async () => {
    let discoveryCalls = 0;
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        discoveryCalls += 1;
        return new Response(JSON.stringify({ jwks_uri: `${ISSUER}/jwks` }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === `${ISSUER}/jwks`) {
        return new Response(JSON.stringify({ keys: [RSA_JWK] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("nope", { status: 404 });
    }) as typeof fetch;

    const app = oidcApp({ oidcJwksJson: undefined }, fakeFetch);
    // oidcApp defaults oidcJwksJson to JWKS_JSON; the override above clears it.
    expect((await postCase(app, signOidc({ kid: "rsa-1" }))).status).toBe(201);
    expect(discoveryCalls).toBeGreaterThanOrEqual(1);

    const deadFetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
    const deadApp = oidcApp({ oidcJwksJson: undefined }, deadFetch);
    expect((await postCase(deadApp, signOidc({ kid: "rsa-1" }))).status).toBe(401);
  });
});

describe("X5 OIDC config", () => {
  it("allows live boot with OIDC alone, validates the JWKS, and rejects bad claim paths", () => {
    const viaJwks = loadConfig({ OIDC_JWKS_JSON: JWKS_JSON });
    expect(viaJwks).toMatchObject({ oidcEnabled: true, oidcJwksPresent: true, oidcRolesClaim: "roles" });
    const viaIssuer = loadConfig({ OIDC_ISSUER_URL: `${ISSUER}/`, OIDC_AUDIENCE: AUDIENCE });
    expect(viaIssuer).toMatchObject({
      oidcEnabled: true,
      oidcIssuerUrl: ISSUER,
      oidcAudience: AUDIENCE,
      oidcJwksPresent: false,
    });
    expect(() => loadConfig({ OIDC_JWKS_JSON: "not json" })).toThrow(/OIDC_JWKS_JSON/);
    expect(() => loadConfig({ OIDC_ISSUER_URL: "http://idp.example.test" })).toThrow(/OIDC_ISSUER_URL/);
    expect(() => loadConfig({ OIDC_JWKS_JSON: JWKS_JSON, OIDC_ROLES_CLAIM: "a..b" })).toThrow(/OIDC_ROLES_CLAIM/);
    expect(() => loadConfig({})).toThrow(/AUTH_JWT_SECRET/);
  });
});
