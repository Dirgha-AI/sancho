import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("GET /v1/health", () => {
  it("returns 200 with status ok, the demo mode flag and provider configuration", async () => {
    const response = await createApp({ demoMode: true }).request("/v1/health");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", demoMode: true, providers: { configured: true } });
  });

  it("reports demo mode off when configured", async () => {
    const response = await createApp(
      { demoMode: false, jwtSecret: "synthetic-jwt-secret-0123456789abcdef" },
      { sarvamKey: "synthetic-test-value" },
    ).request(
      "/v1/health",
    );

    expect(await response.json()).toEqual({ status: "ok", demoMode: false, providers: { configured: true } });
  });

  it("reports providers unconfigured when demo mode is off and no key is set", async () => {
    const response = await createApp(
      { demoMode: false, jwtSecret: "synthetic-jwt-secret-0123456789abcdef" },
      { sarvamKey: "   " },
    ).request("/v1/health");

    expect(await response.json()).toEqual({ status: "ok", demoMode: false, providers: { configured: false } });
  });

  it("answers unknown routes with the error envelope", async () => {
    const response = await createApp({ demoMode: true }).request("/v1/nope");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "The requested item was not found." } });
  });
});
