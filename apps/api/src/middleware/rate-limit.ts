import type { Context } from "hono";

export const PROVIDER_CALLS_PER_MINUTE = 60;
/** Hard cap on distinct client keys tracked by one limiter (W6). */
export const RATE_LIMIT_MAX_KEYS = 10_000;
const WINDOW_MS = 60_000;

/** A sliding-window limiter keyed by a resolved client key; true when the call is allowed. */
export type RateLimiter = (clientKey: string) => boolean;

/**
 * Creates a sliding-window limiter. The returned function takes a client key and returns true when the call is
 * allowed. A refused call does not extend the window.
 *
 * The tracked-key map is capped at `maxKeys` (default {@link RATE_LIMIT_MAX_KEYS}): once full, the
 * least-recently-seen key is evicted to make room, so an attacker spraying fresh keys cannot grow the map
 * without bound. Eviction forgets the evicted key's window (its next call starts a fresh window).
 */
export function createRateLimiter(
  perMinute: number = PROVIDER_CALLS_PER_MINUTE,
  now: () => number = Date.now,
  maxKeys: number = RATE_LIMIT_MAX_KEYS,
): RateLimiter {
  const cap = Number.isFinite(maxKeys) && maxKeys >= 1 ? Math.floor(maxKeys) : RATE_LIMIT_MAX_KEYS;
  const hits = new Map<string, number[]>();
  return (clientKey: string): boolean => {
    const current = now();
    const recent = (hits.get(clientKey) ?? []).filter((time) => current - time < WINDOW_MS);
    const allowed = recent.length < perMinute;
    if (allowed) {
      recent.push(current);
    }
    // Refresh recency (delete + set moves the key to the newest end of the map), then evict
    // least-recently-seen keys until the cap holds. A refused call does not extend its window,
    // but it does count as activity for eviction order.
    hits.delete(clientKey);
    hits.set(clientKey, recent);
    while (hits.size > cap) {
      const oldest = hits.keys().next().value;
      if (oldest === undefined) break;
      hits.delete(oldest);
    }
    return allowed;
  };
}

/**
 * Parses a `TRUST_PROXY` value (W6): only an explicit, trimmed, case-insensitive "true" (or the
 * boolean true) trusts a forwarded-for chain. Everything else — unset, blank, "false", or any other
 * value — is false (fail safe: never trust a proxy header the operator did not ask for). Server
 * config (`loadConfig`) additionally refuses non-"true"/"false" values at boot.
 */
export function parseTrustProxy(value: string | boolean | undefined): boolean {
  if (typeof value === "boolean") return value;
  return (value ?? "").trim().toLowerCase() === "true";
}

/**
 * Whether an address is a loopback address: `localhost`, `::1`, the whole `127.0.0.0/8` range, and
 * IPv4-mapped forms (`::ffff:127.x.x.x`, `[::1]`). Only a loopback socket peer can be the trusted
 * reverse proxy (in production, Caddy on the same host forwarding to `127.0.0.1:4000`).
 */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) return false;
  const normalised = address.trim().toLowerCase();
  if (normalised === "localhost" || normalised === "::1" || normalised === "[::1]") return true;
  const ipv4 = normalised.startsWith("::ffff:") ? normalised.slice("::ffff:".length) : normalised;
  const octets = ipv4.split(".");
  if (octets.length !== 4 || octets[0] !== "127") return false;
  return octets.every((octet) => /^[0-9]{1,3}$/.test(octet) && Number(octet) <= 255);
}

/**
 * Resolves the rate-limit key for one request (W6).
 *
 * `X-Forwarded-For` is honoured — its first non-blank entry is the client key — only when both
 * conditions hold: proxy trust was explicitly enabled (`TRUST_PROXY=true`, see {@link parseTrustProxy})
 * AND the socket peer is loopback (see {@link isLoopbackAddress}), i.e. the header arrived through
 * the trusted local reverse proxy. In every other case a caller-supplied forwarded header is ignored
 * (spoof-proof) and the socket peer address is the key. Without a socket address (in-process tests),
 * the shared `"unknown"` key is used — a missing socket is never treated as a trusted proxy.
 */
export function resolveClientKey(args: {
  readonly remoteAddress?: string;
  readonly forwardedFor?: string;
  readonly trustProxy?: boolean;
}): string {
  const remote = args.remoteAddress?.trim() ? args.remoteAddress : undefined;
  if (args.trustProxy === true && remote !== undefined && isLoopbackAddress(remote)) {
    const first = (args.forwardedFor ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0);
    if (first !== undefined) return first;
  }
  return remote ?? "unknown";
}

/**
 * The rate-limit key of the caller. The socket peer address normally; the first
 * `X-Forwarded-For` entry only under proxy trust from a loopback peer (see {@link resolveClientKey}).
 *
 * `trustProxy` resolution: an explicit argument wins; when omitted, `process.env.TRUST_PROXY` is
 * parsed (the standalone server unit sets it). Production wiring passes the config value explicitly.
 */
export function clientAddress(c: Context, trustProxy?: boolean): string {
  const env = c.env as { readonly incoming?: { readonly socket?: { readonly remoteAddress?: string } } } | undefined;
  const forwardedFor = c.req.header("x-forwarded-for");
  return resolveClientKey({
    remoteAddress: env?.incoming?.socket?.remoteAddress,
    forwardedFor,
    trustProxy: trustProxy ?? parseTrustProxy(process.env.TRUST_PROXY),
  });
}
