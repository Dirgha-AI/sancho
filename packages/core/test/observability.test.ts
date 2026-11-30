import { describe, expect, it } from "vitest";
import { PrivacySafeEventSchema, createPrivacySafeLogger } from "../src/index.js";

describe("privacy-safe observability", () => {
  it("serializes only the typed operational event", () => {
    const lines: string[] = [];
    createPrivacySafeLogger((line) => lines.push(line)).log({
      route: "/v1/asr",
      status: 200,
      durationMs: 42,
      provider: "demo-fixture",
      model: "synthetic-asr",
      language: "hi",
      consentFlags: { cloud_processing: true },
      queueOutcome: "sent",
      appVersion: "0.0.0",
      errorClass: "none",
    });
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({
      route: "/v1/asr", status: 200, durationMs: 42, provider: "demo-fixture", model: "synthetic-asr",
      language: "hi", consentFlags: { cloud_processing: true }, queueOutcome: "sent", appVersion: "0.0.0", errorClass: "none",
    });
  });

  it.each([
    { transcript: "synthetic patient transcript" },
    { audioBase64: "U1lOVEhFVElD" },
    { photo: "synthetic image" },
    { medicine: "synthetic medicine" },
    { name: "synthetic person" },
    { caseId: "123e4567-e89b-42d3-a456-426614174000" },
  ])("rejects health data or identifying fields: %o", (field) => {
    expect(() => createPrivacySafeLogger(() => undefined).log({
      route: "/v1/asr", status: 200, durationMs: 1, ...field,
    } as never)).toThrow();
  });

  it.each(["https://example.test/case/123", "Bearer synthetic-secret", "api-key=synthetic", "-----BEGIN KEY-----"]) (
    "rejects secret and URL patterns: %s", (value) => {
      expect(() => PrivacySafeEventSchema.parse({ route: value, status: 200, durationMs: 1 })).toThrow();
    },
  );

  it("rejects route identifiers and unknown keys", () => {
    expect(() => PrivacySafeEventSchema.parse({ route: "/v1/cases/123e4567-e89b-42d3-a456-426614174000", status: 200, durationMs: 1 })).toThrow();
    expect(() => PrivacySafeEventSchema.parse({ route: "/v1/asr", status: 200, durationMs: 1, transcript: "secret" })).toThrow();
  });
});
