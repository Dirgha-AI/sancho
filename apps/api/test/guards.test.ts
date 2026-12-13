import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import type { Context } from "hono";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { LIMITS, readBoundedJson } from "../src/middleware/body-limit.js";
import { requireCloudConsent } from "../src/middleware/consent.js";
import {
  RATE_LIMIT_MAX_KEYS,
  clientAddress,
  createRateLimiter,
  isLoopbackAddress,
  parseTrustProxy,
  resolveClientKey,
} from "../src/middleware/rate-limit.js";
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

/** Minimal Hono-context stand-in carrying a socket peer and an optional `X-Forwarded-For` (W6). */
function fakeContext(remoteAddress: string | undefined, forwardedFor?: string): Context {
  return {
    env: { incoming: { socket: { remoteAddress } } },
    req: {
      header: (name: string) => (name.toLowerCase() === "x-forwarded-for" ? forwardedFor : undefined),
    },
  } as unknown as Context;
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

  it("caps tracked keys at the default maximum and evicts the least-recently-seen key (W6)", () => {
    expect(RATE_LIMIT_MAX_KEYS).toBe(10_000);
    const allow = createRateLimiter(1, () => 1_000, 2);
    expect(allow("a")).toBe(true);
    expect(allow("a")).toBe(false);
    expect(allow("b")).toBe(true);
    // Touching "a" makes "b" the least-recently-seen key, so admitting "c" evicts "b", not "a".
    expect(allow("a")).toBe(false);
    expect(allow("c")).toBe(true);
    expect(allow("a")).toBe(false); // still tracked and exhausted
    expect(allow("b")).toBe(true); // evicted earlier: starts a fresh window
  });
});

describe("clientAddress proxy trust (W6)", () => {
  it("recognises loopback peers and parses TRUST_PROXY strictly", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("127.5.0.9")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("localhost")).toBe(true);
    expect(isLoopbackAddress("203.0.113.10")).toBe(false);
    expect(isLoopbackAddress("128.0.0.1")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);

    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy(" TRUE ")).toBe(true);
    expect(parseTrustProxy(true)).toBe(true);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("yes")).toBe(false);
    expect(parseTrustProxy(undefined)).toBe(false);
  });

  it("gives two different X-Forwarded-For values separate buckets under TRUST_PROXY from a loopback peer", () => {
    const allow = createRateLimiter(2, () => 1_000);
    const clientA = () => fakeContext("127.0.0.1", "203.0.113.10");
    const clientB = () => fakeContext("127.0.0.1", "198.51.100.7");

    expect(clientAddress(clientA(), true)).toBe("203.0.113.10");
    expect(allow(clientAddress(clientA(), true))).toBe(true);
    expect(allow(clientAddress(clientA(), true))).toBe(true);
    expect(allow(clientAddress(clientA(), true))).toBe(false);
    // A different forwarded client behind the same trusted proxy has its own bucket.
    expect(allow(clientAddress(clientB(), true))).toBe(true);
    expect(allow(clientAddress(clientB(), true))).toBe(true);
    expect(allow(clientAddress(clientB(), true))).toBe(false);
  });

  it("ignores a spoofed X-Forwarded-For from a non-trusted (non-loopback) peer", () => {
    const allow = createRateLimiter(2, () => 1_000);
    const spoof = (forwardedFor: string) => fakeContext("203.0.113.99", forwardedFor);

    // Every spoofed value collapses onto the real socket peer's single bucket.
    expect(clientAddress(spoof("198.51.100.1"), true)).toBe("203.0.113.99");
    expect(allow(clientAddress(spoof("198.51.100.1"), true))).toBe(true);
    expect(allow(clientAddress(spoof("198.51.100.2"), true))).toBe(true);
    expect(allow(clientAddress(spoof("198.51.100.3"), true))).toBe(false);
  });

  it("ignores X-Forwarded-For when proxy trust is off, and falls back to the peer without a header", () => {
    expect(clientAddress(fakeContext("127.0.0.1", "203.0.113.10"), false)).toBe("127.0.0.1");
    expect(clientAddress(fakeContext("127.0.0.1", undefined), true)).toBe("127.0.0.1");
    expect(clientAddress(fakeContext("127.0.0.1", "   "), true)).toBe("127.0.0.1");
    expect(clientAddress(fakeContext("::1", "203.0.113.10, 198.51.100.7"), true)).toBe("203.0.113.10");
    expect(clientAddress(fakeContext(undefined, "203.0.113.10"), true)).toBe("unknown");
    expect(resolveClientKey({ remoteAddress: "203.0.113.99", forwardedFor: "spoofed", trustProxy: true })).toBe(
      "203.0.113.99",
    );
  });

  it("falls back to the TRUST_PROXY env value when no explicit trust argument is passed", () => {
    const previous = process.env.TRUST_PROXY;
    try {
      process.env.TRUST_PROXY = "true";
      expect(clientAddress(fakeContext("127.0.0.1", "203.0.113.10"))).toBe("203.0.113.10");
      // An explicit argument wins over the env seam.
      expect(clientAddress(fakeContext("127.0.0.1", "203.0.113.10"), false)).toBe("127.0.0.1");
    } finally {
      if (previous === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = previous;
    }
  });
});

describe("case/deletion write rate limiting (W6)", () => {
  it("answers the 61st case-create attempt in a minute with 429 rate_limited", async () => {
    const app = createApp({ demoMode: true });
    const attempt = () =>
      app.request("/v1/cases", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
    for (let index = 0; index < 60; index += 1) {
      expect((await attempt()).status).toBe(400);
    }
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("answers the 61st deletion-request attempt in a minute with 429 rate_limited", async () => {
    const app = createApp({ demoMode: true });
    const attempt = () =>
      app.request(`/v1/cases/${createCaseId()}/deletion-requests`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
    for (let index = 0; index < 60; index += 1) {
      expect((await attempt()).status).toBe(404);
    }
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });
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
