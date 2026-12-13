/**
 * Pure security-header builder (CSP policies + header maps) shared by the
 * API middleware, the Vite dev/preview server, and tests — extracted to
 * core (step 16 gate fix) so web code imports it through the public
 * `@sancho/core` surface instead of reaching into apps/api. No I/O, no
 * framework types: identical inputs always produce identical headers.
 */

export type CspMode = "enforce" | "report-only";
export type SecurityHeaderKind = "api" | "app";

export interface SecurityHeadersOptions {
  readonly mode?: CspMode;
  /** Bare IdP origin (https, or http on loopback) allowed in connect-src. Never a wildcard. */
  readonly idpOrigin?: string;
  /** Extra bare connect-src origins, e.g. the loopback API origin in split-origin dev. */
  readonly apiOrigins?: readonly string[];
  /** Bare ws/wss voice origin. Only set when the voice lane is enabled. */
  readonly voiceWsOrigin?: string;
  /** Put the IdP origin in frame-src for silent renew. Requires idpOrigin. */
  readonly silentRenew?: boolean;
  /**
   * Send HSTS and (in enforce mode only) upgrade-insecure-requests. Only true
   * when actually deployed over https. upgrade-insecure-requests is ignored
   * in a report-only policy, so it is never emitted in report-only mode.
   */
  readonly deployedHttps?: boolean;
}

const HSTS = "max-age=31536000; includeSubDomains";

export function cspHeaderName(mode: CspMode): string {
  return mode === "report-only" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

function bareOrigin(value: string, label: string, protocols: readonly string[]): string {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be a bare origin`);
  }
  if (url.origin !== trimmed || !protocols.includes(url.protocol) || url.username.length > 0 || url.password.length > 0) {
    throw new Error(`${label} must be a bare origin`);
  }
  return trimmed;
}

function secureHttpOrigin(value: string, label: string): string {
  const origin = bareOrigin(value, label, ["http:", "https:"]);
  const url = new URL(origin);
  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    throw new Error(`${label} must use https (http is loopback-only)`);
  }
  return origin;
}

function voiceOrigin(value: string): string {
  const origin = bareOrigin(value, "voiceWsOrigin", ["ws:", "wss:"]);
  const url = new URL(origin);
  if (url.protocol === "ws:" && !isLoopbackHostname(url.hostname)) {
    throw new Error("voiceWsOrigin must use wss (ws is loopback-only)");
  }
  return origin;
}

function appConnectSrc(opts: SecurityHeadersOptions): string {
  const origins: string[] = [];
  for (const value of opts.apiOrigins ?? []) {
    const origin = secureHttpOrigin(value, "apiOrigins");
    if (!origins.includes(origin)) origins.push(origin);
  }
  if (opts.idpOrigin !== undefined) {
    const origin = secureHttpOrigin(opts.idpOrigin, "idpOrigin");
    if (!origins.includes(origin)) origins.push(origin);
  }
  if (opts.voiceWsOrigin !== undefined) {
    const origin = voiceOrigin(opts.voiceWsOrigin);
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins.length === 0 ? "'self'" : `'self' ${origins.join(" ")}`;
}

export function buildContentSecurityPolicy(kind: SecurityHeaderKind, opts: SecurityHeadersOptions = {}): string {
  if (kind === "api") {
    return "default-src 'none'; sandbox";
  }
  if (opts.silentRenew === true && opts.idpOrigin === undefined) {
    throw new Error("idpOrigin is required when silentRenew is enabled");
  }
  const frameSrc =
    opts.silentRenew === true ? secureHttpOrigin(opts.idpOrigin as string, "idpOrigin") : "'none'";
  const directives = [
    "default-src 'none'",
    "script-src 'self'",
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "media-src 'self' blob:",
    `connect-src ${appConnectSrc(opts)}`,
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `frame-src ${frameSrc}`,
  ];
  // upgrade-insecure-requests is ignored inside a report-only policy (and
  // warns in the console), so emit it only when the policy is enforced.
  // Mode defaults to enforce, matching securityHeadersFor.
  if (opts.deployedHttps === true && (opts.mode ?? "enforce") === "enforce") {
    directives.push("upgrade-insecure-requests");
  }
  return directives.join("; ");
}

export function securityHeadersFor(
  kind: SecurityHeaderKind,
  opts: SecurityHeadersOptions = {},
): Record<string, string> {
  const mode = opts.mode ?? "enforce";
  const csp = buildContentSecurityPolicy(kind, opts);
  if (kind === "api") {
    const headers: Record<string, string> = {
      [cspHeaderName(mode)]: csp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=()",
      "Cache-Control": "no-store",
    };
    if (opts.deployedHttps === true) headers["Strict-Transport-Security"] = HSTS;
    return headers;
  }
  const headers: Record<string, string> = {
    [cspHeaderName(mode)]: csp,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(self), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "no-cache",
  };
  if (opts.deployedHttps === true) headers["Strict-Transport-Security"] = HSTS;
  return headers;
}
