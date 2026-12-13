import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  buildContentSecurityPolicy,
  securityHeadersFor,
} from "../src/middleware/security-headers.js";
import { registerWebShell } from "../src/web-shell.js";

const API_CSP = "default-src 'none'; sandbox";

const APP_CSP_DEFAULT =
  "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; " +
  "manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; " +
  "frame-ancestors 'none'; frame-src 'none'";

const APP_CSP_EXTENDED =
  "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; " +
  "connect-src 'self' http://127.0.0.1:8787 http://localhost:8787 https://idp.example.test wss://voice.example.test; " +
  "manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; " +
  "frame-ancestors 'none'; frame-src https://idp.example.test; upgrade-insecure-requests";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";

function expectApiHeaders(response: Response, mode: "enforce" | "report-only"): void {
  expect(response.headers.get(mode === "enforce" ? "content-security-policy" : "content-security-policy-report-only")).toBe(
    API_CSP,
  );
  if (mode === "enforce") {
    expect(response.headers.get("content-security-policy-report-only")).toBeNull();
  } else {
    expect(response.headers.get("content-security-policy")).toBeNull();
  }
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.get("permissions-policy")).toBe("camera=(), microphone=()");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("cross-origin-resource-policy")).toBeNull();
}

describe("buildContentSecurityPolicy / securityHeadersFor", () => {
  it("pins the exact API CSP and header set", () => {
    expect(buildContentSecurityPolicy("api")).toBe(API_CSP);
    expect(securityHeadersFor("api", { mode: "enforce" })).toEqual({
      "Content-Security-Policy": API_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=()",
      "Cache-Control": "no-store",
    });
  });

  it("uses the Report-Only header name with the same value in report-only mode", () => {
    const headers = securityHeadersFor("api", { mode: "report-only" });
    expect(headers["Content-Security-Policy-Report-Only"]).toBe(API_CSP);
    expect(headers["Content-Security-Policy"]).toBeUndefined();
  });

  it("sends HSTS only when deployed over https", () => {
    expect(securityHeadersFor("api", { deployedHttps: true })["Strict-Transport-Security"]).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(securityHeadersFor("api", {})["Strict-Transport-Security"]).toBeUndefined();
    expect(securityHeadersFor("app", {})["Strict-Transport-Security"]).toBeUndefined();
  });

  it("pins the exact default app-shell CSP derived from the inventory", () => {
    expect(buildContentSecurityPolicy("app")).toBe(APP_CSP_DEFAULT);
    const headers = securityHeadersFor("app", { mode: "enforce" });
    expect(headers["Content-Security-Policy"]).toBe(APP_CSP_DEFAULT);
    expect(headers["Permissions-Policy"]).toBe(
      "camera=(), microphone=(self), geolocation=(), payment=(), usb=()",
    );
    expect(headers["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    expect(headers["Cross-Origin-Resource-Policy"]).toBe("same-origin");
    expect(headers["Cache-Control"]).toBe("no-cache");
  });

  it("adds loopback API, IdP and voice origins, silent-renew frame-src and https upgrade", () => {
    const csp = buildContentSecurityPolicy("app", {
      idpOrigin: "https://idp.example.test",
      apiOrigins: ["http://127.0.0.1:8787", "http://localhost:8787"],
      voiceWsOrigin: "wss://voice.example.test",
      silentRenew: true,
      deployedHttps: true,
    });
    expect(csp).toBe(APP_CSP_EXTENDED);
  });

  it("omits upgrade-insecure-requests from a report-only policy even when deployed over https", () => {
    const reportOnly = buildContentSecurityPolicy("app", { mode: "report-only", deployedHttps: true });
    expect(reportOnly).not.toContain("upgrade-insecure-requests");
    expect(reportOnly).toBe(APP_CSP_DEFAULT);

    const headers = securityHeadersFor("app", { mode: "report-only", deployedHttps: true });
    expect(headers["Content-Security-Policy-Report-Only"]).toBe(APP_CSP_DEFAULT);
    expect(headers["Content-Security-Policy-Report-Only"]).not.toContain("upgrade-insecure-requests");
    expect(headers["Content-Security-Policy"]).toBeUndefined();
    // HSTS is a separate header, not part of the CSP, so it is unaffected by mode.
    expect(headers["Strict-Transport-Security"]).toBe("max-age=31536000; includeSubDomains");
  });

  it("keeps upgrade-insecure-requests in an enforced https policy", () => {
    expect(buildContentSecurityPolicy("app", { mode: "enforce", deployedHttps: true })).toContain(
      "; upgrade-insecure-requests",
    );
    expect(buildContentSecurityPolicy("app", { deployedHttps: true })).toContain("; upgrade-insecure-requests");
    const headers = securityHeadersFor("app", { mode: "enforce", deployedHttps: true });
    expect(headers["Content-Security-Policy"]).toContain("upgrade-insecure-requests");
    expect(headers["Content-Security-Policy-Report-Only"]).toBeUndefined();
    // Without https deployment the directive is never emitted, in either mode.
    expect(buildContentSecurityPolicy("app", { mode: "enforce" })).not.toContain("upgrade-insecure-requests");
    expect(buildContentSecurityPolicy("app", { mode: "report-only" })).not.toContain("upgrade-insecure-requests");
  });

  it("never widens the app CSP with wildcards or unsafe script sources", () => {
    const csp = buildContentSecurityPolicy("app", {
      idpOrigin: "https://idp.example.test",
      apiOrigins: ["http://127.0.0.1:8787"],
    });
    expect(csp).not.toContain("*");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("font-src 'self';");
    expect(csp).toContain("media-src 'self' blob:;");
  });

  it("rejects origins that are not bare secure origins", () => {
    expect(() => buildContentSecurityPolicy("app", { idpOrigin: "http://idp.example.test" })).toThrow(/idpOrigin/);
    expect(() => buildContentSecurityPolicy("app", { idpOrigin: "https://idp.example.test/realms/x" })).toThrow(
      /idpOrigin/,
    );
    expect(() => buildContentSecurityPolicy("app", { idpOrigin: "https://user:pass@idp.example.test" })).toThrow(
      /idpOrigin/,
    );
    expect(() => buildContentSecurityPolicy("app", { apiOrigins: ["http://api.example.test"] })).toThrow(/apiOrigins/);
    expect(() => buildContentSecurityPolicy("app", { apiOrigins: ["*"] })).toThrow(/apiOrigins/);
    expect(() => buildContentSecurityPolicy("app", { voiceWsOrigin: "ws://voice.example.test" })).toThrow(
      /voiceWsOrigin/,
    );
    expect(() => buildContentSecurityPolicy("app", { silentRenew: true })).toThrow(/idpOrigin/);
  });

  it("allows loopback http origins for local dev", () => {
    expect(
      buildContentSecurityPolicy("app", {
        idpOrigin: "http://127.0.0.1:8080",
        apiOrigins: ["http://localhost:8787"],
        voiceWsOrigin: "ws://127.0.0.1:7880",
      }),
    ).toContain("connect-src 'self' http://localhost:8787 http://127.0.0.1:8080 ws://127.0.0.1:7880");
  });
});

describe("createApp security headers (API class)", () => {
  it("carries API headers on a 200, on the JSON 404, and on a tenant 401", async () => {
    const demo = createApp({ demoMode: true });
    const ok = await demo.request("/v1/health");
    expect(ok.status).toBe(200);
    expectApiHeaders(ok, "report-only");

    const missing = await demo.request("/v1/nope");
    expect(missing.status).toBe(404);
    expectApiHeaders(missing, "report-only");

    const live = createApp({ demoMode: false, jwtSecret: SECRET });
    const denied = await live.request("/v1/cases", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(denied.status).toBe(401);
    expectApiHeaders(denied, "enforce");
  });

  it("honours an explicit enforce cspMode in demo and https HSTS from webOrigin", async () => {
    const app = createApp({ demoMode: true, cspMode: "enforce", webOrigin: "https://clinic.example.test" });
    const response = await app.request("/v1/health");
    expectApiHeaders(response, "enforce");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
  });

  it("keeps the CORS single-origin contract (no credentials, bounded preflight)", async () => {
    const app = createApp({ demoMode: true, webOrigin: "http://127.0.0.1:5173" });
    const preflight = await app.request("/v1/cases", {
      method: "OPTIONS",
      headers: { origin: "http://127.0.0.1:5173", "access-control-request-method": "POST" },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5173");
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
    expect(preflight.headers.get("access-control-max-age")).toBe("600");
    expect(preflight.headers.get("vary")).toContain("Origin");
  });
});

describe("origin guard (CSRF shield)", () => {
  const webOrigin = "http://127.0.0.1:5173";
  const live = createApp({ demoMode: false, jwtSecret: SECRET, webOrigin });

  async function postCases(origin?: string): Promise<Response> {
    return live.request("/v1/cases", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(origin === undefined ? {} : { origin }),
      },
      body: "{}",
    });
  }

  it("refuses a foreign Origin mutation with origin_not_allowed before tenant auth", async () => {
    const response = await postCases("https://evil.example.test");
    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "origin_not_allowed", message: "The request origin is not allowed." },
    });
    expect(JSON.stringify(body)).not.toContain("evil.example.test");
    expectApiHeaders(response, "enforce");
  });

  it("refuses the opaque Origin value on mutations", async () => {
    const response = await postCases("null");
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("origin_not_allowed");
  });

  it("lets the configured origin and absent Origin reach tenant auth (401, not 403)", async () => {
    expect((await postCases(webOrigin)).status).toBe(401);
    expect((await postCases()).status).toBe(401);
  });

  it("does not guard safe methods or CORS preflight", async () => {
    const safe = await live.request("/v1/health", { headers: { origin: "https://evil.example.test" } });
    expect(safe.status).toBe(200);

    const preflight = await live.request("/v1/cases", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example.test", "access-control-request-method": "POST" },
    });
    expect(preflight.status).not.toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("is active in demo mode too, without echoing the origin", async () => {
    const demo = createApp({ demoMode: true, webOrigin });
    const response = await demo.request("/v1/cases", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example.test" },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("origin_not_allowed");
  });
});

describe("registerWebShell (app class)", () => {
  const webDist = mkdtempSync(join(tmpdir(), "sancho-shell-"));
  mkdirSync(join(webDist, "assets"), { recursive: true });
  writeFileSync(join(webDist, "index.html"), "<html>shell</html>");
  writeFileSync(join(webDist, "assets", "app-abc123.js"), "console.log(1)");
  writeFileSync(join(webDist, "sw.js"), "// sw");
  afterAll(() => rmSync(webDist, { recursive: true, force: true }));

  function shellApp() {
    const app = createApp({ demoMode: true });
    registerWebShell(app, {
      webDist,
      indexHtml: "<html>shell</html>",
      headers: securityHeadersFor("app", { mode: "report-only" }),
    });
    return app;
  }

  it("serves the shell with app headers and no-cache, and falls back for SPA routes", async () => {
    const app = shellApp();
    for (const path of ["/", "/intake"]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-security-policy-report-only")).toBe(APP_CSP_DEFAULT);
      expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.text()).toContain("shell");
    }
  });

  it("serves hashed assets immutably and sw.js with no-cache", async () => {
    const app = shellApp();
    const asset = await app.request("/assets/app-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const sw = await app.request("/sw.js");
    expect(sw.headers.get("cache-control")).toBe("no-cache");
  });

  it("keeps API paths on the API header class, not the shell class", async () => {
    const app = shellApp();
    const response = await app.request("/v1/health");
    expectApiHeaders(response, "report-only");
    const missing = await app.request("/v1/nope");
    expect(missing.status).toBe(404);
    expectApiHeaders(missing, "report-only");
  });
});
