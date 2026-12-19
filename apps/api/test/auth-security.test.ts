import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

const SECRET = ["synthetic", "jwt", "secret", "fixture"].join("-");
const WEB = "http://127.0.0.1:5173";

function setup() {
  return createApp({ demoMode: false, jwtSecret: SECRET, webOrigin: WEB }, { store: new MemoryCaseStore() });
}

function authHeaders(origin?: string): HeadersInit {
  const token = signJwtForTests({
    secret: SECRET,
    organizationId: "org-a",
    subjectId: "patient-1",
    roles: ["patient"],
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  });
  return {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
    ...(origin === undefined ? {} : { origin }),
  };
}

describe("CSRF / Origin checks on auth and SMART mutations", () => {
  it("refuses foreign Origins on auth mutations and accepts the configured web origin or no Origin", async () => {
    const app = setup();
    const foreign = await app.request("/v1/auth/mfa/enroll", {
      method: "POST",
      headers: authHeaders("https://evil.example"),
    });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "origin_not_allowed" }) }),
    );

    const foreignLogout = await app.request("/v1/auth/logout", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(foreignLogout.status).toBe(403);

    const sameOriginLogout = await app.request("/v1/auth/logout", {
      method: "POST",
      headers: { origin: WEB },
    });
    expect(sameOriginLogout.status).toBe(204);

    const sameOriginEnroll = await app.request("/v1/auth/mfa/enroll", {
      method: "POST",
      headers: authHeaders(WEB),
    });
    expect(sameOriginEnroll.status).toBe(201);
    const noOriginEnroll = await app.request("/v1/auth/mfa/enroll", {
      method: "POST",
      headers: authHeaders(),
    });
    // Pending enrollment can be restarted; 201 proves the origin guard passed without an Origin header.
    expect(noOriginEnroll.status).toBe(201);
  });

  it("allows only the configured origin in CORS and exposes the step-up header for preflight", async () => {
    const app = setup();
    const preflight = await app.request("/v1/cases", {
      method: "OPTIONS",
      headers: {
        origin: WEB,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type,x-step-up-token",
      },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBe(WEB);
    expect((preflight.headers.get("access-control-allow-headers") ?? "").toLowerCase()).toContain("x-step-up-token");
    const foreign = await app.request("/v1/cases", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "GET" },
    });
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("fails closed on auth endpoints without credentials and exposes no secret in public config", async () => {
    const app = setup();
    expect((await app.request("/v1/auth/session")).status).toBe(401);
    expect((await app.request("/v1/auth/mfa/status")).status).toBe(401);
    const config = await app.request("/v1/auth/config");
    expect(config.status).toBe(200);
    const body = await config.text();
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain("clientSecret");
    expect(body).not.toContain("session=");
  });
});
