import { describe, expect, it } from "vitest";
import {
  CLINICIAN_TRUSTED_KEYS_BLANK_WARNING,
  parseTrustedClinicianKeys,
  resolveTrustedClinicianKeys,
  type TrustedClinicianKeysEffects,
} from "../src/clinician-trusted-keys.js";

const SYNTHETIC_KEY_A = "-----BEGIN PUBLIC KEY-----synthetic-a-----END PUBLIC KEY-----";
const SYNTHETIC_KEY_B = "-----BEGIN PUBLIC KEY-----synthetic-b-----END PUBLIC KEY-----";

function harness() {
  const warnings: string[] = [];
  const refusals: Array<{ line: string; message: string }> = [];
  const effects: TrustedClinicianKeysEffects = {
    warn: (line) => {
      warnings.push(line);
    },
    refuse: (line, message) => {
      refusals.push({ line, message });
      throw new Error("boot refused");
    },
  };
  return { warnings, refusals, effects };
}

describe("resolveTrustedClinicianKeys", () => {
  it("returns the keys for a valid array, with no warning and no refusal", () => {
    const { warnings, refusals, effects } = harness();
    const raw = JSON.stringify([SYNTHETIC_KEY_A, SYNTHETIC_KEY_B]);

    expect(resolveTrustedClinicianKeys(raw, effects)).toEqual([SYNTHETIC_KEY_A, SYNTHETIC_KEY_B]);
    expect(warnings).toEqual([]);
    expect(refusals).toEqual([]);
  });

  it("treats an explicit empty array as valid and empty, with no warning and no refusal", () => {
    const { warnings, refusals, effects } = harness();

    expect(resolveTrustedClinicianKeys("[]", effects)).toEqual([]);
    expect(warnings).toEqual([]);
    expect(refusals).toEqual([]);
  });

  it.each(["not-json", '["unterminated', "{broken"])("refuses startup on malformed JSON %j", (raw) => {
    const { warnings, refusals, effects } = harness();

    expect(() => resolveTrustedClinicianKeys(raw, effects)).toThrow("boot refused");
    expect(warnings).toEqual([]);
    expect(refusals).toHaveLength(1);
    const parsed = JSON.parse(refusals[0]!.line) as Record<string, unknown>;
    expect(parsed).toEqual(
      expect.objectContaining({
        action: "boot_refused",
        outcome: "refused",
        reason_code: "clinician_trusted_keys_invalid",
      }),
    );
    expect(parsed.metadata).toEqual({ clinician_trusted_keys_invalid: true });
    expect(refusals[0]!.message).toContain("CLINICIAN_TRUSTED_KEYS");
  });

  it.each(['"a-single-key"', '{"key":"value"}', "42", "true", "null"])(
    "refuses startup on non-array JSON %j",
    (raw) => {
      const { warnings, refusals, effects } = harness();

      expect(() => resolveTrustedClinicianKeys(raw, effects)).toThrow("boot refused");
      expect(warnings).toEqual([]);
      expect(refusals).toHaveLength(1);
      const parsed = JSON.parse(refusals[0]!.line) as Record<string, unknown>;
      expect(parsed).toEqual(
        expect.objectContaining({ action: "boot_refused", reason_code: "clinician_trusted_keys_invalid" }),
      );
    },
  );

  it.each(["[42]", "[null]", '["synthetic-ok", 7]', '[{"pem":"x"}]'])(
    "refuses startup on an array with a non-string element %j",
    (raw) => {
      const { warnings, refusals, effects } = harness();

      expect(() => resolveTrustedClinicianKeys(raw, effects)).toThrow("boot refused");
      expect(warnings).toEqual([]);
      expect(refusals).toHaveLength(1);
    },
  );

  it.each([undefined, "", "   "])("warns loudly and returns [] when blank (%j)", (raw) => {
    const { warnings, refusals, effects } = harness();

    expect(resolveTrustedClinicianKeys(raw, effects)).toEqual([]);
    expect(refusals).toEqual([]);
    expect(warnings).toEqual([CLINICIAN_TRUSTED_KEYS_BLANK_WARNING]);
    expect(warnings[0]).toContain("WARNING");
    expect(warnings[0]).toContain("CLINICIAN_TRUSTED_KEYS");
    // One line only: the warning must not break log parsing or wrap to stderr twice.
    expect(warnings[0]).not.toContain("\n");
    expect(warnings[0]).not.toContain("\r");
  });

  it("never echoes the configured value in the refusal line or message", () => {
    const { refusals, effects } = harness();
    const secretish = "SYNTHETIC-SECRET-VALUE-not-json";
    expect(() => resolveTrustedClinicianKeys(secretish, effects)).toThrow("boot refused");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.line).not.toContain(secretish);
    expect(refusals[0]!.message).not.toContain(secretish);
    expect(JSON.stringify(refusals)).not.toContain(SYNTHETIC_KEY_A);
  });
});

describe("parseTrustedClinicianKeys", () => {
  it("classifies each shape without side effects", () => {
    expect(parseTrustedClinicianKeys(undefined)).toEqual({ status: "blank" });
    expect(parseTrustedClinicianKeys("  ")).toEqual({ status: "blank" });
    expect(parseTrustedClinicianKeys(JSON.stringify([SYNTHETIC_KEY_A]))).toEqual({
      status: "valid",
      keys: [SYNTHETIC_KEY_A],
    });
    expect(parseTrustedClinicianKeys("nope")).toEqual({ status: "invalid", reason: "malformed_json" });
    expect(parseTrustedClinicianKeys("{}")).toEqual({ status: "invalid", reason: "non_array" });
    expect(parseTrustedClinicianKeys("[1]")).toEqual({ status: "invalid", reason: "non_string_element" });
  });
});
