import type { Context, Next } from "hono";
import {
  securityHeadersFor,
  type SecurityHeaderKind,
  type SecurityHeadersOptions,
} from "@sancho/core";

// Re-exported for existing importers (app.ts/server.ts/vite.config.ts historically
// imported the builder from here); the implementation lives in @sancho/core.
export {
  buildContentSecurityPolicy,
  cspHeaderName,
  securityHeadersFor,
  type CspMode,
  type SecurityHeaderKind,
  type SecurityHeadersOptions,
} from "@sancho/core";

export function isApiRoutePath(path: string): boolean {
  return path === "/v1" || path.startsWith("/v1/") || path === "/scim" || path.startsWith("/scim/");
}

/**
 * Hand-rolled secure-headers middleware (no extra dependency). Headers are set
 * before next() so error/404 responses built by onError/notFound carry them too.
 */
export function createSecurityHeadersMiddleware(kind: SecurityHeaderKind, opts: SecurityHeadersOptions = {}) {
  const headers = securityHeadersFor(kind, opts);
  return async (c: Context, next: Next): Promise<void> => {
    for (const [name, value] of Object.entries(headers)) {
      c.header(name, value);
    }
    await next();
  };
}
