import type { Context, Next } from "hono";
import {
  DEMO_TENANT_CONTEXT,
  OrganizationId,
  TenantContext,
  TenantRole,
  authorizeTenantAction,
  type TenantAction,
  type TenantContext as TenantContextType,
} from "@sancho/core";
import { ApiError } from "../errors.js";
import { sanitizeRoute } from "../audit/platform-audit.js";
import { UnauthenticatedError, verifyBearerJwt, type AuthFailureReason } from "./auth.js";

export interface TenantAuthOptions {
  readonly jwtSecret: string;
  readonly jwtIssuer: string;
  readonly now?: () => number;
}

/** Demo mode uses one synthetic tenant. Live mode accepts only verified JWT claims, never raw tenant headers. */
export function readTenantContext(
  c: Context,
  demoMode: boolean,
  auth: TenantAuthOptions,
): TenantContextType {
  if (demoMode) return DEMO_TENANT_CONTEXT;
  const claims = verifyBearerJwt(c, { secret: auth.jwtSecret, issuer: auth.jwtIssuer, now: auth.now });
  const parsed = TenantContext.safeParse({
    organizationId: claims.organizationId,
    subjectId: claims.sub,
    roles: claims.roles,
    demo: false,
  });
  if (!parsed.success) throw new ApiError("tenant_context_required", ["tenant"]);
  return parsed.data;
}

/**
 * Middleware contract: every tenant route must carry a verified context outside demo mode.
 *
 * `onAuthFailed` fires here, once per rejected request (handlers re-read the context and
 * must not double-count), with a reason code and the sanitized `METHOD route` only — never
 * the Authorization header, token, or claims. A throwing sink is swallowed: the request is
 * already being rejected with the generic 401, and an audit outage must not turn it into a
 * distinguishable 500 (E5 design §1.1: response stays one generic 401).
 */
export function requireTenantContext(
  demoMode: boolean,
  auth: TenantAuthOptions,
  onAuthFailed?: (reason: AuthFailureReason, route: string) => void | Promise<void>,
) {
  return async (c: Context, next: Next): Promise<void | Response> => {
    try {
      readTenantContext(c, demoMode, auth);
    } catch (error) {
      if (
        onAuthFailed !== undefined &&
        error instanceof ApiError &&
        (error.code === "unauthenticated" || error.code === "tenant_context_required")
      ) {
        const reason: AuthFailureReason = error instanceof UnauthenticatedError ? error.reason : "malformed";
        try {
          await onAuthFailed(reason, sanitizeRoute(c.req.method, c.req.path));
        } catch {
          // Fail open for rejections: the generic 401 below is the security decision.
        }
      }
      throw error;
    }
    return next();
  };
}

export function requireTenantAction(
  context: TenantContextType,
  action: TenantAction,
  resourceOrganizationId: string,
): void {
  const organization = OrganizationId.safeParse(resourceOrganizationId);
  if (!organization.success) throw new ApiError("tenant_access_denied", ["tenant"]);
  const decision = authorizeTenantAction(context, action, organization.data);
  if (!decision.allowed) throw new ApiError("tenant_access_denied", ["tenant"]);
}

export function tenantCaseKey(organizationId: string, caseId: string): string {
  return `${organizationId}:${caseId}`;
}

export { TenantRole };
