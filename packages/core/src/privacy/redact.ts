import { UuidV4 } from "../case/primitives.js";

const REDACTED = "[redacted]" as const;

/**
 * Keys whose string values are structural: enums, statuses, sources, language tags, provider names and staff
 * identifiers. Each one is an allow-list entry. Any string under a key outside this list, and any ID key whose value
 * is not a UUID v4, is replaced with `[redacted]`.
 */
const STRUCTURAL_STRING_KEYS: ReadonlySet<string> = new Set([
  // Enums and states
  "kind",
  "tier",
  "dir",
  "action",
  "stage",
  "state",
  "status",
  "source",
  "draftLabel",
  "actorType",
  "reviewStatus",
  "clinicianStatus",
  "redFlagState",
  "translationStatus",
  "transcriptStatus",
  "capabilityAtCapture",
  "instructionReview",
  "review",
  "dialTarget",
  // Language and script tags
  "language",
  "languageDetected",
  "languagesSpoken",
  "patientLanguage",
  "originalLanguage",
  "scriptsObserved",
  "script",
  "iso6393",
  "bcp47",
  // Provider names and staff identifiers
  "provider",
  "model",
  "clinicianId",
  "actorId",
]);

/** Suffixes for structural timestamps, such as `createdAtISO`. */
const ISO_TIMESTAMP_SUFFIX = "ISO";

/**
 * Keys that name a fact from the controlled vocabulary, such as `dose` or `symptom`. Their value is kept only when it
 * has the shape of a field name (lower-case words joined by underscores). Any other text under these keys is redacted.
 */
const CONTROLLED_NAME_KEYS: ReadonlySet<string> = new Set(["key", "factKey"]);
const FIELD_NAME_VALUE = /^[a-z][a-z0-9_]{0,39}$/;

/** True when a key holds an ID. Its value must still be a UUID v4 to be kept. */
function isIdKey(key: string): boolean {
  return key === "id" || key.endsWith("Id") || key.endsWith("ID");
}

/**
 * True when string values under this key are kept without a value check, or are kept after the field-name check.
 * Keys are checked by name alone, so a caller cannot make an unlisted field pass by choosing a value shape.
 */
export function isStructuralKey(key: string): boolean {
  return STRUCTURAL_STRING_KEYS.has(key) || CONTROLLED_NAME_KEYS.has(key) || key.endsWith(ISO_TIMESTAMP_SUFFIX);
}

function keepString(value: string, key: string | undefined): boolean {
  if (key === undefined) {
    return false;
  }
  if (CONTROLLED_NAME_KEYS.has(key)) {
    return FIELD_NAME_VALUE.test(value);
  }
  if (isStructuralKey(key)) {
    return true;
  }
  return isIdKey(key) && UuidV4.safeParse(value).success;
}

function redactValue(value: unknown, key: string | undefined): unknown {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    return keepString(value, key) ? value : REDACTED;
  }
  if (typeof value !== "object" || value === null) {
    // Numbers, booleans and null carry no text, so they pass through.
    return value;
  }
  if (Array.isArray(value)) {
    // Array items inherit the key of the array, so `languagesSpoken: ["hi"]` keeps its tags.
    return value.map((item) => redactValue(item, key));
  }
  return Object.fromEntries(
    Object.entries(value).map(([entryKey, entryValue]) => [entryKey, redactValue(entryValue, entryKey)]),
  );
}

/**
 * Returns a deep copy of a value in which every string is replaced by `[redacted]`, except strings under structural
 * keys (enums, statuses, sources, language tags, timestamps) and UUID v4 values under ID keys. Numbers, booleans and
 * null are kept. The input is never changed. Use the result for logs, analytics and error reports.
 */
export function redact<T>(value: T): T {
  return redactValue(value, undefined) as T;
}
