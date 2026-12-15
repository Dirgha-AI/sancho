import {
  bundledRedFlagPack,
  isLanguageReviewed,
  resolvePhraseLanguage,
  type CaseRecord,
  type ConsentKind,
  type LanguageEntry,
  type Provenance as ProvenanceRecord,
  type TenantContext,
} from "@sancho/core";
import { guardAction, type GuardActionInput, type GuardResult } from "@sancho/governance";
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
import type { AuditLedgerStore } from "../audit/audit-ledger.js";
import {
  actorForContext,
  emitCatalogueEvent,
  providerFailedMetadata,
  providerFailureKey,
  providerInvokedMetadata,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute, type PlatformAuditSink } from "../audit/platform-audit.js";

/**
 * Governed bridge to the dirgha-crew sidecar (`POST /v1/crew/run` in
 * services/dirgha-crew/dirgha_crew/http_server.py). The gateway validates the
 * request, applies the rate limit, tenant authorisation and cloud-consent
 * checks, forwards only the crew fields with a timeout, and answers with the
 * crew result wrapped in the usual provenance. When no crew URL is configured
 * the route fails closed with `provider_unconfigured` and calls nothing.
 *
 * E4-T1 PR2: on the live path the gateway screens the run with `guardAction`
 * before forwarding (see `buildCrewGuardInput`/`decideCrewGuard` below).
 * Demo mode skips the guard exactly as the consult path does in PR1: stored
 * cloud consent is still required first, then the sidecar is called as today.
 *
 * X12: the sidecar now applies its Python guard twin and Rule 14 inside the
 * run (server-configured guard context, `dirgha_crew/guardrail.py` +
 * `tools.adjudicate`; payload attestations are never trusted crew-side, so
 * the gateway deliberately does not forward its guard input as a payload
 * claim — the two guards compose, neither lowers the other). The sidecar's
 * ADK Runner path is opt-in via its own `DIRGHA_CREW_RUN_MODE=live` env
 * (default `offline`, never chosen per-request); the gateway reflects the
 * actual mode in provenance from the sidecar's additive `live` diagnostics
 * instead of asserting the offline model name.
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
  /**
   * Shared bearer token for the sidecar (F2). When set, the gateway sends
   * `Authorization: Bearer <token>` on crew calls and a sidecar configured
   * with the same token refuses unauthenticated POSTs. Unset keeps the
   * loopback-only, unauthenticated default.
   */
  readonly crewAuthToken?: string;
  readonly registry: readonly LanguageEntry[];
  readonly rateLimit: (clientKey: string) => boolean;
  /** W6: key the limiter by `X-Forwarded-For` only from a loopback peer when true (see `clientAddress`). */
  readonly trustProxy?: boolean;
  readonly logger: { log(entry: LogLine): void };
  readonly demoMode: boolean;
  readonly tenantDemoMode: boolean;
  readonly auth: TenantAuthOptions;
  readonly fetch?: typeof fetch;
  /** E5 PR3 catalogue sink (ledger-mirrored by createApp). Absent = no crew audit rows. */
  readonly platformAudit?: PlatformAuditSink;
  readonly auditLedger?: AuditLedgerStore;
  readonly now?: () => number;
}

const CREW_PROVIDER = "dirgha-crew";
const CREW_MODEL = "dirgha-crew-offline";

/**
 * Provenance model for a successful sidecar run (X12): the offline label
 * unless the sidecar's additive `live` diagnostics positively report a live
 * Runner invocation with a bounded, whitespace-free model name. Anything
 * else (absent, malformed, unbounded) keeps the offline label — the gateway
 * never upgrades a claim the sidecar did not verifiably make in-band.
 */
export function crewModelForOutput(output: Record<string, unknown>): string {
  const live = output.live;
  if (!isRecord(live) || live.mode !== "live" || live.invoked !== true) return CREW_MODEL;
  if (typeof live.model !== "string") return CREW_MODEL;
  const model = live.model.trim();
  return model.length > 0 && model.length <= 128 && !/\s/.test(model) ? model : CREW_MODEL;
}
const RETENTION_LIVE = "Sent to the provider for this call only. The gateway keeps no copy. Provider terms apply.";
const RETENTION_DEGRADED =
  "Not sent to the crew provider. The guardrail degraded this run for clinician review without calling the sidecar. The gateway keeps no copy.";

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

