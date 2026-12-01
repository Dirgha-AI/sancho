/**
 * Canonical JSON: the one serialisation a signature covers.
 *
 * Object keys are sorted and `undefined` properties are dropped, so two callers
 * that build the same value produce the same bytes regardless of insertion order.
 * Both the signer and the verifier must hash this exact string; changing it is a
 * breaking change to every stored receipt.
 */

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortValue(value: unknown): JsonValue {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item));
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, JsonValue> = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item !== undefined) {
        sorted[key] = sortValue(item);
      }
    }
    return sorted;
  }
  return value as JsonValue;
}

export function canonicalise(value: unknown): string {
  return JSON.stringify(sortValue(value));
}
