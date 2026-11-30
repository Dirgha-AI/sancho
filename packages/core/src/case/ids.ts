/**
 * Creates a random RFC 4122 version 4 UUID from `crypto.getRandomValues`. That call is available in every
 * supported browser, including non-secure contexts where `crypto.randomUUID` is missing. Throws only when the
 * platform has no secure random source.
 */
export function createUuidV4(): string {
  const source = globalThis.crypto;
  if (source === undefined || typeof source.getRandomValues !== "function") {
    throw new Error("Secure random source unavailable");
  }
  const bytes = new Uint8Array(16);
  source.getRandomValues(bytes);
  const version = bytes[6] ?? 0;
  const variant = bytes[8] ?? 0;
  bytes[6] = (version & 0x0f) | 0x40;
  bytes[8] = (variant & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

export function createCaseId(): string {
  return createUuidV4();
}

export function createConsentId(): string {
  return createUuidV4();
}

export function createAuditId(): string {
  return createUuidV4();
}
