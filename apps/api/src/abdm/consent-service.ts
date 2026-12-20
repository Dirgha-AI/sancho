import {
  ABDM_SANDBOX_DEFAULTS,
  AbdmHttpError,
  AbdmProtocolError,
  AbdmValidationError,
  requireNonBlank,
} from "./abdm-adapter.js";
import {
  AbdmConsentError,
  AbdmConsentLedger,
  type AbdmConsentState,
  type AbdmConsentStatus,
} from "./consent.js";
import { AbdmIdempotencyGuard, abdmFingerprint } from "./idempotency.js";
import { createAbdmLogger, type AbdmLogSink } from "./logging.js";
import type { AbdmAuthorization, AbdmClient } from "./transport.js";

/**
 * M2 (health-record consent) over the modeled ABDM HIE-CM envelope: consent
 * request init, the consent-status callback, the HIP-side consent request and
 * response, patient revocation, and the access gate that every later data
 * operation must pass first.
 */

export interface AbdmConsentRequestInput {
  readonly patientReference: string;
  readonly purpose: string;
  readonly hiTypes: readonly string[];
  readonly requester: string;
  readonly hiuId: string;
  /** ISO instant after which the requested consent is meaningless. Defaults to 30 days. */
  readonly expiry?: string;
  readonly idempotencyKey?: string;
}

export interface AbdmConsentRequestResult {
  readonly consentRequestId: string;
  readonly replayed: boolean;
}

export interface AbdmConsentStatusInput {
  /** Callback envelope headers, when the payload arrived over HTTP. Verified for freshness when present. */
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly consentArtifact: unknown;
}

export interface AbdmConsentStatusResult {
  readonly consentId: string;
  readonly status: AbdmConsentStatus;
  readonly expiresAt?: string;
}

export interface AbdmHipConsentRequestInput {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly consentRequestId: string;
  readonly patientReference: string;
  readonly purpose: string;
  readonly hiTypes: readonly string[];
  readonly requester: string;
  readonly expiresAt?: string;
}

export interface AbdmHipConsentRequestResult {
  readonly consentRequestId: string;
  readonly outcome: "processed" | "duplicate";
}

export interface AbdmConsentResponseInput {
  readonly consentRequestId: string;
  readonly granted: boolean;
  readonly idempotencyKey?: string;
}

export interface AbdmConsentServiceOptions {
  readonly client: AbdmClient;
  readonly ledger?: AbdmConsentLedger;
  readonly idempotency?: AbdmIdempotencyGuard;
  readonly log?: AbdmLogSink;
  readonly now?: () => Date;
  readonly gatewayUrl?: string;
  readonly authorization?: AbdmAuthorization;
}

export interface AbdmConsentService {
  readonly ledger: AbdmConsentLedger;
  requestConsent(input: AbdmConsentRequestInput): Promise<AbdmConsentRequestResult>;
  receiveConsentStatus(input: AbdmConsentStatusInput): Promise<AbdmConsentStatusResult>;
  handleHipConsentRequest(input: AbdmHipConsentRequestInput): Promise<AbdmHipConsentRequestResult>;
  respondToConsentRequest(input: AbdmConsentResponseInput): Promise<{ readonly ok: true; readonly replayed: boolean }>;
  revokeConsent(consentId: string): AbdmConsentState;
  authorizeAccess(
    consentId: string,
    request?: { readonly purpose?: string; readonly hiType?: string; readonly at?: string },
  ): AbdmConsentState;
}

function recordString(body: unknown, key: string): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

