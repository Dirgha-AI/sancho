import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AbdmConsentLedger } from "../src/abdm/consent.js";
import { createConsentService } from "../src/abdm/consent-service.js";
import {
  AbdmDataTransferConflictError,
  AbdmDataTransferIntegrityError,
  createDataTransferService,
} from "../src/abdm/data-transfer.js";
import { AbdmIdempotencyConflictError } from "../src/abdm/idempotency.js";
import { createAbdmLogger, type AbdmLogEvent } from "../src/abdm/logging.js";
import { createRegistryCallbacks } from "../src/abdm/registry-callbacks.js";
import { loadAbdmSandboxScenario, parseAbdmSandboxScenario, runAbdmSandboxScenario } from "../src/abdm/sandbox.js";
import { AbdmReplayError, createAbdmClient, createReplayTransport, recordTransport } from "../src/abdm/transport.js";

const NOW = new Date("2026-12-19T10:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/abdm", import.meta.url));

const CONSENT_REQUEST = {
  patientReference: "synthetic-patient",
  purpose: "CAREMGT",
  hiTypes: ["OPConsultation"],
  requester: "Synthetic Clinic",
  hiuId: "synthetic-hiu",
} as const;

function encodeResource(resource: unknown): { content: string; checksum: string } {
  const bytes = Buffer.from(JSON.stringify(resource), "utf8");
  return { content: bytes.toString("base64"), checksum: createHash("sha256").update(bytes).digest("hex") };
}

function offlineClient() {
  return createAbdmClient({ transport: async () => ({ status: 200 }), now: () => NOW, uuid: () => "synthetic-id" });
}

describe("ABDM sandbox harness (recorded fixtures, offline)", () => {
  const fixtures = readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();

  it("ships a fixture per consent outcome", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(4);
  });

  for (const file of fixtures) {
    it(`replays ${file} end to end`, async () => {
      const scenario = loadAbdmSandboxScenario(join(FIXTURE_DIR, file));
      const report = await runAbdmSandboxScenario(scenario);
      expect(report.name).toBe(scenario.name);
      expect(report.operations.length).toBe(scenario.operations.length);
    });
  }

  it("fails closed when a fixture has no recorded response", async () => {
    await expect(
      runAbdmSandboxScenario({
        name: "missing-recording",
        exchanges: [],
        operations: [{ op: "requestConsent", input: CONSENT_REQUEST }],
      }),
    ).rejects.toMatchObject({ code: "abdm_fixture_miss" });
  });

  it("rejects a fixture with an unknown operation", () => {
    expect(() =>
      parseAbdmSandboxScenario({ name: "bad", exchanges: [], operations: [{ op: "deleteEverything", input: {} }] }),
    ).toThrowError(/unknown_operation/);
  });

  it("sandbox replay logs carry no patient values", async () => {
    const scenario = loadAbdmSandboxScenario(join(FIXTURE_DIR, "consent-granted-sandbox.json"));
    const report = await runAbdmSandboxScenario(scenario);
    const serialized = JSON.stringify(report.logEvents);
    expect(report.logEvents.length).toBeGreaterThan(0);
    expect(serialized).not.toContain("Synthetic Patient Aarav");
    expect(serialized).not.toContain("+91-90000-00000");
    expect(serialized).not.toContain("synthetic-care-context-1");
  });
});

describe("ABDM idempotency and replay protection", () => {
  it("replays a consent request under the same key instead of calling the gateway again", async () => {
    const recorder = recordTransport(
      createReplayTransport([
        {
          request: { method: "POST", path: "/v3/consent-requests/init" },
          response: { status: 202, body: { consentRequestId: "synthetic-consent-request-9" } },
        },
      ]),
    );
    const client = createAbdmClient({ transport: recorder.transport, now: () => NOW, uuid: () => "synthetic-id" });
    const service = createConsentService({ client });
    await expect(service.requestConsent(CONSENT_REQUEST)).resolves.toEqual({
      consentRequestId: "synthetic-consent-request-9",
      replayed: false,
    });
    await expect(service.requestConsent(CONSENT_REQUEST)).resolves.toEqual({
      consentRequestId: "synthetic-consent-request-9",
      replayed: true,
    });
    expect(recorder.requests).toHaveLength(1);
  });

  it("rejects an idempotency key reused for a different request", async () => {
    const client = createAbdmClient({
      transport: createReplayTransport([
        {
          request: { method: "POST", path: "/v3/consent-requests/init" },
          response: { status: 202, body: { consentRequestId: "synthetic-consent-request-10" } },
        },
      ]),
      now: () => NOW,
      uuid: () => "synthetic-id",
    });
    const service = createConsentService({ client });
    await service.requestConsent({ ...CONSENT_REQUEST, idempotencyKey: "owner-key-1" });
    await expect(
      service.requestConsent({
        ...CONSENT_REQUEST,
        idempotencyKey: "owner-key-1",
        patientReference: "synthetic-patient-other",
      }),
    ).rejects.toBeInstanceOf(AbdmIdempotencyConflictError);
  });

  it("processes a HIP consent callback once, answers a replay as duplicate, and rejects a changed payload", async () => {
    const service = createConsentService({ client: offlineClient() });
    const headers = { "REQUEST-ID": "hip-callback-1", TIMESTAMP: NOW_ISO };
    const callback = {
      headers,
      consentRequestId: "synthetic-consent-request-11",
      patientReference: "synthetic-patient",
      purpose: "CAREMGT",
      hiTypes: ["OPConsultation"],
      requester: "Synthetic Clinic",
    };
    await expect(service.handleHipConsentRequest(callback)).resolves.toEqual({
      consentRequestId: "synthetic-consent-request-11",
      outcome: "processed",
    });
    await expect(service.handleHipConsentRequest(callback)).resolves.toEqual({
      consentRequestId: "synthetic-consent-request-11",
      outcome: "duplicate",
    });
    await expect(service.handleHipConsentRequest({ ...callback, purpose: "RESEARCH" })).rejects.toBeInstanceOf(
      AbdmIdempotencyConflictError,
    );
    await expect(
      service.handleHipConsentRequest({
        ...callback,
        headers: { "REQUEST-ID": "hip-callback-2", TIMESTAMP: "2026-12-19T09:00:00.000Z" },
      }),
    ).rejects.toBeInstanceOf(AbdmReplayError);
  });

  it("dispatches a registry callback once and rejects a reused request id with a different payload", async () => {
    const handled: unknown[] = [];
    const registry = createRegistryCallbacks({
      client: offlineClient(),
      handlers: { "link.on-confirm": (payload) => handled.push(payload) },
    });
    const headers = { "REQUEST-ID": "registry-callback-1", TIMESTAMP: NOW_ISO };
    await expect(
      registry.handle({ kind: "link.on-confirm", headers, payload: { status: "CONFIRMED" } }),
    ).resolves.toMatchObject({ outcome: "processed" });
    await expect(
      registry.handle({ kind: "link.on-confirm", headers, payload: { status: "CONFIRMED" } }),
    ).resolves.toMatchObject({ outcome: "duplicate" });
    await expect(
      registry.handle({ kind: "link.on-confirm", headers, payload: { status: "DENIED" } }),
    ).rejects.toBeInstanceOf(AbdmIdempotencyConflictError);
    expect(handled).toEqual([{ status: "CONFIRMED" }]);
  });
});

