import { AbdmTransportError } from "./abdm-adapter.js";
import { sha256Hex } from "./digest.js";

/**
 * Injectable HTTP transport for the ABDM M2-M4 adapter.
 *
 * Every exchange goes through `AbdmTransport`, so tests and the sandbox
 * harness replay recorded fixtures with no network access at all
 * (`createReplayTransport`), while a live deployment can inject
 * `createFetchTransport`. Nothing in this module logs or returns request
 * bodies, headers or tokens.
 */

export type AbdmMethod = "GET" | "POST";

export interface AbdmHttpRequest {
  readonly method: AbdmMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export interface AbdmHttpResponse {
  readonly status: number;
  readonly body?: unknown;
}

export type AbdmTransport = (request: AbdmHttpRequest) => Promise<AbdmHttpResponse>;

/** One recorded sandbox exchange: a request route and the response that was recorded for it. */
export interface AbdmRecordedExchange {
  readonly request: { readonly method: AbdmMethod; readonly path: string };
  readonly response: AbdmHttpResponse;
  /** A reusable exchange answers every identical request (for example a session token). */
  readonly reusable?: boolean;
}

/** Header names of the modeled ABDM request envelope. */
export const ABDM_HEADER = {
  requestId: "REQUEST-ID",
  timestamp: "TIMESTAMP",
  cmId: "X-CM-ID",
  authorization: "Authorization",
  hipId: "X-HIP-ID",
  hiuId: "X-HIU-ID",
  signature: "X-SIGNATURE",
} as const;

/** Supplies the bearer value for calls that need one. Never logged. */
export type AbdmAuthorization = () => string | Promise<string>;

export class AbdmFixtureMissError extends Error {
  readonly code = "abdm_fixture_miss" as const;
  constructor(
    readonly method: string,
    readonly pathHash: string,
  ) {
    super(`ABDM sandbox replay has no recorded response for ${method} (path digest ${pathHash})`);
    this.name = "AbdmFixtureMissError";
  }
}

export type AbdmReplayReason = "missing_request_id" | "invalid_timestamp" | "stale_timestamp";

/** An inbound callback header set that cannot be accepted. Carries a reason enum only. */
export class AbdmReplayError extends Error {
  readonly code = "abdm_replay_rejected" as const;
  constructor(readonly reason: AbdmReplayReason) {
    super(`ABDM inbound request rejected (${reason})`);
    this.name = "AbdmReplayError";
  }
}

export interface AbdmSigningInput {
  readonly method: AbdmMethod;
  readonly path: string;
  readonly requestId: string;
  readonly timestamp: string;
  readonly bodyDigest: string;
}

/** Models request signing: returns the value sent as `X-SIGNATURE`. */
export type AbdmRequestSigner = (input: AbdmSigningInput) => string;

/**
 * Canonical string covered by a signature: method, path, request id, timestamp
 * and the SHA-256 of the serialized body, newline-joined. This is a modeled
 * envelope, not a claim about any production signing scheme.
 */
export function canonicalAbdmRequest(input: AbdmSigningInput): string {
  return [input.method, input.path, input.requestId, input.timestamp, input.bodyDigest].join("\n");
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * Offline transport over recorded exchanges. It matches method + pathname,
 * consumes a non-reusable exchange once, and fails closed (never falls back to
 * the network) when nothing matches. The miss error carries a path digest, not
 * the path, because live paths can embed identifiers.
 */
export function createReplayTransport(exchanges: readonly AbdmRecordedExchange[]): AbdmTransport {
  const consumed: boolean[] = exchanges.map(() => false);
  return async (request) => {
    const path = pathOf(request.url);
    for (const [index, exchange] of exchanges.entries()) {
      if (exchange.request.method !== request.method || exchange.request.path !== path) continue;
      if (consumed[index] === true && exchange.reusable !== true) continue;
      consumed[index] = true;
      return exchange.response;
    }
    throw new AbdmFixtureMissError(request.method, sha256Hex(path).slice(0, 12));
  };
}

export interface AbdmTransportRecorder {
  readonly transport: AbdmTransport;
  /** Requests seen so far, in order. Test-only: never log these. */
  readonly requests: readonly AbdmHttpRequest[];
}

/** Wraps a transport and keeps the requests for assertions. */
export function recordTransport(inner: AbdmTransport): AbdmTransportRecorder {
  const requests: AbdmHttpRequest[] = [];
  return {
    transport: async (request) => {
      requests.push(request);
      return inner(request);
    },
    requests,
  };
}

export interface AbdmRequestEnvelope {
  readonly requestId: string;
  readonly timestamp: string;
}

export interface AbdmOutboundRequest {
  readonly method: AbdmMethod;
  readonly url: string;
  readonly body?: unknown;
  readonly authorization?: string;
  readonly requestId?: string;
  readonly timestamp?: string;
}

export interface AbdmInboundCheck {
  readonly requestId: string;
  readonly timestamp: string;
  /** True when this request id was already seen inside the replay window. */
  readonly duplicate: boolean;
}

export interface AbdmClientOptions {
  readonly transport: AbdmTransport;
  readonly now?: () => Date;
  readonly uuid?: () => string;
  readonly cmId?: string;
  readonly hipId?: string;
  readonly hiuId?: string;
  readonly signRequest?: AbdmRequestSigner;
  /** Accepted clock difference for inbound callbacks. Default 5 minutes. */
  readonly replayWindowMs?: number;
}

export interface AbdmClient {
  /** Fresh request id + timestamp for one logical call (use in both the body and the headers). */
  envelope(): AbdmRequestEnvelope;
  request(input: AbdmOutboundRequest): Promise<AbdmHttpResponse>;
  /**
   * Validates an inbound callback's envelope. A missing/invalid/stale
   * timestamp throws `AbdmReplayError`; a repeated request id is reported as
   * `duplicate` so the caller can answer idempotently instead of re-running.
   */
  verifyInbound(headers: Readonly<Record<string, string | undefined>>): AbdmInboundCheck;
}

function headerValue(headers: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && value !== undefined) return value;
  }
  return undefined;
}

