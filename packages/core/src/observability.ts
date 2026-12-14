import { z } from "zod";

/** Values emitted by privacy-safe operational telemetry. No request or case content belongs here. */
const SAFE_TOKEN = /^[A-Za-z0-9._:/-]{1,120}$/;
const ROUTE_TEMPLATE = /^\/v1(?:\/[a-z]+|\/:id)*$/;
const LANGUAGE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;
const APP_VERSION = /^[A-Za-z0-9._+-]{1,64}$/;
const SECRET_OR_IDENTIFIER = /(https?:\/\/|Bearer\s+|api[_-]?key|secret|token|password|authorization|-----BEGIN|sk-[A-Za-z0-9]|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})/i;

const safeToken = z.string().min(1).max(120).regex(SAFE_TOKEN).refine((value) => !SECRET_OR_IDENTIFIER.test(value), {
  message: "telemetry strings cannot contain secrets, URLs, or identifiers",
});

/**
 * Correlation id for one request (X3). A generated UUID is a correlation token, not a
 * patient/case identifier, so UUIDs are allowed here even though other telemetry fields
 * reject them; any other value must be a short safe token with no secret markers.
 */
const REQUEST_ID_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const requestId = z
  .string()
  .min(1)
  .max(128)
  .regex(REQUEST_ID_TOKEN, "requestId must be a correlation token")
  .refine(
    (value) => REQUEST_ID_UUID.test(value) || !SECRET_OR_IDENTIFIER.test(value),
    { message: "requestId cannot contain secrets or URLs" },
  );

const route = z.string().regex(ROUTE_TEMPLATE, "route must be a route template");
const language = z.string().regex(LANGUAGE, "language must be a language tag");
const appVersion = z.string().regex(APP_VERSION, "app version must be a compact version");

export const PrivacySafeEventSchema = z.object({
  requestId: requestId.optional(),
  route,
  status: z.number().int().min(100).max(599),
  durationMs: z.number().finite().min(0).max(86_400_000),
  provider: safeToken.optional(),
  model: safeToken.optional(),
  language: language.optional(),
  consentFlags: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/), z.boolean()).optional(),
  queueOutcome: z.enum(["sent", "retry", "rejected"]).optional(),
  appVersion: appVersion.optional(),
  errorClass: z.enum(["none", "client", "rate_limited", "timeout", "provider", "network", "storage", "unknown"]).optional(),
}).strict();

export type PrivacySafeEvent = z.infer<typeof PrivacySafeEventSchema>;
export type PrivacySafeSink = (line: string) => void;

/**
 * Validates and serializes one operational event. Invalid or expanded payloads throw before reaching the sink.
 * Production sink wiring is intentionally supplied by the host application, not this package.
 */
export function createPrivacySafeLogger(sink: PrivacySafeSink): { log(event: PrivacySafeEvent): void } {
  return {
    log(event): void {
      const parsed = PrivacySafeEventSchema.parse(event);
      sink(JSON.stringify(parsed));
    },
  };
}