/**
 * Guard action for the crew gateway dispatch (E4-T1 PR2, design §2.2a). The word `cloud` makes the
 * guard require verified cloud consent. The crew run itself is a model draft; the consequential
 * per-tool actions are still adjudicated inside the sidecar by Rule 14 (the Python guard twin is
 * E4-T7), so this name carries no instruction/reminder/research stem that would escalate a mere
 * dispatch on its own.
 */
export const CREW_GUARD_ACTION = "dispatch_crew_run_to_cloud";

/** Guard reasons that mean a required consent is missing or declined on a stored record. */
const CONSENT_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  "mic_consent_missing_or_declined",
  "camera_consent_missing_or_declined",
  "cloud_consent_missing_or_declined",
  "research_consent_missing_or_declined",
  "reminder_consent_missing_or_declined",
]);

/** How `/v1/crew/run` must act on a guard decision. `proceed_labelled` is the `clamp` branch. */
export type CrewGuardOutcome =
  | "proceed"
  | "proceed_labelled"
  | "degrade_clinician_review"
  | "consent_required"
  | "guardrail_refused";

/**
 * Builds the guard input for one live crew dispatch from verified server-side sources only — the
 * same derivation as the consult guard in PR1 (`buildChatGuardInput`). The client supplies ids to
 * look up (`consentId`, optional `caseId`); it asserts no consent, red-flag or pack fact. Cloud is
 * the stored-record lookup the caller verified; microphone/camera come from the tenant-checked
 * case record when a case was named. Research consent is always false here: no `research_personal`
 * consent kind exists. Without a case, red-flag state defaults to `not_screened` and the pack to
 * `machine_draft` — both only tighten. Speech confidence is `null`: the crew receives transcript
 * text only, never audio, and the guard ignores confidence for a model-draft source in any case.
 */
export function buildCrewGuardInput(args: {
  readonly cloudGranted: boolean;
  readonly caseRecord?: CaseRecord;
  readonly languageTag: string;
}): GuardActionInput {
  const granted = (kind: ConsentKind): boolean =>
    args.caseRecord?.consents.some((consent) => consent.kind === kind && consent.granted) ?? false;
  const packReview =
    args.caseRecord === undefined
      ? "machine_draft"
      : isLanguageReviewed(
            bundledRedFlagPack,
            resolvePhraseLanguage(bundledRedFlagPack, args.languageTag),
          )
        ? "reviewed"
        : "machine_draft";
  return {
    action: CREW_GUARD_ACTION,
    source: "model_draft",
    consent: {
      mic: granted("microphone"),
      camera: granted("camera"),
      cloud: args.cloudGranted,
      research: false,
    },
    redFlagState: args.caseRecord?.redFlagState ?? "not_screened",
    packReview,
    asrConfidence: null,
  };
}

/**
 * Maps a guard decision to the crew outcome (design §2.0, brief PR2): consent-caused refusals keep
 * the existing `consent_required` code; other refusals become `guardrail_refused` with the guard's
 * closed reason codes as `fields` (category codes only, never transcript content);
 * `clinician_review` degrades without calling the sidecar (the caller returns a labelled synthetic
 * short-circuit envelope); `clamp` proceeds to the sidecar with a labelled guard field; `allow`
 * proceeds unchanged.
 */
export function decideCrewGuard(input: GuardActionInput): {
  readonly outcome: CrewGuardOutcome;
  readonly decision: GuardResult;
} {
  const decision = guardAction(input);
  if (decision.decision === "refuse") {
    const outcome: CrewGuardOutcome = decision.reasons.some((reason) => CONSENT_REFUSAL_REASONS.has(reason))
      ? "consent_required"
      : "guardrail_refused";
    return { outcome, decision };
  }
  if (decision.decision === "clinician_review") {
    return { outcome: "degrade_clinician_review", decision };
  }
  if (decision.decision === "clamp") {
    return { outcome: "proceed_labelled", decision };
  }
  return { outcome: "proceed", decision };
}

