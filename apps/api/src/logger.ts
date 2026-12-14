import { createPrivacySafeLogger, type PrivacySafeEvent } from "@sancho/core";
import { currentRequestId } from "./middleware/request-id.js";

/** API compatibility name for the shared privacy-safe event contract. */
export type LogLine = PrivacySafeEvent;

const SHARED_KEYS: readonly (keyof PrivacySafeEvent)[] = [
  "requestId", "route", "status", "durationMs", "provider", "model", "language", "consentFlags", "queueOutcome", "appVersion", "errorClass",
];

/**
 * API logger adapter. It projects an object onto the shared allowlist, then lets the shared logger reject malformed
 * values and serialize the event. Request bodies, headers and case content never enter the shared logger.
 */
export function createLogger(sink: (line: string) => void): { log(entry: LogLine): void } {
  const logger = createPrivacySafeLogger(sink);
  return {
    log(entry): void {
      // X3: an explicit requestId wins; otherwise the id bound by the request-id
      // middleware for this async context propagates into the structured line.
      const withRequestId: LogLine =
        entry.requestId !== undefined ? entry : (currentRequestId() !== undefined ? { ...entry, requestId: currentRequestId() } : entry);
      const safe = Object.fromEntries(
        SHARED_KEYS.filter((key) => withRequestId[key] !== undefined).map((key) => [key, withRequestId[key]]),
      ) as LogLine;
      logger.log(safe);
    },
  };
}
