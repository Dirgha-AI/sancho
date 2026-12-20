import {
  ABDM_SANDBOX_DEFAULTS,
  AbdmHttpError,
  AbdmProtocolError,
  AbdmValidationError,
  requireNonBlank,
} from "./abdm-adapter.js";
import type { AbdmConsentLedger } from "./consent.js";
import { canonicalJson, sha256Hex } from "./digest.js";
import { AbdmIdempotencyGuard, abdmFingerprint } from "./idempotency.js";
import { createAbdmLogger, type AbdmLogSink } from "./logging.js";
import type { AbdmAuthorization, AbdmClient } from "./transport.js";

/**
 * M3 (data transfer) over the modeled ABDM envelope: health-information
 * request init (after the consent gate), inbound data push with per-entry
 * checksum verification, transaction replay protection, and assembly into a
 * FHIR collection Bundle.
 *
 * Entries are held in memory only for this adapter. Health content never
 * appears in an error message or a log event: failures carry a reason enum.
 */

export interface AbdmKeyMaterial {
  readonly cryptoAlg: string;
  readonly curve: string;
  readonly publicKey: string;
  readonly nonce: string;
}

export interface AbdmHealthInformationRequestInput {
  readonly consentId: string;
  readonly dataPushUrl: string;
  readonly purpose?: string;
  readonly hiType?: string;
  readonly keyMaterial?: AbdmKeyMaterial;
  readonly idempotencyKey?: string;
}

export interface AbdmHealthInformationRequestResult {
  readonly transactionId: string;
  readonly replayed: boolean;
}

export interface AbdmDataPushEntry {
  /** Opaque care-context reference assigned by the HIP. */
  readonly careContextReference: string;
  /** Base64 of the pushed entry (a FHIR resource, JSON-encoded). */
  readonly content: string;
  /** Lowercase hex SHA-256 of the decoded bytes. */
  readonly checksum: string;
  readonly media?: string;
}

export interface AbdmDataPushInput {
  readonly transactionId: string;
  readonly entries: readonly AbdmDataPushEntry[];
}

export interface AbdmDataPushResult {
  readonly transactionId: string;
  /** New care contexts stored by this call (0 on a replay). */
  readonly accepted: number;
  readonly duplicate: boolean;
  readonly stored: number;
}

export interface AbdmFhirCollectionBundle {
  readonly resourceType: "Bundle";
  readonly type: "collection";
  readonly timestamp: string;
  readonly entry: readonly { readonly resource: unknown }[];
}

export type AbdmDataIntegrityReason =
  | "checksum_mismatch"
  | "empty_content"
  | "entry_not_fhir"
  | "unknown_transaction"
  | "empty_bundle";

export class AbdmDataTransferIntegrityError extends Error {
  readonly code = "abdm_data_integrity_failed" as const;
  constructor(readonly reason: AbdmDataIntegrityReason) {
    super(`ABDM data transfer rejected (${reason})`);
    this.name = "AbdmDataTransferIntegrityError";
  }
}

export type AbdmDataConflictReason = "transaction_payload_changed" | "care_context_payload_changed";

export class AbdmDataTransferConflictError extends Error {
  readonly code = "abdm_data_conflict" as const;
  constructor(readonly reason: AbdmDataConflictReason) {
    super(`ABDM data transfer conflict (${reason})`);
    this.name = "AbdmDataTransferConflictError";
  }
}

export interface AbdmDataTransferServiceOptions {
  readonly client: AbdmClient;
  readonly ledger: AbdmConsentLedger;
  readonly idempotency?: AbdmIdempotencyGuard;
  readonly log?: AbdmLogSink;
  readonly now?: () => Date;
  readonly gatewayUrl?: string;
  readonly authorization?: AbdmAuthorization;
}

export interface AbdmDataTransferService {
  requestHealthInformation(input: AbdmHealthInformationRequestInput): Promise<AbdmHealthInformationRequestResult>;
  receiveDataPush(input: AbdmDataPushInput): Promise<AbdmDataPushResult>;
  assembleBundle(transactionId: string): AbdmFhirCollectionBundle;
}

interface StoredTransaction {
  readonly digest: string;
  readonly entries: Map<string, { readonly checksum: string; readonly resource: unknown }>;
}

function recordString(body: unknown, key: string): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseFhirResource(bytes: Buffer): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    throw new AbdmDataTransferIntegrityError("entry_not_fhir");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AbdmDataTransferIntegrityError("entry_not_fhir");
  }
  const resourceType = (parsed as Record<string, unknown>).resourceType;
  if (typeof resourceType !== "string" || resourceType.length === 0) {
    throw new AbdmDataTransferIntegrityError("entry_not_fhir");
  }
  return parsed;
}

function pushDigest(entries: readonly { readonly careContextReference: string; readonly checksum: string }[]): string {
  const normalized = entries
    .map((entry) => [entry.careContextReference, entry.checksum] as const)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return sha256Hex(canonicalJson(normalized));
}

