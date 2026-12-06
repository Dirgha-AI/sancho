import type { LanguageEntry, Provenance as ProvenanceRecord } from "@sancho/core";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { isHttpEndpoint } from "../config.js";
import { ApiError, issuePaths, statusFor } from "../errors.js";
import type { LogLine } from "../logger.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { requireCloudConsent } from "../middleware/consent.js";
import { clientAddress } from "../middleware/rate-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import { selectLanguage } from "../providers/router.js";
import { ProviderHttpError, withTimeout } from "../providers/timeout.js";
import type { CaseStore } from "../store/case-store.js";

/**
 * Governed bridge to the dirgha-crew sidecar (`POST /v1/crew/run` in
 * services/dirgha-crew/dirgha_crew/http_server.py). The gateway validates the
 * request, applies the rate limit, tenant authorisation and cloud-consent
 * checks, forwards only the crew fields with a timeout, and answers with the
 * crew result wrapped in the usual provenance. When no crew URL is configured
 * the route fails closed with `provider_unconfigured` and calls nothing.
 */

const NonEmpty = z.string().refine((value) => value.trim().length > 0, "must not be blank");
const UuidV4 = z.uuid({ version: "v4" });

/** Branded record the crew accepts for `answers` and each `spans` entry. */
const CrewRecord = z.record(z.string(), z.unknown());

export const CrewRunRequestSchema = z.strictObject({
  transcript: NonEmpty,
  languageTag: NonEmpty,
  consentId: UuidV4,
  caseId: UuidV4.optional(),
  answers: CrewRecord.optional(),
  spans: z.array(CrewRecord).optional(),
});
export type CrewRunRequest = z.infer<typeof CrewRunRequestSchema>;

export interface CrewRouteDeps {
  readonly store: CaseStore;
  /** Base URL of the crew sidecar. Blank or invalid means unconfigured (503). */
  readonly crewUrl?: string;
  /** Alias for `crewUrl`, accepted from programmatic callers. */
  readonly dirghaCrewUrl?: string;
  readonly registry: readonly LanguageEntry[];
  readonly rateLimit: (clientKey: string) => boolean;
  readonly logger: { log(entry: LogLine): void };
  readonly demoMode: boolean;
  readonly tenantDemoMode: boolean;
  readonly auth: TenantAuthOptions;
  readonly fetch?: typeof fetch;
}

const CREW_PROVIDER = "dirgha-crew";
const CREW_MODEL = "dirgha-crew-offline";
const RETENTION_LIVE = "Sent to the provider for this call only. The gateway keeps no copy. Provider terms apply.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Resolves the configured crew endpoint URL, or undefined when unset or
 * invalid. A configured value must be an absolute HTTP(S) endpoint without
 * credentials, query or fragment; anything else is unconfigured, never a
 * partially trusted URL. A trailing `/v1/crew/run` is preserved, otherwise
 * the path is appended to the base URL.
 */
export function crewRunUrl(deps: Pick<CrewRouteDeps, "crewUrl" | "dirghaCrewUrl">): string | undefined {
  const raw = (deps.crewUrl ?? deps.dirghaCrewUrl ?? "").trim();
  if (raw.length === 0 || !isHttpEndpoint(raw)) return undefined;
  const base = raw.replace(/\/+$/, "");
  return base.endsWith("/v1/crew/run") ? base : `${base}/v1/crew/run`;
}

/** Registers `POST /v1/crew/run`. */
export function registerCrewRoutes(app: Hono, deps: CrewRouteDeps): void {
  app.post("/v1/crew/run", async (c: Context) => {
    const started = Date.now();
    let status = 500;
    const detail: { provider?: string; model?: string; language?: string; consentFlags?: Record<string, boolean> } = {};

    try {
      const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
      const parsed = CrewRunRequestSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
      }
      const body = parsed.data;

      if (!deps.rateLimit(clientAddress(c))) {
        throw new ApiError("rate_limited");
      }

      const context = readTenantContext(c, deps.tenantDemoMode, deps.auth);

      // Tenant authorisation first: a cross-tenant caller learns nothing
      // about consent or case existence on another tenant's case.
      if (body.caseId !== undefined) {
        const owner = await deps.store.organizationFor(body.caseId);
        if (owner === undefined) {
          if (!deps.tenantDemoMode) throw new ApiError("not_found");
          requireTenantAction(context, "case_write", context.organizationId);
        } else {
          requireTenantAction(context, "case_write", owner);
        }
        if ((await deps.store.get(body.caseId)) === undefined) throw new ApiError("not_found");
      } else {
        requireTenantAction(context, "case_write", context.organizationId);
      }

      await requireCloudConsent(deps.store)(
        body.consentId,
        deps.tenantDemoMode ? undefined : context.organizationId,
      );
      detail.consentFlags = { cloud_processing: true };

      const language = selectLanguage(deps.registry, "extract", body.languageTag);
      detail.language = language.bcp47;

      const url = crewRunUrl(deps);
      if (url === undefined) {
        throw new ApiError("provider_unconfigured");
      }

      // Only the fields the crew understands are forwarded. Consent and case
      // identifiers stay at the gateway: the sidecar never receives them, and
      // its trust anchors remain server configuration only.
      const forwarded: Record<string, unknown> = {
        transcript: body.transcript,
        language: language.bcp47,
      };
      if (body.answers !== undefined) forwarded.answers = body.answers;
      if (body.spans !== undefined) forwarded.spans = body.spans;

      const fetchFn: typeof fetch = deps.fetch ?? globalThis.fetch;
      const output = await withTimeout(async (signal) => {
        const response = await fetchFn(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(forwarded),
          signal,
        });
        if (!response.ok) {
          // Only the status is kept; the upstream body is never surfaced.
          throw new ProviderHttpError(response.status);
        }
        let data: unknown;
        try {
          data = await response.json();
        } catch {
          throw new ProviderHttpError(502);
        }
        if (!isRecord(data)) {
          throw new ProviderHttpError(502);
        }
        return data;
      });
      detail.provider = CREW_PROVIDER;
      detail.model = CREW_MODEL;

      const provenance: ProvenanceRecord = {
        provider: CREW_PROVIDER,
        model: CREW_MODEL,
        language: language.bcp47,
        consentId: body.consentId,
        timestamp: new Date().toISOString(),
        retentionNote: RETENTION_LIVE,
      };
      if (body.caseId !== undefined) {
        await deps.store.appendProvenance(body.caseId, provenance);
      }

      status = 200;
      // The crew result is returned directly and under `result`, alongside
      // the gateway provenance, matching the provider-route envelope.
      return c.json({ ...output, result: output, provenance }, 200);
    } catch (error) {
      status = error instanceof ApiError ? statusFor(error.code) : 500;
      throw error;
    } finally {
      deps.logger.log({ route: "/v1/crew/run", status, durationMs: Date.now() - started, ...detail });
    }
  });
}
