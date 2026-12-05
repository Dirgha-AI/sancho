import type { Hono } from "hono";
import { z } from "zod";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { clientAddress, createRateLimiter } from "../middleware/rate-limit.js";
import type { CaseStore } from "../store/case-store.js";
import type { ClinicRuntime } from "./runtime.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LoginBody = z.strictObject({
  clinicianId: z.string().min(3).max(64),
  password: z.string().min(1).max(256),
});

/**
 * Local clinician identity for the box. There is no shared admin: a session
 * names one account, and approval signing uses that account's own key.
 */
export function registerClinicRoutes(app: Hono, runtime: ClinicRuntime, store: CaseStore): void {
  const limiter = createRateLimiter(20);

  app.post("/v1/clinic/login", async (c) => {
    if (!limiter(clientAddress(c))) throw new ApiError("rate_limited");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = LoginBody.safeParse(body);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    if (!runtime.accounts.authenticate(parsed.data.clinicianId, parsed.data.password)) {
      throw new ApiError("unauthenticated");
    }
    const account = runtime.accounts.list().find((candidate) => candidate.id === parsed.data.clinicianId);
    if (account === undefined) throw new ApiError("unauthenticated");
    const session = runtime.createSession(account.id);
    return c.json({
      token: session.token,
      expiresAtISO: session.expiresAtISO,
      clinicianId: account.id,
      name: account.name,
    });
  });

  app.get("/v1/clinic/me", (c) => {
    const context = runtime.requireClinician(c);
    const account = runtime.accounts.list().find((candidate) => candidate.id === context.subjectId);
    return c.json({
      clinicianId: context.subjectId,
      name: account?.name ?? context.subjectId,
      hasSigningKey: runtime.accounts.hasSigningKey(context.subjectId),
    });
  });

  app.get("/v1/clinic/receipts/:caseId", async (c) => {
    runtime.requireClinician(c);
    const caseId = c.req.param("caseId");
    if (!UUID.test(caseId)) throw new ApiError("invalid_request", ["caseId"]);
    if ((await store.get(caseId)) === undefined) throw new ApiError("not_found");
    const owner = await store.organizationFor(caseId);
    if (owner !== undefined && owner !== runtime.organizationId) {
      throw new ApiError("tenant_access_denied", ["tenant"]);
    }
    return c.json({ items: runtime.receiptsFor(caseId) });
  });
}
