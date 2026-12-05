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

function unauthenticated(): ApiError {
  return new ApiError("unauthenticated");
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
    throw unauthenticated();
  }
  if (payload.iss !== options.issuer) throw unauthenticated();
  if (
    payload.nbf !== undefined &&
    (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || payload.nbf > nowSeconds)
  ) {
    throw unauthenticated();
  }
  const suppliedSignature = decodeSegment(signatureSegment);
  const expectedSignature = createHmac("sha256", options.secret)
    .update(`${headerSegment}.${payloadSegment}`)
    .digest();
  if (suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) {
    throw unauthenticated();
  }
  return payload;
}

export interface JwtSignOptions {
  readonly secret: string;
  readonly issuer: string;
  readonly subjectId: string;
  readonly organizationId: string;
  readonly roles: readonly TenantRole[];
  /** Absolute expiry in seconds since the Unix epoch. Defaults to five minutes from now. */
  readonly expiresAtSeconds?: number;
  readonly claims?: Readonly<Record<string, unknown>>;
}

/** Signs an HS256 bearer token. The clinic box uses this for its local clinician sessions. */
export function signJwt(options: JwtSignOptions): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: options.issuer,
      exp: options.expiresAtSeconds ?? Math.floor(Date.now() / 1000) + 300,
      sub: options.subjectId,
      organizationId: options.organizationId,
      roles: options.roles,
      ...options.claims,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", options.secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/** Creates synthetic HS256 tokens for tests only; production callers use their identity provider. */
export function signJwtForTests(options: TestJwtOptions): string {
  return signJwt({
    secret: options.secret,
    issuer: options.issuer ?? "sancho",
    subjectId: options.subjectId ?? "synthetic-subject",
    organizationId: options.organizationId ?? "org-a",
    roles: options.roles ?? ["patient"],
    expiresAtSeconds: options.expiresAt,
    claims: options.claims,
  });
}
