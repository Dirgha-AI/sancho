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
import {
  UnauthenticatedError,
  verifyBearerToken,
  type AuthFailureReason,
  type OidcVerifier,
} from "./auth.js";

export interface TenantAuthOptions {
  readonly jwtSecret: string;
  readonly jwtIssuer: string;
  /**
   * X5: JWKS verifier for OIDC RS256/ES256 bearer tokens. When set, asymmetric
   * tokens verify here; HS256 tokens keep the shared-secret path above.
   */
  readonly oidcVerifier?: OidcVerifier | null;
  /** X5: dotted claim path carrying the organization id in OIDC tokens. Defaults to `organizationId`. */
  readonly oidcOrgClaim?: string;
  /** X5: dotted claim path carrying roles in OIDC tokens (e.g. `roles` or `realm_access.roles`). Defaults to `roles`. */
  readonly oidcRolesClaim?: string;
  readonly now?: () => number;
}

const KNOWN_TENANT_ROLES: ReadonlySet<string> = new Set(TenantRole.options);

/** Dotted-path claim lookup (`realm_access.roles`); any non-object step yields undefined. */
function claimByPath(claims: Record<string, unknown>, path: string): unknown {
  let current: unknown = claims;
  for (const segment of path.split(".")) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Normalises an OIDC roles claim to known tenant roles. IdPs routinely emit
 * extra roles (Keycloak `offline_access`, client roles, …); unknown values are
 * dropped, never widened — a token with no known role maps to no roles and the
 * tenant-context parse then refuses it (403). A bare string is one role.
 */
function oidcTenantRoles(raw: unknown): readonly string[] {
  const values =
    typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  return values.filter((role) => KNOWN_TENANT_ROLES.has(role));
}

/** Demo mode uses one synthetic tenant. Live mode accepts only verified JWT claims, never raw tenant headers. */
export async function readTenantContext(
  c: Context,
  demoMode: boolean,
  auth: TenantAuthOptions,
): Promise<TenantContextType> {
  if (demoMode) return DEMO_TENANT_CONTEXT;
  const { claims, oidc } = await verifyBearerToken(c, {
    secret: auth.jwtSecret,
    issuer: auth.jwtIssuer,
    oidcVerifier: auth.oidcVerifier ?? null,
    now: auth.now,
  });
  const parsed = TenantContext.safeParse({
    organizationId: oidc
      ? claimByPath(claims, (auth.oidcOrgClaim ?? "").trim() || "organizationId")
      : claims.organizationId,
    subjectId: claims.sub,
    roles: oidc
      ? oidcTenantRoles(claimByPath(claims, (auth.oidcRolesClaim ?? "").trim() || "roles"))
      : claims.roles,
    demo: false,
  });
  if (!parsed.success) throw new ApiError("tenant_context_required", ["tenant"]);
  return parsed.data;
}

/**
 * Middleware contract: every tenant route must carry a verified context outside demo mode.
 *
 * `onAuthFailed` fires here, once per request (handlers re-read the context and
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
      await readTenantContext(c, demoMode, auth);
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
