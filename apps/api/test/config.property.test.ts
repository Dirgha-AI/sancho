import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const CANONICAL_PORT = /^[1-9][0-9]*$/;

describe("loadConfig properties", () => {
  // Property 1: demoMode is true only when the trimmed, lower-cased value is "true".
  // Unset, blank and "false" are live; every other value is a ConfigError.
  it("Property 1: demo mode is on only for the value true", () => {
    fc.assert(
      fc.property(fc.option(fc.string(), { nil: undefined }), (value) => {
        const normalized = value === undefined ? "" : value.trim().toLowerCase();
        if (normalized !== "" && normalized !== "true" && normalized !== "false") {
          expect(() => loadConfig({ DEMO_MODE: value })).toThrow(ConfigError);
          expect(() => loadConfig({ DEMO_MODE: value })).toThrow(/DEMO_MODE/);
          return;
        }
        const expectedDemo = normalized === "true";
        expect(
          loadConfig({
            DEMO_MODE: value,
            ...(expectedDemo ? {} : { AUTH_JWT_SECRET: "synthetic-jwt-secret-0123456789abcdef" }),
          }).demoMode,
        ).toBe(expectedDemo);
      }),
    );
  });

  // Property 2: API_PORT is accepted only when it is a canonical integer from 1 to 65535.
  it("Property 2: API_PORT is accepted only when canonical and in range", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.integer({ min: 0, max: 70000 }).map(String)), (value) => {
        const valid = CANONICAL_PORT.test(value) && Number(value) >= 1 && Number(value) <= 65535;
        if (valid) {
          expect(loadConfig({ DEMO_MODE: "true", API_PORT: value }).apiPort).toBe(Number(value));
        } else {
          expect(() => loadConfig({ DEMO_MODE: "true", API_PORT: value })).toThrow(ConfigError);
        }
      }),
    );
  });

  // Property 4: SANCHO_CSP_MODE is accepted only when blank (→ report-only in demo) or enforce/report-only.
  it("Property 4: SANCHO_CSP_MODE is accepted only for the two modes or blank", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        const normalized = value.trim().toLowerCase();
        if (normalized === "" || normalized === "enforce" || normalized === "report-only") {
          expect(loadConfig({ DEMO_MODE: "true", SANCHO_CSP_MODE: value }).cspMode).toBe(normalized === "" ? "report-only" : normalized);
        } else {
          expect(() => loadConfig({ DEMO_MODE: "true", SANCHO_CSP_MODE: value })).toThrow(ConfigError);
        }
      }),
    );
  });

  // Property 3: the returned config never contains the key value, and the presence flag matches the trimmed key.
  it("Property 3: the config never exposes the SARVAM_API_KEY value", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 12 }), (key) => {
        const marker = `synthetic-${key}`;
        const config = loadConfig({ DEMO_MODE: "true", SARVAM_API_KEY: marker });
        expect(JSON.stringify(config)).not.toContain(marker);
        expect(config.sarvamKeyPresent).toBe(marker.trim().length > 0);
      }),
    );
  });
});
