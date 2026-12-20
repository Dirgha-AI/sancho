import { readFileSync } from "node:fs";
import { createAbdmAdapter } from "./abdm-adapter.js";
import { AbdmConsentError } from "./consent.js";
import { createConsentService, type AbdmConsentRequestInput, type AbdmConsentStatusInput } from "./consent-service.js";
import {
  createDataTransferService,
  type AbdmDataPushInput,
  type AbdmHealthInformationRequestInput,
} from "./data-transfer.js";
import { AbdmIdempotencyGuard } from "./idempotency.js";
import { createAbdmLogger, type AbdmLogEvent } from "./logging.js";
import {
  createRegistryCallbacks,
  type AbdmLinkCareContextsInput,
  type AbdmRegistryCallbackInput,
} from "./registry-callbacks.js";
import {
  canonicalAbdmRequest,
  createAbdmClient,
  createReplayTransport,
  type AbdmMethod,
  type AbdmRecordedExchange,
  type AbdmTransport,
} from "./transport.js";
import { sha256Hex } from "./digest.js";

/**
 * ABDM sandbox harness.
 *
 * A scenario file is a recorded fixture: the transport exchanges captured from
 * the sandbox plus the ordered operations to replay against them. The harness
 * wires M1-M4 services over a replay-only transport (it can never reach the
 * network), runs the operations deterministically with an injected clock and
 * request-id generator, and checks the scenario's expectations.
 *
 * Fixtures are synthetic. Recording real sandbox traffic is an owner step:
 * sanitize identifiers before committing a fixture (see docs/ABDM-ADAPTER.md).
 */

export type AbdmSandboxOperation =
  | {
      readonly op: "m1CreateAbha";
      readonly input: { readonly txnId: string; readonly encryptedOtpValue: string; readonly mobileNumber: string };
    }
  | { readonly op: "m1VerifyAbhaOtp"; readonly input: { readonly txnId: string; readonly encryptedOtpValue: string } }
  | { readonly op: "m1LookupProfessional"; readonly input: { readonly hprId: string } }
  | { readonly op: "m1LookupFacility"; readonly input: { readonly facilityId: string } }
  | { readonly op: "requestConsent"; readonly input: AbdmConsentRequestInput }
  | { readonly op: "receiveConsentStatus"; readonly input: AbdmConsentStatusInput }
  | { readonly op: "revokeConsent"; readonly input: { readonly consentId: string } }
  | {
      readonly op: "authorizeAccess";
      readonly input: { readonly consentId: string; readonly purpose?: string; readonly hiType?: string };
    }
  | { readonly op: "requestHealthData"; readonly input: AbdmHealthInformationRequestInput }
  | { readonly op: "receiveDataPush"; readonly input: AbdmDataPushInput }
  | { readonly op: "linkCareContexts"; readonly input: AbdmLinkCareContextsInput }
  | { readonly op: "handleRegistryCallback"; readonly input: AbdmRegistryCallbackInput };

export type AbdmSandboxOperationName = AbdmSandboxOperation["op"];

export interface AbdmSandboxExpectation {
  readonly consentState?: string;
  readonly accessDeniedReason?: string;
  readonly bundleEntries?: number;
  readonly registryOutcome?: "processed" | "duplicate";
  readonly dataPushDuplicate?: boolean;
}

export interface AbdmSandboxScenario {
  readonly name: string;
  /** Fixed clock for the whole replay. Defaults to 2026-12-19T10:00:00.000Z. */
  readonly now?: string;
  readonly exchanges: readonly AbdmRecordedExchange[];
  readonly operations: readonly AbdmSandboxOperation[];
  readonly expect?: AbdmSandboxExpectation;
}

export interface AbdmSandboxOperationReport {
  readonly op: AbdmSandboxOperationName;
  readonly ok: boolean;
  readonly status?: string;
  readonly reason?: string;
  readonly replayed?: boolean;
  readonly duplicate?: boolean;
  readonly outcome?: string;
}

export interface AbdmSandboxReport {
  readonly name: string;
  readonly operations: readonly AbdmSandboxOperationReport[];
  readonly consentState?: string;
  readonly bundleEntries?: number;
  readonly registryOutcome?: string;
  readonly dataPushDuplicate?: boolean;
  readonly logEvents: readonly AbdmLogEvent[];
}

export class AbdmSandboxError extends Error {
  readonly code = "abdm_sandbox_invalid" as const;
  constructor(readonly reason: string) {
    super(`ABDM sandbox scenario invalid (${reason})`);
    this.name = "AbdmSandboxError";
  }
}