describe("ABDM M3 data transfer", () => {
  function service(log?: (event: AbdmLogEvent) => void) {
    return createDataTransferService({
      client: offlineClient(),
      ledger: new AbdmConsentLedger(),
      now: () => NOW,
      ...(log !== undefined ? { log } : {}),
    });
  }

  it("stores a push once, acks a replay, refuses changed content, and assembles a bundle", async () => {
    const transfer = service();
    const observation = encodeResource({
      resourceType: "Observation",
      id: "synthetic-observation-1",
      status: "final",
      code: { text: "Synthetic" },
    });
    const push = {
      transactionId: "synthetic-transaction-1",
      entries: [{ careContextReference: "synthetic-care-context-1", ...observation }],
    };
    await expect(transfer.receiveDataPush(push)).resolves.toEqual({
      transactionId: "synthetic-transaction-1",
      accepted: 1,
      duplicate: false,
      stored: 1,
    });
    await expect(transfer.receiveDataPush(push)).resolves.toEqual({
      transactionId: "synthetic-transaction-1",
      accepted: 0,
      duplicate: true,
      stored: 1,
    });
    const changed = encodeResource({
      resourceType: "Observation",
      id: "synthetic-observation-1",
      status: "amended",
      code: { text: "Synthetic" },
    });
    await expect(
      transfer.receiveDataPush({
        transactionId: "synthetic-transaction-1",
        entries: [{ careContextReference: "synthetic-care-context-1", ...changed }],
      }),
    ).rejects.toBeInstanceOf(AbdmDataTransferConflictError);
    expect(transfer.assembleBundle("synthetic-transaction-1")).toMatchObject({
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Observation" } }],
    });
  });

  it("rejects a push whose content does not match its checksum without echoing it", async () => {
    const transfer = service();
    const patient = "Synthetic Patient Aarav";
    const bytes = Buffer.from(JSON.stringify({ resourceType: "Patient", name: [{ text: patient }] }), "utf8");
    const failure = await transfer
      .receiveDataPush({
        transactionId: "synthetic-transaction-2",
        entries: [
          {
            careContextReference: "synthetic-care-context-1",
            content: bytes.toString("base64"),
            checksum: "0".repeat(64),
          },
        ],
      })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AbdmDataTransferIntegrityError);
    expect(String(failure)).not.toContain(patient);
    expect(JSON.stringify(failure)).not.toContain(patient);
  });

  it("never writes patient values into adapter log events", async () => {
    const events: AbdmLogEvent[] = [];
    const transfer = service((event) => events.push(event));
    const patient = encodeResource({
      resourceType: "Patient",
      id: "synthetic-patient-1",
      name: [{ text: "Synthetic Patient Aarav" }],
      telecom: [{ system: "phone", value: "+91-90000-00000" }],
    });
    await transfer.receiveDataPush({
      transactionId: "synthetic-transaction-3",
      entries: [{ careContextReference: "synthetic-care-context-1", ...patient }],
    });
    await transfer.assembleBundle("synthetic-transaction-3");
    const serialized = JSON.stringify(events);
    expect(events.length).toBeGreaterThan(0);
    expect(serialized).not.toContain("Synthetic Patient Aarav");
    expect(serialized).not.toContain("+91-90000-00000");
    expect(serialized).not.toContain("synthetic-care-context-1");
  });

  it("drops log events that carry free text", () => {
    const events: AbdmLogEvent[] = [];
    const log = createAbdmLogger((event) => events.push(event));
    log({ operation: "data_push", outcome: "ok", reason: "Synthetic Patient Aarav" });
    log({ operation: "data_push", outcome: "ok", count: 2 });
    expect(events).toEqual([{ operation: "data_push", outcome: "ok", count: 2 }]);
  });
});
