/**
 * Privacy-safe logging for the ABDM adapter.
 *
 * ABDM payloads carry patient identifiers, ABHA numbers, mobile numbers and
 * health records. Adapter log events therefore have a closed shape: an
 * operation token, an outcome, and optional numeric status / count / reason
 * enum. Anything that does not match the token allowlist is dropped, never
 * stringified. Errors are summarized the same way.
 */

export type AbdmLogOutcome = "ok" | "error" | "denied" | "duplicate";

export interface AbdmLogEvent {
  readonly operation: string;
  readonly outcome: AbdmLogOutcome;
  readonly status?: number;
  readonly reason?: string;
  readonly count?: number;
}

export type AbdmLogSink = (event: AbdmLogEvent) => void;

const OUTCOMES: ReadonlySet<string> = new Set(["ok", "error", "denied", "duplicate"]);
const SAFE_TOKEN = /^[a-z][a-z0-9_.-]{0,63}$/;

/** Returns a copy containing only allowlisted fields, or undefined when a field is unsafe. */
export function sanitizeAbdmLogEvent(event: AbdmLogEvent): AbdmLogEvent | undefined {
  if (!SAFE_TOKEN.test(event.operation)) return undefined;
  if (!OUTCOMES.has(event.outcome)) return undefined;
  if (event.reason !== undefined && !SAFE_TOKEN.test(event.reason)) return undefined;
  if (event.status !== undefined && (!Number.isInteger(event.status) || event.status < 100 || event.status > 599)) {
    return undefined;
  }
  if (event.count !== undefined && (!Number.isInteger(event.count) || event.count < 0)) return undefined;
  return {
    operation: event.operation,
    outcome: event.outcome,
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.reason !== undefined ? { reason: event.reason } : {}),
    ...(event.count !== undefined ? { count: event.count } : {}),
  };
}

/** Builds the adapter logger. Without a sink it is a no-op. */
export function createAbdmLogger(sink?: AbdmLogSink): (event: AbdmLogEvent) => void {
  return (event) => {
    if (sink === undefined) return;
    const safe = sanitizeAbdmLogEvent(event);
    if (safe !== undefined) sink(safe);
  };
}

export interface AbdmErrorSummary {
  readonly code: string;
  readonly operation?: string;
  readonly status?: number;
  readonly reason?: string;
}

function token(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_TOKEN.test(value) ? value : undefined;
}

/**
 * Maps any thrown value to the safe fields carried by adapter errors. It reads
 * properties by shape instead of importing every error class, so it cannot
 * echo a message or a payload.
 */
export function summarizeAbdmError(error: unknown): AbdmErrorSummary {
  const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const code = token(record.code) ?? "abdm_unknown_error";
  const operation = token(record.operation);
  const reason = token(record.reason);
  const status =
    typeof record.status === "number" && Number.isInteger(record.status) ? record.status : undefined;
  return {
    code,
    ...(operation !== undefined ? { operation } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
}
