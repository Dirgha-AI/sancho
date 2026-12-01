import { describe, expect, it } from "vitest";
import {
  ProviderConfigError,
  ProviderUnavailableError,
  createAdapters,
  createAdaptersFromEnv,
  resolveProvider,
} from "../src/provider.js";
import { PROVIDER_NAMES } from "../src/types.js";

describe("provider selection", () => {
  it("defaults to local when unset, so an unconfigured deployment runs offline", () => {
    expect(resolveProvider(undefined)).toBe("local");
    expect(resolveProvider("")).toBe("local");
    expect(resolveProvider("   ")).toBe("local");
  });

  it("accepts every known provider name, case-insensitively", () => {
    for (const name of PROVIDER_NAMES) {
      expect(resolveProvider(name)).toBe(name);
      expect(resolveProvider(name.toUpperCase())).toBe(name);
    }
  });

  it("rejects an unknown provider instead of guessing", () => {
    expect(() => resolveProvider("gcp2")).toThrow(ProviderConfigError);
  });

  it("builds working adapters for local", () => {
    expect(createAdapters("local").provider).toBe("local");
  });

  it("throws for a cloud provider that is still a stub, rather than degrading silently", () => {
    for (const name of ["gcp", "aws", "azure", "onprem"] as const) {
      expect(() => createAdapters(name)).toThrow(ProviderUnavailableError);
    }
  });

  it("reads CLOUD_PROVIDER from the environment", () => {
    expect(createAdaptersFromEnv({}).provider).toBe("local");
    expect(createAdaptersFromEnv({ CLOUD_PROVIDER: "local" }).provider).toBe("local");
    expect(() => createAdaptersFromEnv({ CLOUD_PROVIDER: "gcp" })).toThrow(ProviderUnavailableError);
  });
});
