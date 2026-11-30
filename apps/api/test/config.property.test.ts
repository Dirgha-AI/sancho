import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const CANONICAL_PORT = /^[1-9][0-9]*$/;

describe("loadConfig properties", () => {
  // Property 1: demoMode is false only when the trimmed, lower-cased value is "false".
  it("Property 1: demo mode is off only for the value false", () => {
    fc.assert(
      fc.property(fc.option(fc.string(), { nil: undefined }), (value) => {
        const expectedDemo = !(value !== undefined && value.trim().toLowerCase() === "false");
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
          expect(loadConfig({ API_PORT: value }).apiPort).toBe(Number(value));
        } else {
          expect(() => loadConfig({ API_PORT: value })).toThrow(ConfigError);
        }
      }),
    );
  });

  // Property 3: the returned config never contains the key value, and the presence flag matches the trimmed key.
  it("Property 3: the config never exposes the SARVAM_API_KEY value", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 12 }), (key) => {
        const marker = `synthetic-${key}`;
        const config = loadConfig({ SARVAM_API_KEY: marker });
        expect(JSON.stringify(config)).not.toContain(marker);
        expect(config.sarvamKeyPresent).toBe(marker.trim().length > 0);
      }),
    );
  });
});
