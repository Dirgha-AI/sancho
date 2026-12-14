import { describe, expect, it } from "vitest";
import { AsrResponseSchema, AsrSegmentSchema, ChatRequestSchema } from "../src/api-contracts.js";

// Every value is synthetic.
const provenance = {
  provider: "demo-fixture",
  model: "fixture-v1",
  language: "en",
  consentId: "00000000-0000-4000-8000-000000000001",
  timestamp: "2026-11-18T10:00:00.000Z",
  retentionNote: "synthetic",
};
const consentId = "00000000-0000-4000-8000-000000000001";

describe("ASR segment + response contracts (X10)", () => {
  it("accepts the pre-X10 batch shape unchanged (transcript only)", () => {
    expect(AsrResponseSchema.safeParse({ result: { transcript: "hello" }, provenance }).success).toBe(true);
  });

  it("accepts confidence, detected language and segments", () => {
    const parsed = AsrResponseSchema.safeParse({
      result: {
        transcript: "hello world",
        confidence: 0.8,
        languageTag: "en",
        segments: [
          { text: "hello", startMs: 0, endMs: 400, confidence: 0.9 },
          { text: "world", startMs: 400, endMs: 900, confidence: null, languageTag: "en" },
        ],
      },
      provenance,
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses out-of-range confidence and empty segment ranges", () => {
    expect(AsrResponseSchema.safeParse({ result: { transcript: "x", confidence: 1.5 }, provenance }).success).toBe(false);
    expect(AsrResponseSchema.safeParse({ result: { transcript: "x", confidence: -0.1 }, provenance }).success).toBe(false);
    expect(AsrSegmentSchema.safeParse({ text: "x", startMs: 500, endMs: 500, confidence: 0.9 }).success).toBe(false);
    expect(AsrSegmentSchema.safeParse({ text: "x", startMs: 600, endMs: 500, confidence: 0.9 }).success).toBe(false);
    expect(AsrSegmentSchema.safeParse({ text: "x", confidence: 2 }).success).toBe(false);
    expect(AsrSegmentSchema.safeParse({ text: "x", confidence: null }).success).toBe(true);
    expect(AsrSegmentSchema.safeParse({ text: "x", confidence: 0.5, bogus: 1 }).success).toBe(false);
  });
});

describe("chat request ASR confidence (X10)", () => {
  const base = {
    consentId,
    languageTag: "en",
    messages: [{ role: "user" as const, content: "hello" }],
  };

  it("absent, null and in-range values parse; out-of-range refuses", () => {
    expect(ChatRequestSchema.safeParse(base).success).toBe(true);
    expect(ChatRequestSchema.safeParse({ ...base, asrConfidence: null }).success).toBe(true);
    expect(ChatRequestSchema.safeParse({ ...base, asrConfidence: 0 }).success).toBe(true);
    expect(ChatRequestSchema.safeParse({ ...base, asrConfidence: 1 }).success).toBe(true);
    expect(ChatRequestSchema.safeParse({ ...base, asrConfidence: 1.01 }).success).toBe(false);
    expect(ChatRequestSchema.safeParse({ ...base, asrConfidence: -0.01 }).success).toBe(false);
  });
});
