import { describe, expect, it } from "vitest";
import { resolveApiUrl } from "./api-url";

const CURSOR = "123e4567-e89b-42d3-a456-426614174000";

describe("resolveApiUrl", () => {
  it("stays relative when no base URL is configured (web build and offline mode)", () => {
    expect(resolveApiUrl("/v1/health", {}, "")).toBe("/v1/health");
    expect(resolveApiUrl("/v1/cases", { status: "needs_review", cursor: CURSOR }, "")).toBe(
      `/v1/cases?status=needs_review&cursor=${CURSOR}`,
    );
  });

  it("prepends an explicit base URL, with or without a trailing slash or path prefix", () => {
    expect(resolveApiUrl("/v1/health", {}, "https://api.example.test")).toBe("https://api.example.test/v1/health");
    expect(resolveApiUrl("/v1/health", {}, "https://api.example.test/")).toBe("https://api.example.test/v1/health");
    expect(resolveApiUrl("/v1/cases/:id", { id: CURSOR }, "http://192.168.1.10:8787/gateway/")).toBe(
      `http://192.168.1.10:8787/gateway/v1/cases/${CURSOR}`,
    );
  });

  it("rejects base URLs that are not a plain http(s) origin with optional path prefix", () => {
    for (const bad of [
      "api.example.test",
      "ftp://api.example.test",
      "https://user:secret@api.example.test",
      "https://api.example.test?region=eu",
      "https://api.example.test#frag",
    ]) {
      expect(() => resolveApiUrl("/v1/health", {}, bad)).toThrow("invalid_api_base_url");
    }
  });

  it("still rejects invalid route parameters through core apiPath", () => {
    expect(() => resolveApiUrl("/v1/cases/:id", { id: "not-a-uuid" }, "https://api.example.test")).toThrow();
  });
});
