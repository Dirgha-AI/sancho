import { describe, expect, it } from "vitest";
import { createLogger, type LogLine } from "../src/logger.js";
import { errorBody, statusFor, ApiError, ERROR_CODES } from "../src/errors.js";

describe("createLogger", () => {
  it("writes only LogLine keys and drops everything else", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line));
    const polluted = {
      route: "/v1/asr",
      status: 200,
      durationMs: 12,
      provider: "demo-fixture",
      transcript: "SYNTHETIC-MARKER-TRANSCRIPT",
      headers: { authorization: "SYNTHETIC-MARKER-HEADER" },
      audioBase64: "SYNTHETIC-MARKER-AUDIO",
    };

    logger.log(polluted as unknown as LogLine);

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["durationMs", "provider", "route", "status"]);
    expect(lines[0]).not.toContain("SYNTHETIC-MARKER");
  });

  it("keeps the allowed consent flags and language tag", () => {
    const lines: string[] = [];
    createLogger((line) => lines.push(line)).log({
      route: "/v1/tts",
      status: 200,
      durationMs: 3,
      language: "hi",
      consentFlags: { cloud_processing: true },
    });

    expect(JSON.parse(lines[0] ?? "{}")).toEqual({
      route: "/v1/tts",
      status: 200,
      durationMs: 3,
      language: "hi",
      consentFlags: { cloud_processing: true },
    });
  });

  it("keeps an explicit requestId correlation field (X3)", () => {
    const lines: string[] = [];
    createLogger((line) => lines.push(line)).log({
      requestId: "123e4567-e89b-42d3-a456-426614174000",
      route: "/v1/tts",
      status: 200,
      durationMs: 3,
    });
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({
      requestId: "123e4567-e89b-42d3-a456-426614174000",
      route: "/v1/tts",
      status: 200,
      durationMs: 3,
    });
  });
});

describe("error envelope", () => {
  it("maps every code to a status and returns a body with no input values", () => {
    for (const code of ERROR_CODES) {
      expect(statusFor(code)).toBeGreaterThanOrEqual(400);
    }
    const body = errorBody("invalid_request", ["transcript"]);
    expect(body).toEqual({
      error: { code: "invalid_request", message: "The request is not valid.", fields: ["transcript"] },
    });
    expect(new ApiError("timeout").code).toBe("timeout");
    expect(statusFor("consent_required")).toBe(403);
    expect(statusFor("provider_unconfigured")).toBe(503);
  });
});
