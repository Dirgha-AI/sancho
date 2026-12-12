import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { TenantRole } from "@sancho/core";
import { ApiError } from "../errors.js";

export interface JwtVerificationOptions {
  readonly secret: string;
  readonly issuer: string;
  readonly now?: () => number;
}

export interface TestJwtOptions {
  readonly secret: string;
  readonly issuer?: string;
  readonly organizationId?: string;
  readonly subjectId?: string;
  readonly roles?: readonly TenantRole[];
  readonly expiresAt?: number;
  readonly claims?: Readonly<Record<string, unknown>>;
}

/**
 * Internal split of the one generic 401 (E5 design §1.1): the response body stays
 * `unauthenticated` for every reason, but the thrown error carries a reason code so the
 * tenant middleware can audit `authn_failed` with exactly one boolean true. The reason is
 * derived only from verification steps, never from token contents, and is never serialized
 * into the response (`errorBody` reads only `code`/`fields`).
 */
export type AuthFailureReason = "expired" | "bad_signature" | "wrong_issuer" | "malformed";

export class UnauthenticatedError extends ApiError {
  readonly reason: AuthFailureReason;

  constructor(reason: AuthFailureReason) {
    super("unauthenticated");
    this.name = "UnauthenticatedError";
    this.reason = reason;
  }
}

function unauthenticated(reason: AuthFailureReason = "malformed"): UnauthenticatedError {
  return new UnauthenticatedError(reason);
}

function decodeSegment(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw unauthenticated();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw unauthenticated();
  return bytes;
}

function parseObject(bytes: Buffer): Record<string, unknown> {
  try {
    const value = JSON.parse(bytes.toString("utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw unauthenticated();
    return value as Record<string, unknown>;
  } catch {
    throw unauthenticated();
  }
}

/** Verifies an HS256 bearer token without retaining or logging its claims. */
export function verifyBearerJwt(c: Context, options: JwtVerificationOptions): Record<string, unknown> {
  const authorization = c.req.header("Authorization")?.trim() ?? "";
  const parts = authorization.split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== "bearer" || options.secret.trim().length === 0) {
    throw unauthenticated();
  }
  const encodedHeader = parts[1] ?? "";
  const segments = encodedHeader.split(".");
  if (segments.length !== 3) throw unauthenticated();
  const [headerSegment, payloadSegment, signatureSegment] = segments;
  if (headerSegment === undefined || payloadSegment === undefined || signatureSegment === undefined) {
    throw unauthenticated();
  }
  const header = parseObject(decodeSegment(headerSegment));
  if (header.alg !== "HS256") throw unauthenticated();
  const payload = parseObject(decodeSegment(payloadSegment));
  const now = (options.now ?? (() => Date.now()))();
  const nowSeconds = Math.floor(now / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
    throw unauthenticated("expired");
  }
  if (payload.iss !== options.issuer) throw unauthenticated("wrong_issuer");
  if (
    payload.nbf !== undefined &&
    (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || payload.nbf > nowSeconds)
  ) {
    throw unauthenticated("malformed");
  }
  const suppliedSignature = decodeSegment(signatureSegment);
  const expectedSignature = createHmac("sha256", options.secret)
    .update(`${headerSegment}.${payloadSegment}`)
    .digest();
  if (suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) {
    throw unauthenticated("bad_signature");
  }
  return payload;
}

/** Creates synthetic HS256 tokens for tests only; production callers use their identity provider. */
export function signJwtForTests(options: TestJwtOptions): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: options.issuer ?? "sancho",
      exp: options.expiresAt ?? Math.floor(Date.now() / 1000) + 300,
      sub: options.subjectId ?? "synthetic-subject",
      organizationId: options.organizationId ?? "org-a",
      roles: options.roles ?? ["patient"],
      ...options.claims,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", options.secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}
