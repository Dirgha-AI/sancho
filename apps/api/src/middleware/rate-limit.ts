import type { Context } from "hono";

export const PROVIDER_CALLS_PER_MINUTE = 60;
const WINDOW_MS = 60_000;

/**
 * Creates a sliding-window limiter. The returned function takes a client key and returns true when the call is
 * allowed. A refused call does not extend the window.
 */
export function createRateLimiter(
  perMinute: number = PROVIDER_CALLS_PER_MINUTE,
  now: () => number = Date.now,
): (clientKey: string) => boolean {
  const hits = new Map<string, number[]>();
  return (clientKey: string): boolean => {
    const current = now();
    const recent = (hits.get(clientKey) ?? []).filter((time) => current - time < WINDOW_MS);
    if (recent.length >= perMinute) {
      hits.set(clientKey, recent);
      return false;
    }
    recent.push(current);
    hits.set(clientKey, recent);
    return true;
  };
}

/**
 * The socket address of the caller. Without a socket (for example in tests), every caller shares one key.
 */
export function clientAddress(c: Context): string {
  const env = c.env as { readonly incoming?: { readonly socket?: { readonly remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? "unknown";
}
