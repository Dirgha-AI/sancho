import type { Context, Hono } from "hono";
import type { SmartAccess, SmartService } from "./service.js";

function bearerToken(c: Context): string | undefined {
  const header = c.req.header("Authorization")?.trim() ?? "";
  const parts = header.split(/\s+/u);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== "bearer") return undefined;
  return parts[1];
}

function unauthorized(c: Context, error: string): Response {
  c.header("WWW-Authenticate", `Bearer error="${error}"`);
  c.header("Cache-Control", "no-store");
  return c.json({ error }, error === "invalid_token" ? 401 : 403);
}

function authenticate(c: Context, smart: SmartService): { readonly access: SmartAccess } | { readonly response: Response } {
  const token = bearerToken(c);
  if (token === undefined) return { response: unauthorized(c, "invalid_token") };
  const verified = smart.verifyAccessToken(token);
  if (!verified.ok) return { response: unauthorized(c, "invalid_token") };
  return { access: verified.access };
}

/**
 * SMART App Launch 2.x endpoints: discovery, authorization, token (code +
 * refresh), launch context and two granular-scope FHIR Patient interactions.
 * These routes are independent of the tenant bearer middleware: SMART access
 * tokens are validated only by the SMART service (issuer/audience/signature/
 * jti/expiry) and never widen tenant API access.
 */
export function registerSmartRoutes(app: Hono, smart: SmartService): void {
  app.get("/.well-known/smart-configuration", (c: Context) => {
    c.header("Cache-Control", "no-store");
    return c.json(smart.wellKnown());
  });

  app.get("/.well-known/jwks.json", (c: Context) => {
    c.header("Cache-Control", "no-store");
    return c.json(smart.jwks());
  });

  app.get("/v1/smart/authorize", (c: Context) => {
    const query = c.req.query();
    const result = smart.authorize({
      ...(query.client_id === undefined ? {} : { clientId: query.client_id }),
      ...(query.redirect_uri === undefined ? {} : { redirectUri: query.redirect_uri }),
      ...(query.response_type === undefined ? {} : { responseType: query.response_type }),
      ...(query.scope === undefined ? {} : { scope: query.scope }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.aud === undefined ? {} : { aud: query.aud }),
      ...(query.launch === undefined ? {} : { launch: query.launch }),
      ...(query.code_challenge === undefined ? {} : { codeChallenge: query.code_challenge }),
      ...(query.code_challenge_method === undefined ? {} : { codeChallengeMethod: query.code_challenge_method }),
    });
    if (result.kind === "redirect") {
      return new Response(null, { status: 302, headers: { Location: result.location, "Cache-Control": "no-store" } });
    }
    return c.json({ error: result.error }, result.status);
  });

  app.post("/v1/smart/token", async (c: Context) => {
    const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
    if (!contentType.startsWith("application/x-www-form-urlencoded")) {
      return c.json({ error: "invalid_request" }, 400);
    }
    const raw = await c.req.text();
    if (raw.length > 16_384) return c.json({ error: "invalid_request" }, 400);
    const form = new URLSearchParams(raw);
    const result = smart.token({
      ...(form.get("grant_type") === null ? {} : { grantType: form.get("grant_type") ?? "" }),
      ...(form.get("code") === null ? {} : { code: form.get("code") ?? "" }),
      ...(form.get("redirect_uri") === null ? {} : { redirectUri: form.get("redirect_uri") ?? "" }),
      ...(form.get("client_id") === null ? {} : { clientId: form.get("client_id") ?? "" }),
      ...(form.get("client_secret") === null ? {} : { clientSecret: form.get("client_secret") ?? "" }),
      ...(form.get("code_verifier") === null ? {} : { codeVerifier: form.get("code_verifier") ?? "" }),
      ...(form.get("refresh_token") === null ? {} : { refreshToken: form.get("refresh_token") ?? "" }),
      ...(form.get("scope") === null ? {} : { scope: form.get("scope") ?? "" }),
      ...(c.req.header("Authorization") === undefined ? {} : { authorizationHeader: c.req.header("Authorization") }),
    });
    c.header("Cache-Control", "no-store");
    return c.json(result.body, result.status as 200 | 400 | 401);
  });

  app.get("/v1/smart/context", (c: Context) => {
    const auth = authenticate(c, smart);
    if ("response" in auth) return auth.response;
    c.header("Cache-Control", "no-store");
    return c.json(smart.launchContext(auth.access));
  });

  app.get("/v1/smart/fhir/Patient", (c: Context) => {
    const auth = authenticate(c, smart);
    if ("response" in auth) return auth.response;
    if (!smart.canSearchPatient(auth.access)) return unauthorized(c, "insufficient_scope");
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "application/fhir+json");
    return c.body(
      JSON.stringify({
        resourceType: "Bundle",
        type: "searchset",
        total: 1,
        entry: [{ resource: smart.patientResource(auth.access.patient), search: { mode: "match" } }],
      }),
      200,
    );
  });

  app.get("/v1/smart/fhir/Patient/:id", (c: Context) => {
    const auth = authenticate(c, smart);
    if ("response" in auth) return auth.response;
    const id = c.req.param("id") ?? "";
    if (smart.canReadPatient(auth.access, id) !== "ok") return unauthorized(c, "insufficient_scope");
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "application/fhir+json");
    return c.body(JSON.stringify(smart.patientResource(id)), 200);
  });
}
