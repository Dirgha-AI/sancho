import type { Context, Next } from "hono";
import { ApiError } from "../errors.js";

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF defence-in-depth for browser mutations: the credential is a custom
 * Authorization header (never ambient), and a browser always sends Origin on
 * mutations. A present-but-foreign Origin is refused; an absent Origin is a
 * non-browser client (bearer possession is already its control) and passes.
 */
export function createOriginGuard(webOrigin: string) {
  return async (c: Context, next: Next): Promise<void> => {
    if (!MUTATION_METHODS.has(c.req.method)) {
      await next();
      return;
    }
    const origin = c.req.header("Origin");
    if (origin === undefined || origin === webOrigin) {
      await next();
      return;
    }
    throw new ApiError("origin_not_allowed");
  };
}
