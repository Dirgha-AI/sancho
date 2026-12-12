import type { BreakGlassResult } from "./types.js";

/**
 * Validates a break-glass claim. Only the boolean `true` with a non-empty reason grants temporary
 * read-only access. The string `"true"`, the number `1`, an object, `null` and any other truthy
 * value are denied, because a value that merely coerces to true is not an approved escalation.
 *
 * The reason text is checked for shape only. It may contain health data, so callers must treat it
 * as sensitive free text and never send it through the privacy-safe logger.
 */
export function assertBreakGlass(value: unknown, reason: unknown): BreakGlassResult {
  if (value !== true) {
    return { ok: false, code: "break_glass_invalid" };
  }
  if (typeof reason !== "string" || reason.trim().length === 0) {
    return { ok: false, code: "break_glass_invalid" };
  }
  return { ok: true, access: "read_only", temporary: true };
}
