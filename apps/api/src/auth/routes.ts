import type { Context, Hono } from "hono";
import { ApiError } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, type TenantAuthOptions } from "../middleware/tenant.js";
import type { MfaService } from "./mfa.js";
import { OidcLoginService, SESSION_COOKIE_NAME } from "./oidc-login.js";

export interface AuthRouteDeps {
  readonly demoMode: boolean;
  readonly auth: TenantAuthOptions;
  readonly login?: OidcLoginService;
  readonly mfa?: MfaService;
  readonly mfaRequired?: boolean;
  readonly webOrigin: string;
  readonly now?: () => number;
}

function requireMfa(deps: AuthRouteDeps): MfaService {
  if (deps.mfa === undefined) throw new ApiError("provider_unconfigured");
  return deps.mfa;
}

function readCode(body: unknown): string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ApiError("invalid_request", ["body"]);
  const code = (body as Record<string, unknown>).code;
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new ApiError("invalid_request", ["code"]);
  return code;
}

/**
 * Identity surface: public auth discovery, OIDC Authorization Code + PKCE
 * login/callback/logout/session, and TOTP enrollment + step-up. No secret,
 * token, code or verifier is ever placed in a response body or localStorage;
 * the browser session is an opaque HttpOnly cookie backed by server state.
 */
export function registerAuthRoutes(app: Hono, deps: AuthRouteDeps): void {
  const login = deps.login;
  const now = deps.now ?? (() => Date.now());

  app.get("/v1/auth/config", (c: Context) => {
    return c.json({
      demoMode: deps.demoMode,
      loginEnabled: login !== undefined,
      oidcEnabled: deps.auth.oidcVerifier != null || login !== undefined,
      issuer: login?.issuer ?? null,
      clientId: login?.clientId ?? null,
      scopes: login?.scopes ?? null,
      mfaRequired: deps.mfaRequired === true,
      mfaEnrollmentAvailable: deps.mfa !== undefined,
      sessionCookie: SESSION_COOKIE_NAME,
      loginUrl: login !== undefined ? "/v1/auth/login" : null,
      logoutUrl: "/v1/auth/logout",
      sessionUrl: "/v1/auth/session",
    });
  });

  app.get("/v1/auth/login", async () => {
    if (login === undefined) throw new ApiError("provider_unconfigured");
    let url: string;
    try {
      url = await login.authorizationUrl();
    } catch {
      throw new ApiError("provider_error");
    }
    return new Response(null, { status: 302, headers: { Location: url } });
  });

  app.get("/v1/auth/callback", async (c: Context) => {
    if (login === undefined) throw new ApiError("not_found");
    const query = c.req.query();
    const result = await login.handleCallback({
      ...(query.code !== undefined ? { code: query.code } : {}),
      ...(query.state !== undefined ? { state: query.state } : {}),
      ...(query.error !== undefined ? { error: query.error } : {}),
    });
    const cookie = login.cookieHeader(result.token, login.sessionTtlSeconds());
    if (query.format === "json") {
      c.header("Set-Cookie", cookie);
      c.header("Cache-Control", "no-store");
      return c.json({
        authenticated: true,
        subjectId: result.session.subjectId,
        organizationId: result.session.organizationId,
        roles: result.session.roles,
        expiresAtISO: new Date(result.session.expiresAtMs).toISOString(),
        mfa: result.session.amr.some((value) => ["mfa", "otp", "totp", "hwk", "webauthn", "swk"].includes(value.toLowerCase())),
      });
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${deps.webOrigin}/?auth=complete`,
        "Set-Cookie": cookie,
        "Cache-Control": "no-store",
      },
    });
  });

  app.post("/v1/auth/logout", (c: Context) => {
    login?.logout(c.req.header("Cookie"));
    return new Response(null, {
      status: 204,
      headers: {
        "Set-Cookie": login?.clearCookieHeader() ?? `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
        "Cache-Control": "no-store",
      },
    });
  });

  app.get("/v1/auth/session", (c: Context) => {
    if (login === undefined) throw new ApiError("unauthenticated");
    const lookup = login.lookupSession(c.req.header("Cookie"));
    if (lookup.status === "missing") throw new ApiError("unauthenticated");
    if (lookup.status === "expired") throw new ApiError("session_expired");
    c.header("Cache-Control", "no-store");
    return c.json({
      authenticated: true,
      subjectId: lookup.session.subjectId,
      organizationId: lookup.session.organizationId,
      roles: lookup.session.roles,
      expiresAtISO: new Date(lookup.session.expiresAtMs).toISOString(),
      mfa: lookup.session.amr.some((value) => ["mfa", "otp", "totp", "hwk", "webauthn", "swk"].includes(value.toLowerCase())),
    });
  });

  app.post("/v1/auth/mfa/enroll", async (c: Context) => {
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    const mfa = requireMfa(deps);
    const enrollment = mfa.enroll(context.organizationId, context.subjectId);
    c.header("Cache-Control", "no-store");
    return c.json({ ...enrollment, algorithm: "SHA1", digits: 6, period: 30 }, 201);
  });

  app.post("/v1/auth/mfa/verify", async (c: Context) => {
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    const mfa = requireMfa(deps);
    const code = readCode(await readBoundedJson(c.req.raw, LIMITS.jsonBytes));
    mfa.confirm(context.organizationId, context.subjectId, code);
    return c.json({ enabled: true });
  });

  app.post("/v1/auth/mfa/step-up", async (c: Context) => {
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    const mfa = requireMfa(deps);
    const code = readCode(await readBoundedJson(c.req.raw, LIMITS.jsonBytes));
    const grant = mfa.stepUp(context.organizationId, context.subjectId, code);
    c.header("Cache-Control", "no-store");
    return c.json({
      stepUpToken: grant.token,
      expiresAtISO: new Date(grant.expiresAtMs).toISOString(),
      expiresInSeconds: Math.max(0, Math.floor((grant.expiresAtMs - now()) / 1000)),
    });
  });

  app.get("/v1/auth/mfa/status", async (c: Context) => {
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    const mfa = requireMfa(deps);
    return c.json({ enabled: mfa.isEnrolled(context.organizationId, context.subjectId), required: deps.mfaRequired === true });
  });
}