const DEFAULT_CONSENT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export function createConsentService(options: AbdmConsentServiceOptions): AbdmConsentService {
  const now = options.now ?? (() => new Date());
  const ledger = options.ledger ?? new AbdmConsentLedger();
  const idempotency = options.idempotency ?? new AbdmIdempotencyGuard();
  const log = createAbdmLogger(options.log);
  const gatewayUrl = (options.gatewayUrl ?? ABDM_SANDBOX_DEFAULTS.gatewayUrl).replace(/\/+$/, "");
  const hipRequests = new Map<string, AbdmHipConsentRequestInput>();

  async function authorizationHeader(): Promise<{ readonly authorization?: string }> {
    if (options.authorization === undefined) return {};
    return { authorization: await options.authorization() };
  }

  return {
    ledger,

    async requestConsent(input) {
      const patientReference = requireNonBlank(input.patientReference, "patientReference");
      const purpose = requireNonBlank(input.purpose, "purpose");
      const requester = requireNonBlank(input.requester, "requester");
      const hiuId = requireNonBlank(input.hiuId, "hiuId");
      if (input.hiTypes.length === 0) throw new AbdmValidationError("hiTypes");
      const hiTypes = input.hiTypes.map((hiType) => requireNonBlank(hiType, "hiTypes"));
      const envelope = options.client.envelope();
      const dataEraseAt =
        input.expiry !== undefined
          ? requireNonBlank(input.expiry, "expiry")
          : new Date(Date.parse(envelope.timestamp) + DEFAULT_CONSENT_LIFETIME_MS).toISOString();
      const semantic = { patientReference, purpose, hiTypes, requester, hiuId, dataEraseAt };
      const body = {
        requestId: envelope.requestId,
        timestamp: envelope.timestamp,
        consentRequest: {
          purpose: { code: purpose },
          patient: { id: patientReference },
          hiu: { id: hiuId },
          requester: { name: requester },
          hiTypes,
          permission: { accessMode: "VIEW", dataEraseAt },
        },
      };
      const key = input.idempotencyKey ?? `consent-init:${abdmFingerprint(semantic)}`;
      const outcome = await idempotency.run(key, abdmFingerprint(semantic), async () => {
        const response = await options.client.request({
          method: "POST",
          url: `${gatewayUrl}/v3/consent-requests/init`,
          body,
          requestId: envelope.requestId,
          timestamp: envelope.timestamp,
          ...(await authorizationHeader()),
        });
        if (response.status < 200 || response.status >= 300) {
          throw new AbdmHttpError(response.status, "consent_request_init");
        }
        const consentRequestId = recordString(response.body, "consentRequestId");
        if (consentRequestId === undefined) throw new AbdmProtocolError("consent_request_missing_id");
        log({ operation: "consent_request_init", outcome: "ok" });
        return { consentRequestId };
      });
      return { ...outcome.value, replayed: outcome.replayed };
    },

    async receiveConsentStatus(input) {
      if (input.headers !== undefined) options.client.verifyInbound(input.headers);
      const at = now().toISOString();
      const state = ledger.applyArtifact(input.consentArtifact, at);
      log({
        operation: "consent_status",
        outcome: state.status === "granted" ? "ok" : "denied",
        reason: state.status,
      });
      return {
        consentId: state.consentId,
        status: state.status,
        ...(state.status === "granted" ? { expiresAt: state.expiresAt } : {}),
      };
    },

    async handleHipConsentRequest(input) {
      const inbound = options.client.verifyInbound(input.headers);
      const request: AbdmHipConsentRequestInput = {
        headers: input.headers,
        consentRequestId: requireNonBlank(input.consentRequestId, "consentRequestId"),
        patientReference: requireNonBlank(input.patientReference, "patientReference"),
        purpose: requireNonBlank(input.purpose, "purpose"),
        hiTypes: input.hiTypes.map((hiType) => requireNonBlank(hiType, "hiTypes")),
        requester: requireNonBlank(input.requester, "requester"),
        ...(input.expiresAt !== undefined ? { expiresAt: requireNonBlank(input.expiresAt, "expiresAt") } : {}),
      };
      const semantic = {
        consentRequestId: request.consentRequestId,
        patientReference: request.patientReference,
        purpose: request.purpose,
        hiTypes: request.hiTypes,
        requester: request.requester,
      };
      const outcome = await idempotency.run(`hip-consent-request:${inbound.requestId}`, abdmFingerprint(semantic), () => {
        hipRequests.set(request.consentRequestId, request);
        log({ operation: "hip_consent_request", outcome: "ok" });
        return { consentRequestId: request.consentRequestId };
      });
      return { ...outcome.value, outcome: outcome.replayed ? "duplicate" : "processed" };
    },

    async respondToConsentRequest(input) {
      const consentRequestId = requireNonBlank(input.consentRequestId, "consentRequestId");
      const envelope = options.client.envelope();
      const body = {
        requestId: envelope.requestId,
        timestamp: envelope.timestamp,
        consentRequestId,
        status: input.granted ? "GRANTED" : "DENIED",
      };
      const semantic = { consentRequestId, granted: input.granted };
      const key = input.idempotencyKey ?? `hip-consent-response:${abdmFingerprint(semantic)}`;
      const outcome = await idempotency.run(key, abdmFingerprint(semantic), async () => {
        const response = await options.client.request({
          method: "POST",
          url: `${gatewayUrl}/v3/hiecm/consent/request/hip/on-init`,
          body,
          requestId: envelope.requestId,
          timestamp: envelope.timestamp,
          ...(await authorizationHeader()),
        });
        if (response.status < 200 || response.status >= 300) {
          throw new AbdmHttpError(response.status, "consent_hip_on_init");
        }
        log({ operation: "consent_hip_on_init", outcome: "ok" });
        return { ok: true as const };
      });
      return { ok: true, replayed: outcome.replayed };
    },

    revokeConsent(consentId) {
      const state = ledger.revoke(consentId, now().toISOString());
      log({ operation: "consent_revoke", outcome: "denied", reason: state.status });
      return state;
    },

    authorizeAccess(consentId, request = {}) {
      try {
        const state = ledger.requireAccess(consentId, {
          at: request.at ?? now().toISOString(),
          ...(request.purpose !== undefined ? { purpose: request.purpose } : {}),
          ...(request.hiType !== undefined ? { hiType: request.hiType } : {}),
        });
        log({ operation: "consent_access", outcome: "ok" });
        return state;
      } catch (error) {
        log({
          operation: "consent_access",
          outcome: "denied",
          reason: error instanceof AbdmConsentError ? error.reason : "failed",
        });
        throw error;
      }
    },
  };
}
