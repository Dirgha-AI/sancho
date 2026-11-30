import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../apps/api/src/app.ts";
import viteConfig, { proxyTarget } from "../../apps/web/vite.config.ts";

const ORIGINAL_API_PORT = process.env.API_PORT;

afterEach(() => {
  if (ORIGINAL_API_PORT === undefined) {
    delete process.env.API_PORT;
  } else {
    process.env.API_PORT = ORIGINAL_API_PORT;
  }
});

describe("dev proxy", () => {
  it("targets the API loopback address", () => {
    expect(proxyTarget(8787)).toBe("http://127.0.0.1:8787");
  });

  it("proxies /v1 to API_PORT and serves the dev server on 3000 with strictPort", () => {
    process.env.API_PORT = "9123";
    const config = viteConfig({ mode: "development", command: "serve", isSsrBuild: false, isPreview: false });
    expect(config.server?.proxy?.["/v1"]).toEqual({ target: "http://127.0.0.1:9123" });
    expect(config.server?.port).toBe(3000);
    expect(config.server?.strictPort).toBe(true);
  });

  it("answers GET /v1/health with 200 from the app the proxy targets", async () => {
    const response = await createApp({ demoMode: true }).request("/v1/health");
    expect(response.status).toBe(200);
  });
});
