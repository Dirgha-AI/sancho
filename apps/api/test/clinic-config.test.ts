import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/config.js";
import { loadClinicConfig } from "../src/clinic/config.js";

const root = "/tmp/clinic-repo";

describe("loadClinicConfig", () => {
  it("is off by default and has no effect on the hosted demo", () => {
    expect(loadClinicConfig({}, root)).toMatchObject({
      enabled: false,
      airGapped: false,
      minFreeBytes: 1_000_000_000,
      organizationId: "clinic-local",
    });
  });

  it("enables air-gapped mode by default on a box and allows an explicit opt-out", () => {
    expect(loadClinicConfig({ CLINIC_BOX: "1" }, root).airGapped).toBe(true);
    expect(loadClinicConfig({ CLINIC_BOX: "true", AIR_GAPPED: "false" }, root).airGapped).toBe(false);
    expect(loadClinicConfig({ CLINIC_BOX: "0", AIR_GAPPED: "true" }, root).airGapped).toBe(false);
  });

  it("rejects a free-space value that is not a whole number", () => {
    for (const value of ["1.5", "-1", "1e9", " 10", "0x10"]) {
      expect(() => loadClinicConfig({ CLINIC_BOX: "1", CLINIC_MIN_FREE_BYTES: value }, root)).toThrow(
        ConfigError,
      );
    }
    expect(loadClinicConfig({ CLINIC_MIN_FREE_BYTES: "2048" }, root).minFreeBytes).toBe(2048);
  });

  it("rejects a blank directory and an invalid organization ID", () => {
    expect(() => loadClinicConfig({ CLINIC_DIR: " " }, root)).toThrow(/CLINIC_DIR/);
    expect(() => loadClinicConfig({ CLINIC_ORG_ID: "Not An Org" }, root)).toThrow(/CLINIC_ORG_ID/);
  });
});