export function createDataTransferService(options: AbdmDataTransferServiceOptions): AbdmDataTransferService {
  const now = options.now ?? (() => new Date());
  const idempotency = options.idempotency ?? new AbdmIdempotencyGuard();
  const log = createAbdmLogger(options.log);
  const gatewayUrl = (options.gatewayUrl ?? ABDM_SANDBOX_DEFAULTS.gatewayUrl).replace(/\/+$/, "");
  const transactions = new Map<string, StoredTransaction>();

  return {
    async requestHealthInformation(input) {
      const consentId = requireNonBlank(input.consentId, "consentId");
      const dataPushUrl = requireNonBlank(input.dataPushUrl, "dataPushUrl");
      const at = now().toISOString();
      // Fail closed before any transport call: denied, expired or revoked consent stops access here.
      options.ledger.requireAccess(consentId, {
        at,
        ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
        ...(input.hiType !== undefined ? { hiType: input.hiType } : {}),
      });
      const envelope = options.client.envelope();
      const hiRequest = {
        consent: { id: consentId },
        dataPushUrl,
        ...(input.keyMaterial !== undefined
          ? {
              keyMaterial: {
                cryptoAlg: requireNonBlank(input.keyMaterial.cryptoAlg, "cryptoAlg"),
                curve: requireNonBlank(input.keyMaterial.curve, "curve"),
                publicKey: requireNonBlank(input.keyMaterial.publicKey, "publicKey"),
                nonce: requireNonBlank(input.keyMaterial.nonce, "nonce"),
              },
            }
          : {}),
      };
      const body = { requestId: envelope.requestId, timestamp: envelope.timestamp, hiRequest };
      const semantic = { consentId, dataPushUrl };
      const key = input.idempotencyKey ?? `health-info-init:${abdmFingerprint(semantic)}`;
      const outcome = await idempotency.run(key, abdmFingerprint(semantic), async () => {
        const response = await options.client.request({
          method: "POST",
          url: `${gatewayUrl}/v3/health-information/request/init`,
          body,
          requestId: envelope.requestId,
          timestamp: envelope.timestamp,
          ...(options.authorization !== undefined ? { authorization: await options.authorization() } : {}),
        });
        if (response.status < 200 || response.status >= 300) {
          throw new AbdmHttpError(response.status, "health_information_request_init");
        }
        const transactionId = recordString(response.body, "transactionId");
        if (transactionId === undefined) throw new AbdmProtocolError("health_information_missing_transaction_id");
        log({ operation: "health_information_request_init", outcome: "ok" });
        return { transactionId };
      });
      return { ...outcome.value, replayed: outcome.replayed };
    },

    async receiveDataPush(input) {
      const transactionId = requireNonBlank(input.transactionId, "transactionId");
      if (input.entries.length === 0) throw new AbdmValidationError("entries");
      try {
        // Validate every entry before storing anything, so a partly bad push stores nothing.
        const validated: { careContextReference: string; checksum: string; resource: unknown }[] = [];
        for (const entry of input.entries) {
          const careContextReference = requireNonBlank(entry.careContextReference, "careContextReference");
          const checksum = requireNonBlank(entry.checksum, "checksum").toLowerCase();
          const content = requireNonBlank(entry.content, "content");
          const bytes = Buffer.from(content, "base64");
          if (bytes.length === 0) throw new AbdmDataTransferIntegrityError("empty_content");
          if (sha256Hex(bytes) !== checksum) throw new AbdmDataTransferIntegrityError("checksum_mismatch");
          validated.push({ careContextReference, checksum, resource: parseFhirResource(bytes) });
        }

        const incomingDigest = pushDigest(validated);
        const existing = transactions.get(transactionId);
        if (existing !== undefined) {
          if (existing.digest !== incomingDigest) {
            throw new AbdmDataTransferConflictError("transaction_payload_changed");
          }
          log({ operation: "data_push", outcome: "duplicate", count: existing.entries.size });
          return { transactionId, accepted: 0, duplicate: true, stored: existing.entries.size };
        }

        const entries = new Map<string, { readonly checksum: string; readonly resource: unknown }>();
        for (const entry of validated) {
          const prior = entries.get(entry.careContextReference);
          if (prior !== undefined) {
            if (prior.checksum !== entry.checksum) {
              throw new AbdmDataTransferConflictError("care_context_payload_changed");
            }
            continue;
          }
          entries.set(entry.careContextReference, { checksum: entry.checksum, resource: entry.resource });
        }

        transactions.set(transactionId, { digest: incomingDigest, entries });
        log({ operation: "data_push", outcome: "ok", count: entries.size });
        return { transactionId, accepted: entries.size, duplicate: false, stored: entries.size };
      } catch (error) {
        log({
          operation: "data_push",
          outcome: "error",
          reason:
            error instanceof AbdmDataTransferIntegrityError || error instanceof AbdmDataTransferConflictError
              ? error.reason
              : "failed",
        });
        throw error;
      }
    },

    assembleBundle(transactionId) {
      const transaction = transactions.get(requireNonBlank(transactionId, "transactionId"));
      if (transaction === undefined) throw new AbdmDataTransferIntegrityError("unknown_transaction");
      const references = [...transaction.entries.keys()].sort();
      const entry: { resource: unknown }[] = [];
      for (const reference of references) {
        const stored = transaction.entries.get(reference);
        if (stored !== undefined) entry.push({ resource: stored.resource });
      }
      if (entry.length === 0) throw new AbdmDataTransferIntegrityError("empty_bundle");
      log({ operation: "bundle_assemble", outcome: "ok", count: entry.length });
      return { resourceType: "Bundle", type: "collection", timestamp: now().toISOString(), entry };
    },
  };
}
