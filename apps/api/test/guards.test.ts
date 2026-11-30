import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { LIMITS, readBoundedJson } from "../src/middleware/body-limit.js";
import { requireCloudConsent } from "../src/middleware/consent.js";
import { createRateLimiter } from "../src/middleware/rate-limit.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

const URL_UNDER_TEST = "http://127.0.0.1:8787/v1/asr";

/** A body built from a stream has no Content-Length header, so the size check must count the bytes as they arrive. */
function streamedRequest(bytes: number): Request {
  const payload = new Uint8Array(bytes);
  payload.fill(0x61);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(payload);
      controller.close();
    },
  });
  return new Request(URL_UNDER_TEST, { method: "POST", body: stream, duplex: "half" } as RequestInit);
}

describe("readBoundedJson", () => {
  it("refuses an audio body one byte over 10 MiB before parsing it", async () => {
    const request = new Request(URL_UNDER_TEST, {
      method: "POST",
      body: "a".repeat(LIMITS.audioBytes + 1),
    });

    await expect(readBoundedJson(request, LIMITS.audioBytes)).rejects.toMatchObject({ code: "payload_too_large" });
  });

  it("refuses an image body one byte over 5 MiB", async () => {
    const request = new Request(URL_UNDER_TEST, { method: "POST", body: "a".repeat(LIMITS.imageBytes + 1) });

    await expect(readBoundedJson(request, LIMITS.imageBytes)).rejects.toMatchObject({ code: "payload_too_large" });
  });

  it("counts streamed bytes when no Content-Length is sent", async () => {
    await expect(readBoundedJson(streamedRequest(LIMITS.jsonBytes + 1), LIMITS.jsonBytes)).rejects.toMatchObject({
      code: "payload_too_large",
    });
  });

  it("parses a JSON body at the limit and rejects text that is not JSON", async () => {
    const ok = new Request(URL_UNDER_TEST, { method: "POST", body: JSON.stringify({ a: 1 }) });
    expect(await readBoundedJson(ok, LIMITS.jsonBytes)).toEqual({ a: 1 });

    const bad = new Request(URL_UNDER_TEST, { method: "POST", body: "{not json" });
    await expect(readBoundedJson(bad, LIMITS.jsonBytes)).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("requireCloudConsent", () => {
  const consentId = createConsentId();
  const record: CaseRecord = {
    id: createCaseId(),
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [
      { id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: "2026-11-18T10:00:00.000Z", language: "en" },
    ],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };

  it("passes only for a granted cloud-processing consent on a stored case", async () => {
    const store = new MemoryCaseStore();
    const check = requireCloudConsent(store);

    await expect(check(consentId)).rejects.toMatchObject({ code: "consent_required" });

    await store.upsert(record);
    await expect(check(consentId)).resolves.toBeUndefined();
    await expect(check(createConsentId())).rejects.toMatchObject({ code: "consent_required" });
  });
});

describe("createRateLimiter", () => {
  it("allows 60 calls in a minute and refuses the 61st", () => {
    const allow = createRateLimiter(60, () => 1_000);
    for (let index = 0; index < 60; index += 1) {
      expect(allow("client")).toBe(true);
    }
    expect(allow("client")).toBe(false);
  });

  it("keeps a separate window for each client and reopens once the minute has passed", () => {
    let now = 0;
    const allow = createRateLimiter(2, () => now);
    expect(allow("a")).toBe(true);
    expect(allow("a")).toBe(true);
    expect(allow("a")).toBe(false);
    expect(allow("b")).toBe(true);

    now = 60_000;
    expect(allow("a")).toBe(true);
  });
});

describe("CORS", () => {
  const webOrigin = "http://127.0.0.1:5173";
  const app = createApp({ demoMode: true, webOrigin });

  it("allows the configured web origin", async () => {
    const response = await app.request("/v1/health", { headers: { origin: webOrigin } });

    expect(response.headers.get("access-control-allow-origin")).toBe(webOrigin);
  });

  it("sends no allow header to a foreign origin", async () => {
    const response = await app.request("/v1/health", { headers: { origin: "https://example.test" } });

    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});
