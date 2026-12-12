import { describe, expect, it } from "vitest";
import { securityHeadersFor } from "../../api/src/middleware/security-headers.js";
import { proxyTarget, viteSecurityHeaders } from "../vite.config";

describe("vite security headers", () => {
  it("builds app-shell headers from the shared API builder for identical inputs", () => {
    const fromVite = viteSecurityHeaders(8787, { mode: "report-only", idpOrigin: "https://idp.example.test" });
    const fromBuilder = securityHeadersFor("app", {
      mode: "report-only",
      idpOrigin: "https://idp.example.test",
      apiOrigins: ["http://127.0.0.1:8787", "http://localhost:8787"],
      deployedHttps: false,
    });
    expect(fromVite).toEqual(fromBuilder);
  });

  it("includes the loopback API origins in connect-src and defaults to report-only", () => {
    const headers = viteSecurityHeaders(8787);
    const csp = headers["Content-Security-Policy-Report-Only"] ?? "";
    expect(headers["Content-Security-Policy"]).toBeUndefined();
    expect(csp).toContain("connect-src 'self' http://127.0.0.1:8787 http://localhost:8787;");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("font-src 'self';");
    expect(csp).toContain("media-src 'self' blob:;");
    expect(proxyTarget(8787)).toBe("http://127.0.0.1:8787");
  });

  it("uses the enforcing header name only when enforce is requested", () => {
    expect(viteSecurityHeaders(8787, { mode: "enforce" })["Content-Security-Policy"]).toContain(
      "default-src 'none'",
    );
  });
});
