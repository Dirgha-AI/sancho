import { describe, expect, it } from "vitest";
import {
  buildLoadEndpoints,
  formatLoadReport,
  parseLoadArgs,
  percentile,
  runLoadBaseline,
  summarizeLatencies,
  syntheticClientKey,
} from "../load-baseline.mjs";

const SECRET_MARKER = "SYNTHETIC-SECRET-VALUE-DO-NOT-PRINT";

function response(status, body = "ok") {
  return new Response(body, { status });
}

describe("load-baseline: percentiles and summaries", () => {
  it("uses nearest-rank percentiles and null for an empty sample", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([7], 99)).toBe(7);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
  });

  it("derives req/s from the wall-clock window and nulls on a zero window", () => {
    expect(summarizeLatencies([10, 20, 30, 40], 2000)).toEqual({
      reqPerSec: 2,
      p50Ms: 20,
      p95Ms: 40,
      p99Ms: 40,
    });
    expect(summarizeLatencies([], 0).reqPerSec).toBeNull();
    expect(summarizeLatencies([5], 0).p95Ms).toBe(5);
  });
});

describe("load-baseline: argument parsing", () => {
  it("defaults to concurrency 10 and 200 requests per endpoint", () => {
    expect(parseLoadArgs([])).toMatchObject({
      concurrency: 10,
      requestsPerEndpoint: 200,
      timeoutMs: 10_000,
      json: false,
      help: false,
    });
  });

  it("accepts explicit flags", () => {
    expect(parseLoadArgs(["--concurrency", "5", "--requests", "30", "--timeout-ms", "500", "--json"])).toMatchObject({
      concurrency: 5,
      requestsPerEndpoint: 30,
      timeoutMs: 500,
      json: true,
    });
  });

  it("rejects unknown flags and out-of-range values", () => {
    expect(() => parseLoadArgs(["--bogus"])).toThrow("unknown argument");
    expect(() => parseLoadArgs(["--concurrency"])).toThrow("needs a value");
    expect(() => parseLoadArgs(["--concurrency", "0"])).toThrow("integer between 1 and 100");
    expect(() => parseLoadArgs(["--requests", "1.5"])).toThrow("integer between 1 and 10000");
    expect(() => parseLoadArgs(["--timeout-ms", "-1"])).toThrow("integer between 1 and 120000");
  });
});

describe("load-baseline: endpoint set", () => {
  it("hits health, cases and the chat fixture with synthetic bodies only", () => {
    const endpoints = buildLoadEndpoints({ consentId: "consent-x", caseId: "case-x" });
    expect(endpoints.map((row) => [row.name, row.method, row.path])).toEqual([
      ["health", "GET", "/v1/health"],
      ["cases", "GET", "/v1/cases"],
      ["chat-fixture", "POST", "/v1/chat"],
    ]);
    const chat = endpoints[2];
    expect(chat.body).toMatchObject({
      consentId: "consent-x",
      caseId: "case-x",
      languageTag: "en",
      messages: [{ role: "user", content: "Headache since morning" }],
    });
    expect(syntheticClientKey(0)).not.toBe(syntheticClientKey(1));
    expect(syntheticClientKey(7)).toBe("synthetic-load-client-7");
  });
});

describe("load-baseline: runner", () => {
  it("runs at fixed concurrency, rotates client keys, and records statuses and percentiles", async () => {
    const calls = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let tick = 0;
    const fetchImpl = async (url, init) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      calls.push({ url, init });
      await Promise.resolve();
      inFlight -= 1;
      return response(200, "{}");
    };
    const report = await runLoadBaseline({
      baseUrl: "http://127.0.0.1:9",
      endpoints: buildLoadEndpoints({ consentId: "c", caseId: "k" }),
      concurrency: 3,
      requestsPerEndpoint: 9,
      timeoutMs: 1000,
      fetchImpl,
      now: () => (tick += 10),
    });

    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(report.concurrency).toBe(3);
    expect(report.requestsPerEndpoint).toBe(9);
    expect(report.endpoints.map((row) => row.name)).toEqual(["health", "cases", "chat-fixture"]);
    for (const row of report.endpoints) {
      expect(row).toMatchObject({ requests: 9, errors: 0, statusCounts: { "200": 9 } });
      expect(row.p50Ms).not.toBeNull();
      expect(row.reqPerSec).not.toBeNull();
      expect(row.meetsSlo).toBe(true);
    }
    expect(report.sloMet).toBe(true);

    const chatCalls = calls.filter((call) => call.url.endsWith("/v1/chat"));
    expect(chatCalls).toHaveLength(9);
    for (const call of chatCalls) {
      expect(call.init.method).toBe("POST");
      expect(call.init.headers["content-type"]).toBe("application/json");
      expect(JSON.parse(call.init.body).messages[0].content).toBe("Headache since morning");
    }
    const keys = calls.map((call) => call.init.headers["x-forwarded-for"]);
    expect(new Set(keys).size).toBe(keys.length);
    expect(formatLoadReport(report)).toContain("p95=");
    expect(formatLoadReport(report)).toContain("SLO overall: PASS");
  });

  it("counts non-200 and thrown fetches as errors without echoing error text", async () => {
    let call = 0;
    const fetchImpl = async () => {
      call += 1;
      if (call % 3 === 0) throw new Error(SECRET_MARKER);
      if (call % 3 === 1) return response(500, SECRET_MARKER);
      return response(200);
    };
    const report = await runLoadBaseline({
      baseUrl: "http://127.0.0.1:9",
      endpoints: buildLoadEndpoints({ consentId: "c", caseId: "k" }),
      concurrency: 2,
      requestsPerEndpoint: 6,
      fetchImpl,
      now: () => 0,
    });

    for (const row of report.endpoints) {
      expect(row.errors).toBe(4);
      expect(row.meetsSlo).toBe(false);
      expect(row.statusCounts["500"]).toBe(2);
      expect(row.statusCounts["0"]).toBe(2);
      expect(row.statusCounts["200"]).toBe(2);
    }
    expect(report.sloMet).toBe(false);
    expect(JSON.stringify(report)).not.toContain(SECRET_MARKER);
    expect(formatLoadReport(report)).not.toContain(SECRET_MARKER);
    expect(formatLoadReport(report)).toContain("SLO overall: FAIL");
  });

  it("fails the SLO when p95 exceeds the endpoint ceiling", async () => {
    let tick = 0;
    const report = await runLoadBaseline({
      baseUrl: "http://127.0.0.1:9",
      endpoints: [buildLoadEndpoints({ consentId: "c", caseId: "k" })[0]],
      concurrency: 1,
      requestsPerEndpoint: 4,
      fetchImpl: async () => response(200),
      // Each request spans two now() calls 500ms apart: p95 lands at 500ms.
      now: () => (tick += 500),
    });
    const [health] = report.endpoints;
    expect(health).toMatchObject({ errors: 0, sloP95Ms: 100, meetsSlo: false });
    expect(health.p95Ms).toBe(500);
  });
});