/** Registers `POST /v1/crew/run`. */
export function registerCrewRoutes(app: Hono, deps: CrewRouteDeps): void {
  app.post("/v1/crew/run", async (c: Context) => {
    const started = Date.now();
    let status = 500;
    const detail: { provider?: string; model?: string; language?: string; consentFlags?: Record<string, boolean> } = {};
    const auditDeps: CatalogueAuditDeps = deps;
    let auditContext: TenantContext | undefined;
    let auditCaseId: string | undefined;
    let invokedEmissionAttempted = false;

    try {
      const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
      const parsed = CrewRunRequestSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
      }
      const body = parsed.data;

      if (!deps.rateLimit(clientAddress(c, deps.trustProxy))) {
        throw new ApiError("rate_limited");
      }

      const context = await readTenantContext(c, deps.tenantDemoMode, deps.auth);
      auditContext = context;

      // Tenant authorisation first: a cross-tenant caller learns nothing
      // about consent or case existence on another tenant's case.
      let caseRecord: CaseRecord | undefined;
      if (body.caseId !== undefined) {
        const owner = await deps.store.organizationFor(body.caseId);
        if (owner === undefined) {
          if (!deps.tenantDemoMode) throw new ApiError("not_found");
          requireTenantAction(context, "case_write", context.organizationId);
        } else {
          requireTenantAction(context, "case_write", owner);
        }
        caseRecord = await deps.store.get(body.caseId);
        if (caseRecord === undefined) throw new ApiError("not_found");
        auditCaseId = body.caseId;
      } else {
        requireTenantAction(context, "case_write", context.organizationId);
      }

      // E4-T1 PR2: the guard applies to the live path only, exactly as the consult guard in PR1.
      // Demo mode keeps its pre-guard behaviour — stored-consent check first, sidecar called as
      // today, no guard field. On the live path the stored cloud lookup feeds the guard instead
      // of throwing directly, so a consent refusal is decided (and worded) by the guard.
      const guardApplies = !deps.demoMode;
      // F-02 binding (P0): the consent must belong to this case/subject at the server clock,
      // on both the live guard path and the demo path below.
      const consentBinding = { caseId: body.caseId, subjectId: context.subjectId, now: deps.auth.now?.() };
      let cloudGranted = true;
      if (guardApplies) {
        cloudGranted = await deps.store.hasCloudConsent(
          body.consentId,
          deps.tenantDemoMode ? undefined : context.organizationId,
          consentBinding,
        );
        if (cloudGranted) detail.consentFlags = { cloud_processing: true };
      } else {
        try {
          await requireCloudConsent(deps.store)(
            body.consentId,
            deps.tenantDemoMode ? undefined : context.organizationId,
            consentBinding,
          );
        } catch (error) {
          await emitCatalogueEvent(auditDeps, {
            ...actorForContext(context),
            action: "consent_refused",
            organizationId: context.organizationId,
            ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
            route: sanitizeRoute(c.req.method, c.req.path),
            metadata: { cloud_processing: true },
            posture: "fail_open",
          });
          throw error;
        }
        detail.consentFlags = { cloud_processing: true };
      }

      const language = selectLanguage(deps.registry, "extract", body.languageTag);
      detail.language = language.bcp47;

      let guardInput: GuardActionInput | undefined;
      let decided: ReturnType<typeof decideCrewGuard> | undefined;
      if (guardApplies) {
        guardInput = buildCrewGuardInput({ cloudGranted, caseRecord, languageTag: language.bcp47 });
        decided = decideCrewGuard(guardInput);
        if (decided.outcome === "consent_required") {
          // Live-path consent refusal is decided by the guard; audit it exactly once
          // (fail-open) before the throw, mirroring the demo consent_refused row above.
          await emitCatalogueEvent(auditDeps, {
            ...actorForContext(context),
            action: "consent_refused",
            organizationId: context.organizationId,
            ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
            route: sanitizeRoute(c.req.method, c.req.path),
            metadata: { cloud_processing: true },
            posture: "fail_open",
          });
          throw new ApiError("consent_required");
        }
        if (decided.outcome === "guardrail_refused") {
          throw new ApiError("guardrail_refused", [...decided.decision.reasons]);
        }
      }

      // Refusals above fire before this check, so a consent refusal never leaks configuration
      // state (design §2.0). Every non-refuse path keeps today's 503 when unconfigured.
      const url = crewRunUrl(deps);
      if (url === undefined) {
        throw new ApiError("provider_unconfigured");
      }

      if (decided?.outcome === "degrade_clinician_review") {
        // Labelled degrade, consistent with PR1's consult degrade: a 200 synthetic envelope in
        // the sidecar's CrewRun shape, short-circuited, with the guard decision attached and
        // no sidecar call. The transcript is not echoed, and no brief is drafted. Provenance
        // keeps the crew provider/model identity for envelope compatibility, but the retention
        // note states plainly that nothing was sent.
        const degraded: Record<string, unknown> = {
          transcript: "",
          redacted: {},
          brief: {},
          allowed: [],
          refused: [],
          screen: { state: guardInput?.redFlagState ?? "not_screened", evidence: [] },
          routing: { action: "clinician_review", evidence: [] },
          short_circuited: true,
          guard: { decision: decided.decision.decision, reasons: [...decided.decision.reasons] },
        };
        detail.provider = CREW_PROVIDER;
        detail.model = CREW_MODEL;
        const provenance: ProvenanceRecord = {
          provider: CREW_PROVIDER,
          model: CREW_MODEL,
          language: language.bcp47,
          consentId: body.consentId,
          timestamp: new Date().toISOString(),
          retentionNote: RETENTION_DEGRADED,
        };
        if (body.caseId !== undefined) {
          await deps.store.appendProvenance(body.caseId, provenance);
        }
        status = 200;
        return c.json({ ...degraded, result: degraded, provenance }, 200);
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
          headers: {
            "content-type": "application/json",
            ...(deps.crewAuthToken ? { authorization: `Bearer ${deps.crewAuthToken}` } : {}),
          },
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
      // X12: provenance names the model that actually ran — the sidecar's
      // live diagnostics when it positively reports a live invocation,
      // otherwise the offline label. The degrade path above keeps the
      // offline label because nothing was sent.
      const crewModel = crewModelForOutput(output);
      detail.provider = CREW_PROVIDER;
      detail.model = crewModel;

      const provenance: ProvenanceRecord = {
        provider: CREW_PROVIDER,
        model: crewModel,
        language: language.bcp47,
        consentId: body.consentId,
        timestamp: new Date().toISOString(),
        retentionNote: RETENTION_LIVE,
      };
      if (body.caseId !== undefined) {
        await deps.store.appendProvenance(body.caseId, provenance);
      }

      // Crew egress audit before the result leaves (fail-closed). The
      // transcript/answers forwarded upstream never enter the audit row.
      // The clinician-review degrade above returns earlier without a sidecar
      // call and intentionally emits neither invoked nor failed row.
      invokedEmissionAttempted = true;
      await emitCatalogueEvent(auditDeps, {
        ...actorForContext(context),
        action: "crew_invoked",
        organizationId: context.organizationId,
        ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
        route: sanitizeRoute(c.req.method, c.req.path),
        metadata: providerInvokedMetadata(true),
        posture: "fail_closed",
      });

      status = 200;
      // Live allow/clamp forwards with the payload unchanged, labelled (PR1 pattern: the guard
      // field rides on every live non-refuse response). Demo forwards carry no guard field.
      const labelledOutput: Record<string, unknown> =
        decided === undefined
          ? output
          : { ...output, guard: { decision: decided.decision.decision, reasons: [...decided.decision.reasons] } };
      // The crew result is returned directly and under `result`, alongside
      // the gateway provenance, matching the provider-route envelope.
      return c.json({ ...labelledOutput, result: labelledOutput, provenance }, 200);
    } catch (error) {
      status = error instanceof ApiError ? statusFor(error.code) : 500;
      const failure = providerFailureKey(error);
      if (!invokedEmissionAttempted && failure !== undefined && auditContext !== undefined) {
        await emitCatalogueEvent(auditDeps, {
          ...actorForContext(auditContext),
          action: "crew_failed",
          organizationId: auditContext.organizationId,
          ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
          route: sanitizeRoute(c.req.method, c.req.path),
          metadata: providerFailedMetadata(failure, failure !== "provider_unconfigured"),
          posture: "fail_open",
        });
      }
      throw error;
    } finally {
      deps.logger.log({ route: "/v1/crew/run", status, durationMs: Date.now() - started, ...detail });
    }
  });
}
