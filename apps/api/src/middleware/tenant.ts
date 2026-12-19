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
import {
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  type AuthSessionStore,
} from "../auth/oidc-login.js";
import type { MfaService } from "../auth/mfa.js";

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
  /** Browser OIDC login sessions (opaque HttpOnly cookie). When set, a live request may authenticate with it. */
  readonly sessions?: AuthSessionStore;
  /** Built-in TOTP MFA / step-up service (local deployments without IdP MFA). */
  readonly mfa?: MfaService;
  /** When true, sensitive actions require an MFA `amr` claim or a live step-up token. */
  readonly mfaRequired?: boolean;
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

/** Maps verified identity claims onto the tenant context; unknown IdP roles are dropped, never widened. */
export function tenantContextFromClaims(
  claims: Record<string, unknown>,
  oidc: boolean,
  oidcOrgClaim?: string,
  oidcRolesClaim?: string,
): TenantContextType {
  const parsed = TenantContext.safeParse({
    organizationId: oidc
      ? claimByPath(claims, (oidcOrgClaim ?? "").trim() || "organizationId")
      : claims.organizationId,
    subjectId: claims.sub,
    roles: oidc
      ? oidcTenantRoles(claimByPath(claims, (oidcRolesClaim ?? "").trim() || "roles"))
      : claims.roles,
    demo: false,
  });
  if (!parsed.success) throw new ApiError("tenant_context_required", ["tenant"]);
  return parsed.data;
}

function amrFromClaims(claims: Record<string, unknown>): readonly string[] {
  const raw = claims.amr;
  if (typeof raw === "string") return [raw];
  if (Array.isArray(raw)) return raw.filter((value): value is string => typeof value === "string");
  return [];
}

const TENANT_CONTEXT_KEY = "sanchoTenantContext";
const AUTH_CLAIMS_KEY = "sanchoAuthClaims";
const AUTH_AMR_KEY = "sanchoAuthAmr";

/** Demo mode uses one synthetic tenant. Live mode accepts only verified JWT/session claims, never raw tenant headers. */
export async function readTenantContext(
  c: Context,
  demoMode: boolean,
  auth: TenantAuthOptions,
): Promise<TenantContextType> {
  if (demoMode) return DEMO_TENANT_CONTEXT;
  const cached = c.get(TENANT_CONTEXT_KEY) as TenantContextType | undefined;
  if (cached !== undefined) return cached;
  const authorization = c.req.header("Authorization")?.trim() ?? "";
  let context: TenantContextType;
  if (authorization.length > 0) {
    const { claims, oidc } = await verifyBearerToken(c, {
      secret: auth.jwtSecret,
      issuer: auth.jwtIssuer,
      oidcVerifier: auth.oidcVerifier ?? null,
      now: auth.now,
    });
    context = tenantContextFromClaims(claims, oidc, auth.oidcOrgClaim, auth.oidcRolesClaim);
    c.set(AUTH_CLAIMS_KEY, claims);
    c.set(AUTH_AMR_KEY, amrFromClaims(claims));
  } else if (auth.sessions !== undefined) {
    const cookie = c.req.header("Cookie");
    const token = parseCookieHeader(cookie, SESSION_COOKIE_NAME);
    const lookup = token === undefined ? { status: "missing" as const } : auth.sessions.lookup(token);
    if (lookup.status === "expired") throw new UnauthenticatedError("expired");
    if (lookup.status !== "active") throw new UnauthenticatedError("malformed");
    const parsed = TenantContext.safeParse({
      organizationId: lookup.session.organizationId,
      subjectId: lookup.session.subjectId,
      roles: lookup.session.roles,
      demo: false,
    });
    if (!parsed.success) throw new ApiError("tenant_context_required", ["tenant"]);
    context = parsed.data;
    c.set(AUTH_CLAIMS_KEY, {
      sub: lookup.session.subjectId,
      organizationId: lookup.session.organizationId,
      roles: lookup.session.roles,
      amr: lookup.session.amr,
    });
    c.set(AUTH_AMR_KEY, lookup.session.amr);
  } else {
    throw new UnauthenticatedError("malformed");
  }
  c.set(TENANT_CONTEXT_KEY, context);
  return context;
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

const SENSITIVE_REQUEST_PATTERNS: readonly { readonly method: string; readonly path: RegExp }[] = [
  { method: "POST", path: /^\/v1\/cases\/[^/]+\/approve$/u },
  { method: "GET", path: /^\/v1\/cases\/[^/]+\/fhir$/u },
  { method: "DELETE", path: /^\/v1\/cases\/[^/]+$/u },
  { method: "POST", path: /^\/v1\/cases\/[^/]+\/deletion-requests(?:\/|$)/u },
  { method: "PUT", path: /^\/v1\/cases\/[^/]+\/deletion-requests(?:\/|$)/u },
  { method: "PATCH", path: /^\/v1\/cases\/[^/]+\/deletion-requests(?:\/|$)/u },
  { method: "DELETE", path: /^\/v1\/cases\/[^/]+\/deletion-requests(?:\/|$)/u },
  { method: "POST", path: /^\/v1\/(?:deletion-requests|deletions)(?:\/|$)/u },
  { method: "PUT", path: /^\/v1\/(?:deletion-requests|deletions)(?:\/|$)/u },
  { method: "PATCH", path: /^\/v1\/(?:deletion-requests|deletions)(?:\/|$)/u },
  { method: "DELETE", path: /^\/v1\/(?:deletion-requests|deletions)(?:\/|$)/u },
  { method: "POST", path: /^\/v1\/regulator\/bundle$/u },
  { method: "POST", path: /^\/v1\/family\/grants\/revoke-all$/u },
  { method: "POST", path: /^\/v1\/family\/grants\/[^/]+\/revoke$/u },
];

export function isSensitiveRequest(method: string, path: string): boolean {
  return SENSITIVE_REQUEST_PATTERNS.some((pattern) => pattern.method === method && pattern.path.test(path));
}

const MFA_AMR_VALUES = new Set(["mfa", "otp", "totp", "hwk", "webauthn", "swk"]);

export function amrSatisfiesMfa(amr: readonly string[] | undefined): boolean {
  return amr !== undefined && amr.some((value) => MFA_AMR_VALUES.has(value.toLowerCase()));
}

/**
 * Step-up middleware: when MFA is required, sensitive actions need either an
 * identity-provider MFA `amr` claim on the verified token/session or a live
 * `X-Step-Up-Token` issued by `POST /v1/auth/mfa/step-up` for this exact
 * subject and organization. Demo mode stays synthetic and is never gated.
 */
export function createStepUpGuard(demoMode: boolean, auth: TenantAuthOptions) {
  return async (c: Context, next: Next): Promise<void> => {
    if (!auth.mfaRequired || demoMode || !isSensitiveRequest(c.req.method, c.req.path)) {
      await next();
      return;
    }
    const context = await readTenantContext(c, demoMode, auth);
    const amr = c.get(AUTH_AMR_KEY) as readonly string[] | undefined;
    if (amrSatisfiesMfa(amr)) {
      await next();
      return;
    }
    const stepUpToken = c.req.header("X-Step-Up-Token")?.trim() ?? "";
    if (auth.mfa !== undefined && auth.mfa.verifyStepUp(stepUpToken, context.organizationId, context.subjectId)) {
      await next();
      return;
    }
    throw new ApiError("step_up_required");
  };
}

export function tenantCaseKey(organizationId: string, caseId: string): string {
  return `${organizationId}:${caseId}`;
}

export { TenantRole };
