import {
  ABDM_SANDBOX_DEFAULTS,
  AbdmHttpError,
  AbdmProtocolError,
  AbdmValidationError,
  requireNonBlank,
} from "./abdm-adapter.js";
import { AbdmIdempotencyGuard, abdmFingerprint } from "./idempotency.js";
import { createAbdmLogger, type AbdmLogSink } from "./logging.js";
import type { AbdmAuthorization, AbdmClient } from "./transport.js";

/**
 * M4 (HIP/HIU registry callbacks) over the modeled ABDM envelope.
 *
 * Inbound care-context link callbacks (`link.on-init`, `link.on-confirm`,
 * `link.on-notify`) are freshness-checked, then dispatched exactly once per
 * request id. A replay of the same request returns a duplicate ack without
 * re-running the handler; a reused request id with a different payload is a
 * conflict. Outbound link init carries the modeled envelope and signature.
 */

export type AbdmRegistryCallbackKind = "link.on-init" | "link.on-confirm" | "link.on-notify";

export interface AbdmRegistryCallbackInput {
  readonly kind: AbdmRegistryCallbackKind;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly payload: unknown;
}

export interface AbdmRegistryCallbackResult {
  readonly requestId: string;
  readonly kind: AbdmRegistryCallbackKind;
  readonly outcome: "processed" | "duplicate";
}

export interface AbdmCareContext {
  readonly reference: string;
  readonly display?: string;
}

export interface AbdmLinkCareContextsInput {
  readonly patientReference: string;
  readonly careContexts: readonly AbdmCareContext[];
  readonly idempotencyKey?: string;
}

export interface AbdmRegistryCallbacksOptions {
  readonly client: AbdmClient;
  readonly idempotency?: AbdmIdempotencyGuard;
  readonly handlers?: Partial<Record<AbdmRegistryCallbackKind, (payload: unknown) => void>>;
  readonly log?: AbdmLogSink;
  readonly gatewayUrl?: string;
  readonly authorization?: AbdmAuthorization;
}

export interface AbdmRegistryCallbacks {
  handle(callback: AbdmRegistryCallbackInput): Promise<AbdmRegistryCallbackResult>;
  linkCareContexts(input: AbdmLinkCareContextsInput): Promise<{ readonly linkRefNumber: string; readonly replayed: boolean }>;
}

function recordString(body: unknown, key: string): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function createRegistryCallbacks(options: AbdmRegistryCallbacksOptions): AbdmRegistryCallbacks {
  const idempotency = options.idempotency ?? new AbdmIdempotencyGuard();
  const log = createAbdmLogger(options.log);
  const gatewayUrl = (options.gatewayUrl ?? ABDM_SANDBOX_DEFAULTS.gatewayUrl).replace(/\/+$/, "");

  return {
    async handle(callback) {
      const inbound = options.client.verifyInbound(callback.headers);
      const key = `registry-callback:${callback.kind}:${inbound.requestId}`;
      const fingerprint = abdmFingerprint(callback.payload);
      const outcome = await idempotency.run(key, fingerprint, () => {
        options.handlers?.[callback.kind]?.(callback.payload);
        log({ operation: "registry_callback", outcome: "ok", reason: callback.kind });
        return { requestId: inbound.requestId, kind: callback.kind };
      });
      return { ...outcome.value, outcome: outcome.replayed ? "duplicate" : "processed" };
    },

    async linkCareContexts(input) {
      const patientReference = requireNonBlank(input.patientReference, "patientReference");
      if (input.careContexts.length === 0) throw new AbdmValidationError("careContexts");
      const careContexts = input.careContexts.map((context) => ({
        reference: requireNonBlank(context.reference, "careContexts"),
        ...(context.display !== undefined ? { display: requireNonBlank(context.display, "careContexts") } : {}),
      }));
      const semantic = { patientReference, careContexts };
      const key = input.idempotencyKey ?? `link-init:${abdmFingerprint(semantic)}`;
      const outcome = await idempotency.run(key, abdmFingerprint(semantic), async () => {
        const envelope = options.client.envelope();
        const response = await options.client.request({
          method: "POST",
          url: `${gatewayUrl}/v3/links/link/init`,
          requestId: envelope.requestId,
          timestamp: envelope.timestamp,
          body: {
            requestId: envelope.requestId,
            timestamp: envelope.timestamp,
            link: { patient: { id: patientReference }, careContexts },
          },
          ...(options.authorization !== undefined ? { authorization: await options.authorization() } : {}),
        });
        if (response.status < 200 || response.status >= 300) {
          throw new AbdmHttpError(response.status, "link_init");
        }
        const linkRefNumber = recordString(response.body, "linkRefNumber");
        if (linkRefNumber === undefined) throw new AbdmProtocolError("link_init_missing_reference");
        log({ operation: "link_init", outcome: "ok" });
        return { linkRefNumber };
      });
      return { ...outcome.value, replayed: outcome.replayed };
    },
  };
}
