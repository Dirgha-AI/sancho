import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/** Response/request header carrying the per-request correlation id (X3). */
export const REQUEST_ID_HEADER = "X-Request-Id";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SECRET_MARKERS = /(https?:\/\/|bearer\s+|api[_-]?key|secret|password|authorization|-----BEGIN|sk-[A-Za-z0-9])/i;

/**
 * Whether a caller-supplied request id may be echoed/propagated. Accepts a UUID or a
 * short safe token; anything with spaces, URL/secret markers, slashes or excessive
 * length is rejected so an inbound header can never inject log content or PHI-shaped
 * strings into structured logs.
 */
export function isValidRequestId(value: string | undefined | null): value is string {
  if (value === undefined || value === null) return false;
  if (!TOKEN_PATTERN.test(value)) return false;
  return UUID_PATTERN.test(value) || !SECRET_MARKERS.test(value);
}

/** Resolves the request id: a valid inbound value wins, else a fresh UUID is minted. */
export function resolveRequestId(
  incoming: string | undefined | null,
  generate: () => string = () => randomUUID(),
): string {
  return isValidRequestId(incoming) ? incoming : generate();
}

const requestIdContext = new AsyncLocalStorage<string>();

/** The request id bound to the current async context, or undefined outside a request. */
export function currentRequestId(): string | undefined {
  return requestIdContext.getStore();
}

/**
 * Request-id propagation middleware (X3, outermost `/v1/*` middleware):
 * honours a valid inbound `X-Request-Id`, otherwise mints a UUID; binds it in
 * AsyncLocalStorage (so structured logs emitted anywhere in the request inherit it
 * via `createLogger`) and sets it on the context and the `X-Request-Id` response
 * header (including error/not-found responses, which pass back through here).
 * The id is correlation metadata only — never a case/patient identifier.
 */
export function createRequestIdMiddleware(
  generate: () => string = () => randomUUID(),
): MiddlewareHandler {
  return async (c, next) => {
    const requestId = resolveRequestId(c.req.header(REQUEST_ID_HEADER.toLowerCase()), generate);
    c.set("requestId", requestId);
    c.header(REQUEST_ID_HEADER, requestId);
    await requestIdContext.run(requestId, async () => {
      await next();
    });
    c.header(REQUEST_ID_HEADER, requestId);
  };
}
