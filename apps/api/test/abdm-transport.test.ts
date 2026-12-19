import { describe, expect, it } from "vitest";
import { AbdmTransportError } from "../src/abdm/abdm-adapter.js";
import { sha256Hex } from "../src/abdm/digest.js";
import {
  ABDM_HEADER,
  AbdmFixtureMissError,
  AbdmReplayError,
  canonicalAbdmRequest,
  createAbdmClient,
  createFetchTransport,
  createReplayTransport,
  recordTransport,
} from "../src/abdm/transport.js";

const NOW = new Date("2026-12-19T10:00:00.000Z");
const NOW_ISO = NOW.toISOString();

describe("ABDM transport (injectable, offline replay)", () => {
  it("replays recorded exchanges, consumes them once, and fails closed on a miss without echoing the path", async () => {
    const transport = createReplayTransport([
      {
        request: { method: "POST", path: "/v3/consent-requests/init" },
        response: { status: 202, body: { consentRequestId: "synthetic-consent-request-1" } },
      },
      { request: { method: "GET", path: "/v3/ping" }, response: { status: 200 }, reusable: true },
    ]);
    await expect(
      transport({ method: "POST", url: "https://gateway.example.test/v3/consent-requests/init", headers: {} }),
    ).resolves.toEqual({ status: 202, body: { consentRequestId: "synthetic-consent-request-1" } });
    await expect(
      transport({ method: "POST", url: "https://gateway.example.test/v3/consent-requests/init", headers: {} }),
    ).rejects.toBeInstanceOf(AbdmFixtureMissError);
    await expect(transport({ method: "GET", url: "https://gateway.example.test/v3/ping", headers: {} })).resolves.toEqual({
      status: 200,
    });
    await expect(transport({ method: "GET", url: "https://gateway.example.test/v3/ping", headers: {} })).resolves.toEqual({
      status: 200,
    });
    const miss = await transport({
      method: "GET",
      url: "https://gateway.example.test/v3/patients/synthetic-patient-1",
      headers: {},
    }).catch((error: unknown) => error);
    expect(miss).toBeInstanceOf(AbdmFixtureMissError);
    expect(String(miss)).not.toContain("synthetic-patient-1");
  });

  it("models the request envelope and signature headers", async () => {
    const recorder = recordTransport(
      createReplayTransport([
        { request: { method: "POST", path: "/v3/consent-requests/init" }, response: { status: 202 } },
      ]),
    );
    const client = createAbdmClient({
      transport: recorder.transport,
      now: () => NOW,
      uuid: () => "synthetic-request-id",
      cmId: "sbx",
      hipId: "synthetic-hip",
      hiuId: "synthetic-hiu",
      signRequest: (signingInput) => `sig:${sha256Hex(canonicalAbdmRequest(signingInput)).slice(0, 16)}`,
    });
    await client.request({
      method: "POST",
      url: "https://gateway.example.test/v3/consent-requests/init",
      body: { purpose: "CAREMGT" },
      authorization: "Bearer synthetic-token",
    });
    const sent = recorder.requests[0];
    expect(sent).toBeDefined();
    const headers = sent?.headers ?? {};
    expect(headers[ABDM_HEADER.requestId]).toBe("synthetic-request-id");
    expect(headers[ABDM_HEADER.timestamp]).toBe(NOW_ISO);
    expect(headers[ABDM_HEADER.cmId]).toBe("sbx");
    expect(headers[ABDM_HEADER.hipId]).toBe("synthetic-hip");
    expect(headers[ABDM_HEADER.hiuId]).toBe("synthetic-hiu");
    expect(headers[ABDM_HEADER.authorization]).toBe("Bearer synthetic-token");
    expect(headers["content-type"]).toBe("application/json");
    const expectedSignature = `sig:${sha256Hex(
      canonicalAbdmRequest({
        method: "POST",
        path: "/v3/consent-requests/init",
        requestId: "synthetic-request-id",
        timestamp: NOW_ISO,
        bodyDigest: sha256Hex(JSON.stringify({ purpose: "CAREMGT" })),
      }),
    ).slice(0, 16)}`;
    expect(headers[ABDM_HEADER.signature]).toBe(expectedSignature);
    expect(sent?.body).toEqual({ purpose: "CAREMGT" });
  });

  it("rejects stale or malformed inbound envelopes and flags duplicate request ids", () => {
    const client = createAbdmClient({
      transport: async () => ({ status: 200 }),
      now: () => NOW,
      replayWindowMs: 60_000,
    });
    expect(client.verifyInbound({ "request-id": "callback-1", timestamp: NOW_ISO })).toEqual({
      requestId: "callback-1",
      timestamp: NOW_ISO,
      duplicate: false,
    });
    expect(client.verifyInbound({ "REQUEST-ID": "callback-1", TIMESTAMP: NOW_ISO }).duplicate).toBe(true);

    expect(() => client.verifyInbound({ timestamp: NOW_ISO })).toThrow(AbdmReplayError);
    expect(() => client.verifyInbound({ "REQUEST-ID": "callback-2", TIMESTAMP: "not-an-instant" })).toThrow(
      AbdmReplayError,
    );
    const stale = (() => {
      try {
        client.verifyInbound({ "REQUEST-ID": "callback-3", TIMESTAMP: "2026-12-19T09:58:00.000Z" });
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(stale).toBeInstanceOf(AbdmReplayError);
    expect((stale as AbdmReplayError).reason).toBe("stale_timestamp");
    expect(String(stale)).not.toContain("callback-3");
  });

  it("parses a live-shaped response through an injected fetch", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch;
    const transport = createFetchTransport(fetchImpl);
    await expect(transport({ method: "GET", url: "https://gateway.example.test/v3/ping", headers: {} })).resolves.toEqual({
      status: 200,
      body: { ok: true },
    });
  });

  it("maps a transport failure to an error that carries no URL or secret", async () => {
    const client = createAbdmClient({
      transport: async () => {
        throw new TypeError("fetch failed for https://gateway.example.test?token=synthetic-secret");
      },
      now: () => NOW,
    });
    const failure = await client
      .request({ method: "GET", url: "https://gateway.example.test/v3/ping" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AbdmTransportError);
    expect(String(failure)).not.toContain("synthetic-secret");
    expect(String(failure)).not.toContain("gateway.example.test");
  });
});
