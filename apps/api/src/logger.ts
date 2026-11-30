import { createPrivacySafeLogger, type PrivacySafeEvent } from "@sancho/core";

/** API compatibility name for the shared privacy-safe event contract. */
export type LogLine = PrivacySafeEvent;

const SHARED_KEYS: readonly (keyof PrivacySafeEvent)[] = [
  "route", "status", "durationMs", "provider", "model", "language", "consentFlags", "queueOutcome", "appVersion", "errorClass",
];

/**
 * API logger adapter. It projects an object onto the shared allowlist, then lets the shared logger reject malformed
 * values and serialize the event. Request bodies, headers and case content never enter the shared logger.
 */
export function createLogger(sink: (line: string) => void): { log(entry: LogLine): void } {
  const logger = createPrivacySafeLogger(sink);
  return {
    log(entry): void {
      const safe = Object.fromEntries(
        SHARED_KEYS.filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]]),
      ) as LogLine;
      logger.log(safe);
    },
  };
}
