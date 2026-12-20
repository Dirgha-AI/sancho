import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** RFC 4648 base32 (no padding), the encoding authenticator apps consume. */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string): Buffer {
  const normalized = input.trim().replace(/=+$/u, "").toUpperCase();
  if (normalized.length === 0 || !/^[A-Z2-7]+$/.test(normalized)) throw new Error("invalid base32");
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of normalized) {
    const index = ALPHABET_INDEX(char);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

function ALPHABET_INDEX(char: string): number {
  const index = ALPHABET.indexOf(char);
  if (index < 0) throw new Error("invalid base32");
  return index;
}

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;

/** RFC 6238 HMAC-SHA1 TOTP over a raw counter. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function totpCounter(nowMs: number, periodSeconds = TOTP_PERIOD_SECONDS): number {
  return Math.floor(nowMs / 1000 / periodSeconds);
}

export function generateTotp(secretBase32: string, nowMs: number, periodSeconds = TOTP_PERIOD_SECONDS): string {
  return hotp(base32Decode(secretBase32), totpCounter(nowMs, periodSeconds));
}

export interface TotpVerifyResult {
  readonly valid: boolean;
  /** Matched time counter, used for replay prevention. Undefined when invalid. */
  readonly counter?: number;
}

/**
 * Verifies a 6-digit TOTP within ±1 step. Comparison is constant time.
 * Replay prevention is the caller's responsibility (compare `counter` with the last used counter).
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  nowMs: number,
  options: { readonly periodSeconds?: number; readonly window?: number } = {},
): TotpVerifyResult {
  if (!/^\d{6}$/.test(code)) return { valid: false };
  let secret: Buffer;
  try {
    secret = base32Decode(secretBase32);
  } catch {
    return { valid: false };
  }
  const period = options.periodSeconds ?? TOTP_PERIOD_SECONDS;
  const window = options.window ?? TOTP_WINDOW;
  const current = totpCounter(nowMs, period);
  const supplied = Buffer.from(code, "utf8");
  let matched: number | undefined;
  for (let delta = -window; delta <= window; delta += 1) {
    const counter = current + delta;
    if (counter < 0) continue;
    const expected = Buffer.from(hotp(secret, counter), "utf8");
    if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) {
      matched = counter;
      break;
    }
  }
  return matched === undefined ? { valid: false } : { valid: true, counter: matched };
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}