export class AbdmSandboxExpectationError extends Error {
  readonly code = "abdm_sandbox_expectation_failed" as const;
  constructor(
    readonly field: string,
    readonly expected: unknown,
    readonly actual: unknown,
  ) {
    super(`ABDM sandbox expectation failed for ${field}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    this.name = "AbdmSandboxExpectationError";
  }
}

const DEFAULT_NOW = "2026-12-19T10:00:00.000Z";
const SYNTHETIC_AUTHORIZATION = "Bearer synthetic-sandbox-token";

const OPERATION_NAMES: ReadonlySet<string> = new Set<AbdmSandboxOperationName>([
  "m1CreateAbha",
  "m1VerifyAbhaOtp",
  "m1LookupProfessional",
  "m1LookupFacility",
  "requestConsent",
  "receiveConsentStatus",
  "revokeConsent",
  "authorizeAccess",
  "requestHealthData",
  "receiveDataPush",
  "linkCareContexts",
  "handleRegistryCallback",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural validation of a fixture file. Deeper input shapes are checked by the services. */
export function parseAbdmSandboxScenario(raw: unknown): AbdmSandboxScenario {
  if (!isRecord(raw)) throw new AbdmSandboxError("not_an_object");
  if (typeof raw.name !== "string" || raw.name.trim() === "") throw new AbdmSandboxError("missing_name");
  if (raw.now !== undefined && (typeof raw.now !== "string" || !Number.isFinite(Date.parse(raw.now)))) {
    throw new AbdmSandboxError("invalid_clock");
  }
  if (!Array.isArray(raw.exchanges)) throw new AbdmSandboxError("invalid_exchanges");
  for (const exchange of raw.exchanges) {
    if (!isRecord(exchange) || !isRecord(exchange.request) || !isRecord(exchange.response)) {
      throw new AbdmSandboxError("invalid_exchanges");
    }
    const method = exchange.request.method;
    if (method !== "GET" && method !== "POST") throw new AbdmSandboxError("invalid_exchanges");
    if (typeof exchange.request.path !== "string" || !exchange.request.path.startsWith("/")) {
      throw new AbdmSandboxError("invalid_exchanges");
    }
    if (typeof exchange.response.status !== "number" || !Number.isInteger(exchange.response.status)) {
      throw new AbdmSandboxError("invalid_exchanges");
    }
  }
  if (!Array.isArray(raw.operations)) throw new AbdmSandboxError("invalid_operations");
  for (const operation of raw.operations) {
    if (!isRecord(operation) || typeof operation.op !== "string" || !OPERATION_NAMES.has(operation.op)) {
      throw new AbdmSandboxError("unknown_operation");
    }
    if (!isRecord(operation.input)) throw new AbdmSandboxError("missing_operation_input");
  }
  if (raw.expect !== undefined && !isRecord(raw.expect)) throw new AbdmSandboxError("invalid_expectations");
  return raw as unknown as AbdmSandboxScenario;
}

export function loadAbdmSandboxScenario(path: string): AbdmSandboxScenario {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new AbdmSandboxError("unreadable_file");
  }
  return parseAbdmSandboxScenario(raw);
}

/** Adapts the injectable transport to the M1 adapter's fetch-shaped seam (offline). */
function fetchFromTransport(transport: AbdmTransport): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "POST") throw new AbdmSandboxError("unsupported_method");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    let body: unknown;
    if (typeof init?.body === "string" && init.body.length > 0) {
      body = JSON.parse(init.body) as unknown;
    }
    const response = await transport({
      method: method as AbdmMethod,
      url,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => response.body,
    } as Response;
  };
}

export async function runAbdmSandboxScenario(scenario: AbdmSandboxScenario): Promise<AbdmSandboxReport> {
  const clockStart = Date.parse(scenario.now ?? DEFAULT_NOW);
  if (!Number.isFinite(clockStart)) throw new AbdmSandboxError("invalid_clock");
  let clockMs = clockStart;
  let idCounter = 0;
  const now = () => new Date(clockMs);
  const uuid = () => `sandbox-request-${String((idCounter += 1)).padStart(4, "0")}`;
  const logEvents: AbdmLogEvent[] = [];
  const log = createAbdmLogger((event) => {
    logEvents.push(event);
  });
  const transport = createReplayTransport(scenario.exchanges);
  const client = createAbdmClient({
    transport,
    now,
    uuid,
    cmId: "sbx",
    hipId: "synthetic-hip",
    hiuId: "synthetic-hiu",
    signRequest: (input) => `sha256:${sha256Hex(canonicalAbdmRequest(input))}`,
  });
  const authorization = () => SYNTHETIC_AUTHORIZATION;
  const idempotency = new AbdmIdempotencyGuard();
  const consentService = createConsentService({ client, idempotency, log, now, authorization });
  const dataTransfer = createDataTransferService({
    client,
    ledger: consentService.ledger,
    idempotency,
    log,
    now,
    authorization,
  });
  const registry = createRegistryCallbacks({ client, idempotency, log, authorization });
  const m1 = createAbdmAdapter({
    env: { ABDM_CLIENT_ID: "synthetic-client-id", ABDM_CLIENT_SECRET: "synthetic-client-secret" },
    fetch: fetchFromTransport(transport),
    now,
    uuid,
  });

  const operations: AbdmSandboxOperationReport[] = [];
  let lastConsentId: string | undefined;
  let lastTransactionId: string | undefined;
  let lastRegistryOutcome: "processed" | "duplicate" | undefined;
  let lastPushDuplicate: boolean | undefined;
  let deniedReason: string | undefined;

  for (const operation of scenario.operations) {
    switch (operation.op) {
      case "m1CreateAbha": {
        await m1.createAbhaByAadhaarOtp(operation.input);
        operations.push({ op: operation.op, ok: true });
        break;
      }
      case "m1VerifyAbhaOtp": {
        await m1.verifyAbhaOtp(operation.input);
        operations.push({ op: operation.op, ok: true });
        break;
      }
      case "m1LookupProfessional": {
        await m1.lookupProfessionalByHprId(operation.input.hprId);
        operations.push({ op: operation.op, ok: true });
        break;
      }
      case "m1LookupFacility": {
        await m1.lookupFacilityByFacilityId(operation.input.facilityId);
        operations.push({ op: operation.op, ok: true });
        break;
      }
      case "requestConsent": {
        const result = await consentService.requestConsent(operation.input);
        operations.push({ op: operation.op, ok: true, replayed: result.replayed });
        break;
      }
      case "receiveConsentStatus": {
        const result = await consentService.receiveConsentStatus(operation.input);
        lastConsentId = result.consentId;
        operations.push({ op: operation.op, ok: true, status: result.status });
        break;
      }
      case "revokeConsent": {
        const state = consentService.revokeConsent(operation.input.consentId);
        lastConsentId = state.consentId;
        operations.push({ op: operation.op, ok: true, status: state.status });
        break;
      }
      case "authorizeAccess": {
        try {
          const state = consentService.authorizeAccess(operation.input.consentId, {
            ...(operation.input.purpose !== undefined ? { purpose: operation.input.purpose } : {}),
            ...(operation.input.hiType !== undefined ? { hiType: operation.input.hiType } : {}),
          });
          lastConsentId = state.consentId;
          operations.push({ op: operation.op, ok: true, status: state.status });
        } catch (error) {
          if (!(error instanceof AbdmConsentError)) throw error;
          deniedReason = error.reason;
          operations.push({ op: operation.op, ok: false, reason: error.reason });
        }
        break;
      }
      case "requestHealthData": {
        try {
          const result = await dataTransfer.requestHealthInformation(operation.input);
          lastTransactionId = result.transactionId;
          operations.push({ op: operation.op, ok: true, replayed: result.replayed });
        } catch (error) {
          if (!(error instanceof AbdmConsentError)) throw error;
          deniedReason = error.reason;
          operations.push({ op: operation.op, ok: false, reason: error.reason });
        }
        break;
      }
      case "receiveDataPush": {
        const result = await dataTransfer.receiveDataPush(operation.input);
        lastTransactionId = result.transactionId;
        lastPushDuplicate = result.duplicate;
        operations.push({ op: operation.op, ok: true, duplicate: result.duplicate });
        break;
      }
      case "linkCareContexts": {
        const result = await registry.linkCareContexts(operation.input);
        operations.push({ op: operation.op, ok: true, replayed: result.replayed });
        break;
      }
      case "handleRegistryCallback": {
        const result = await registry.handle(operation.input);
        lastRegistryOutcome = result.outcome;
        operations.push({ op: operation.op, ok: true, outcome: result.outcome });
        break;
      }
    }
  }

  const consentState =
    lastConsentId === undefined ? undefined : consentService.ledger.state(lastConsentId)?.status;

  let bundleEntries: number | undefined;
  const expectation = scenario.expect;
  if (expectation?.bundleEntries !== undefined) {
    if (lastTransactionId === undefined) {
      throw new AbdmSandboxExpectationError("bundleEntries", expectation.bundleEntries, "no transaction");
    }
    bundleEntries = dataTransfer.assembleBundle(lastTransactionId).entry.length;
  }

  if (expectation?.consentState !== undefined && consentState !== expectation.consentState) {
    throw new AbdmSandboxExpectationError("consentState", expectation.consentState, consentState);
  }
  if (expectation?.accessDeniedReason !== undefined && deniedReason !== expectation.accessDeniedReason) {
    throw new AbdmSandboxExpectationError("accessDeniedReason", expectation.accessDeniedReason, deniedReason);
  }
  if (expectation?.bundleEntries !== undefined && bundleEntries !== expectation.bundleEntries) {
    throw new AbdmSandboxExpectationError("bundleEntries", expectation.bundleEntries, bundleEntries);
  }
  if (expectation?.registryOutcome !== undefined && lastRegistryOutcome !== expectation.registryOutcome) {
    throw new AbdmSandboxExpectationError("registryOutcome", expectation.registryOutcome, lastRegistryOutcome);
  }
  if (expectation?.dataPushDuplicate !== undefined && lastPushDuplicate !== expectation.dataPushDuplicate) {
    throw new AbdmSandboxExpectationError("dataPushDuplicate", expectation.dataPushDuplicate, lastPushDuplicate);
  }

  return {
    name: scenario.name,
    operations,
    ...(consentState !== undefined ? { consentState } : {}),
    ...(bundleEntries !== undefined ? { bundleEntries } : {}),
    ...(lastRegistryOutcome !== undefined ? { registryOutcome: lastRegistryOutcome } : {}),
    ...(lastPushDuplicate !== undefined ? { dataPushDuplicate: lastPushDuplicate } : {}),
    logEvents,
  };
}