/**
 * Builds the modeled ABDM client: envelope headers (`REQUEST-ID`,
 * `TIMESTAMP`, `X-CM-ID`, `X-HIP-ID`/`X-HIU-ID`), optional bearer and
 * signature, and inbound replay protection. Transport failures are mapped to
 * `AbdmTransportError`, which never echoes the underlying message (it can
 * embed the URL).
 */
export function createAbdmClient(options: AbdmClientOptions): AbdmClient {
  const now = options.now ?? (() => new Date());
  const uuid = options.uuid ?? (() => globalThis.crypto.randomUUID());
  const replayWindowMs = options.replayWindowMs ?? 5 * 60_000;
  const seen = new Map<string, number>();

  return {
    envelope() {
      return { requestId: uuid(), timestamp: now().toISOString() };
    },

    async request(input) {
      const requestId = input.requestId ?? uuid();
      const timestamp = input.timestamp ?? now().toISOString();
      const path = pathOf(input.url);
      const headers: Record<string, string> = {
        [ABDM_HEADER.requestId]: requestId,
        [ABDM_HEADER.timestamp]: timestamp,
      };
      if (options.cmId !== undefined) headers[ABDM_HEADER.cmId] = options.cmId;
      if (input.authorization !== undefined) headers[ABDM_HEADER.authorization] = input.authorization;
      if (options.hipId !== undefined) headers[ABDM_HEADER.hipId] = options.hipId;
      if (options.hiuId !== undefined) headers[ABDM_HEADER.hiuId] = options.hiuId;
      if (input.body !== undefined) headers["content-type"] = "application/json";
      if (options.signRequest !== undefined) {
        const bodyText = input.body === undefined ? "" : (JSON.stringify(input.body) ?? "");
        headers[ABDM_HEADER.signature] = options.signRequest({
          method: input.method,
          path,
          requestId,
          timestamp,
          bodyDigest: sha256Hex(bodyText),
        });
      }
      try {
        return await options.transport({
          method: input.method,
          url: input.url,
          headers,
          ...(input.body !== undefined ? { body: input.body } : {}),
        });
      } catch (error) {
        if (error instanceof AbdmFixtureMissError) throw error;
        throw new AbdmTransportError();
      }
    },

    verifyInbound(headers) {
      const requestId = (headerValue(headers, ABDM_HEADER.requestId) ?? "").trim();
      if (requestId === "") throw new AbdmReplayError("missing_request_id");
      const timestamp = (headerValue(headers, ABDM_HEADER.timestamp) ?? "").trim();
      const parsed = Date.parse(timestamp);
      if (timestamp === "" || !Number.isFinite(parsed)) throw new AbdmReplayError("invalid_timestamp");
      const nowMs = now().getTime();
      if (Math.abs(nowMs - parsed) > replayWindowMs) throw new AbdmReplayError("stale_timestamp");
      const duplicate = seen.has(requestId);
      seen.set(requestId, nowMs);
      for (const [id, at] of seen) {
        if (nowMs - at > replayWindowMs * 2) seen.delete(id);
      }
      return { requestId, timestamp, duplicate };
    },
  };
}

const REQUEST_TIMEOUT_MS = 15_000;

/** Live transport over an injected fetch (defaults to the global one). Used only when an embedder opts in. */
export function createFetchTransport(fetchImpl: typeof fetch = globalThis.fetch): AbdmTransport {
  return async (request) => {
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
    });
    const text = await response.text();
    let body: unknown;
    if (text.length > 0) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = undefined;
      }
    }
    return { status: response.status, ...(body !== undefined ? { body } : {}) };
  };
}
