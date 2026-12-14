import {
  AsrRequestSchema,
  AsrResponseSchema,
  ChatRequestSchema,
  ExtractRequestSchema,
  ExtractResponseSchema,
  LidRequestSchema,
  LidResponseSchema,
  OcrRequestSchema,
  OcrResponseSchema,
  TranslateRequestSchema,
  TranslateResponseSchema,
  TtsRequestSchema,
  TtsResponseSchema,
  bundledRedFlagPack,
  checkLiveChatOutput,
  createUuidV4,
  outputGuardSafeReply,
  isLanguageReviewed,
  resolvePhraseLanguage,
  type ApiRoute,
  type CaseRecord,
  type ConsentKind,
  type LanguageEntry,
  type Provenance as ProvenanceRecord,
  type TenantContext,
} from "@sancho/core";
import {
  ASR_CONFIDENCE_FLOOR,
  guardAction,
  tighten,
  type GuardActionInput,
  type GuardResult,
} from "@sancho/governance";
import type { Context, Hono } from "hono";
import type { ZodType } from "zod";
import { toReportedFacts } from "../extract.js";
import { ApiError, issuePaths, statusFor } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { requireCloudConsent } from "../middleware/consent.js";
import { clientAddress } from "../middleware/rate-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { LogLine } from "../logger.js";
import { createDemoChatProvider } from "../providers/demo.js";
import { createNemotronChatProvider } from "../providers/nemotron.js";
import { selectLanguage, type Route } from "../providers/router.js";
import {
  iterateAsrStream,
  transcriptionFromFinals,
} from "../providers/asr-stream.js";
import {
  ProviderIdempotencyCache,
  fingerprintProviderBody,
  isValidProviderIdempotencyKey,
  providerIdempotencyScope,
} from "../providers/idempotency.js";
import { PROVIDER_TIMEOUT_MS, mapProviderError, withTimeout } from "../providers/timeout.js";
import type { AsrStreamEvent, ChatProvider, ProviderCall, ProviderSetOptions } from "../providers/types.js";
import type { CaseStore } from "../store/case-store.js";
import type { AuditLedgerStore } from "../audit/audit-ledger.js";
import {
  actorForContext,
  emitCatalogueEvent,
  providerFailedAction,
  providerFailedMetadata,
  providerFailureKey,
  providerInvokedAction,
  providerInvokedMetadata,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute, type PlatformAuditSink } from "../audit/platform-audit.js";

/** Fields every provider request carries. The router reads `languageTag`, and the consent check reads `consentId`. */
interface ProviderRequestBody {
  readonly consentId: string;
  readonly languageTag: string;
  readonly caseId?: string;
  readonly fixtureId?: string;
}

interface ProviderOutput<Result> {
  readonly provider: string;
  readonly model: string;
  readonly result: Result;
}

/** One provider route. The shared runner does the checks, and `run` makes the one provider call. */
interface RouteSpec<Body extends ProviderRequestBody, Result> {
  readonly template: ApiRoute;
  readonly route: Route;
  /** The HTTP body limit for this route, in bytes. */
  readonly limit: number;
  readonly request: ZodType<Body>;
  readonly response: ZodType;
  readonly run: (
    providers: ProviderSetOptions,
    call: ProviderCall,
    body: Body,
    language: LanguageEntry,
  ) => Promise<ProviderOutput<Result>>;
}

export interface ProviderRouteDeps {
  readonly store: CaseStore;
  /** Undefined in live mode without a key. Routes then answer `provider_unconfigured`. */
  readonly providers: ProviderSetOptions | undefined;
  readonly openrouterKey?: string;
  readonly registry: readonly LanguageEntry[];
  readonly rateLimit: (clientKey: string) => boolean;
  /** W6: key the limiter by `X-Forwarded-For` only from a loopback peer when true (see `clientAddress`). */
  readonly trustProxy?: boolean;
  readonly logger: { log(entry: LogLine): void };
  readonly demoMode: boolean;
  /** Demo-only: skip stored-consent check on provider/chat routes (synthetic data only). */
  readonly demoAutoConsent?: boolean;
  readonly tenantDemoMode: boolean;
  readonly auth: TenantAuthOptions;
  /** E5 PR3 catalogue sink (ledger-mirrored by createApp). Absent = no provider audit rows. */
  readonly platformAudit?: PlatformAuditSink;
  readonly auditLedger?: AuditLedgerStore;
  readonly now?: () => number;
}

const RETENTION_DEMO = "Demo fixture. No provider was called and nothing left this machine.";
const RETENTION_LIVE = "Sent to the provider for this call only. The gateway keeps no copy. Provider terms apply.";

/** The fixture note is reserved for scripted demo output. Any other provider actually answered this call — including on the demo domain, where a live key merges a live chat/speech slice over the fixtures. */
function retentionNoteFor(provider: string): string {
  // Deterministic safety replies also never leave the machine.
  return provider === "demo-fixture" || provider === "deterministic-safety"
    ? RETENTION_DEMO
    : RETENTION_LIVE;
}

/** Decodes standard base64 into bytes. The request schema has already checked the text. */
function decodeBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}

/**
 * Runs one provider route in the required order: body size, request schema, rate limit, cloud consent, language
 * router, provider call with timeout, provenance, response schema, and one log line. The log line holds the route
 * template, status, duration and provider facts only.
 */
async function runProviderRoute<Body extends ProviderRequestBody, Result>(
  c: Context,
  deps: ProviderRouteDeps,
  idempotency: ProviderIdempotencyCache,
  spec: RouteSpec<Body, Result>,
): Promise<Response> {
  const started = Date.now();
  let status = 500;
  const detail: { provider?: string; model?: string; language?: string; consentFlags?: Record<string, boolean> } = {};
  // E5 PR3 audit tracking: actor known only after tenant read; case reference
  // only after the same-tenant case check passes (never a cross-tenant probe).
  const auditDeps: CatalogueAuditDeps = deps;
  let auditContext: TenantContext | undefined;
  let auditCaseId: string | undefined;
  let invokedEmissionAttempted = false;

  try {
    const raw = await readBoundedJson(c.req.raw, spec.limit);

    const parsed = spec.request.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const body = parsed.data;

    // X11: a malformed Idempotency-Key is refused before any provider call.
    const idempotencyKey = c.req.header("Idempotency-Key");
    if (idempotencyKey !== undefined && !isValidProviderIdempotencyKey(idempotencyKey)) {
      throw new ApiError("invalid_request", ["Idempotency-Key"]);
    }

    if (!deps.rateLimit(clientAddress(c, deps.trustProxy))) {
      throw new ApiError("rate_limited");
    }

    const context = await readTenantContext(c, deps.tenantDemoMode, deps.auth);
    auditContext = context;

    // A named case is resolved before the consent check (as in the crew route): a missing or cross-tenant case
    // answers 404/403 there, and only then does the case-bound consent check (F-02) decide `consent_required`.
    if (body.caseId !== undefined) {
      // Demo appliance: the client mints its case id locally and never registers
      // it in the store, so an unknown case must not 404 before the demo
      // auto-consent skip below (recorder->ASR fallback for fresh chats).
      const demoSyntheticCase = deps.demoMode && deps.demoAutoConsent;
      const owner = await deps.store.organizationFor(body.caseId);
      if (owner === undefined) {
        if (!deps.tenantDemoMode && !demoSyntheticCase) throw new ApiError("not_found");
        if (!demoSyntheticCase) requireTenantAction(context, "case_write", context.organizationId);
      } else {
        requireTenantAction(context, "case_write", owner);
      }
      if (!demoSyntheticCase && (await deps.store.get(body.caseId)) === undefined) throw new ApiError("not_found");
      auditCaseId = body.caseId;
    }

    if (!(deps.demoMode && deps.demoAutoConsent)) {
    try {
      await requireCloudConsent(deps.store)(body.consentId, deps.tenantDemoMode ? undefined : context.organizationId, {
        caseId: body.caseId,
        subjectId: context.subjectId,
        now: deps.auth.now?.(),
      });
    } catch (error) {
      // Consent refusal (design §1.3): fail-open rejection row, before any
      // provider call. The case reference (when the same-tenant check above
      // passed) follows the crew-route pattern; a cross-tenant probe never
      // reaches this point and so never attaches a foreign case id.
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
    }
    detail.consentFlags = { cloud_processing: true };

    const language = selectLanguage(deps.registry, spec.route, body.languageTag);
    detail.language = language.bcp47;

    const providers = deps.providers;
    if (providers === undefined || providers[spec.route] === undefined) {
      throw new ApiError("provider_unconfigured");
    }

    // X11: replay of a completed provider write under the same key returns
    // the stored response with no second provider call, provenance row or
    // audit emission. Consent/tenant checks above still run first, and the
    // same key under a different body is refused.
    const idempotencyScope =
      idempotencyKey === undefined
        ? undefined
        : providerIdempotencyScope(spec.template, context.organizationId, context.subjectId, idempotencyKey);
    const bodyFingerprint = idempotencyScope === undefined ? "" : fingerprintProviderBody(raw);
    if (idempotencyScope !== undefined) {
      const cached = idempotency.lookup<{ provenance?: { provider?: string; model?: string } }>(
        idempotencyScope,
        bodyFingerprint,
      );
      if (cached.kind === "conflict") {
        throw new ApiError("invalid_request", ["Idempotency-Key"]);
      }
      if (cached.kind === "hit") {
        detail.provider = cached.data.provenance?.provider;
        detail.model = cached.data.provenance?.model;
        status = 200;
        return c.json(cached.data, 200);
      }
    }

    const output = await withTimeout((signal) =>
      spec.run(providers, { languageTag: language.bcp47, consentId: body.consentId, signal }, body, language),
    );
    detail.provider = output.provider;
    detail.model = output.model;

    const provenance: ProvenanceRecord = {
      provider: output.provider,
      model: output.model,
      language: language.bcp47,
      consentId: body.consentId,
      timestamp: new Date().toISOString(),
      retentionNote: retentionNoteFor(output.provider),
    };
    if (body.caseId !== undefined && (await deps.store.get(body.caseId)) !== undefined) {
      await deps.store.appendProvenance(body.caseId, provenance);
    }

    // Provider egress succeeded: audit before the result leaves (fail-closed
    // disclosure, design §0). Route + configured/outcome booleans only —
    // provider/model names stay in provenance and the PHI-free log line.
    invokedEmissionAttempted = true;
    await emitCatalogueEvent(auditDeps, {
      ...actorForContext(context),
      action: providerInvokedAction(spec.route),
      organizationId: context.organizationId,
      ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
      route: sanitizeRoute(c.req.method, c.req.path),
      metadata: providerInvokedMetadata(true),
      posture: "fail_closed",
    });

    const response = spec.response.safeParse({ result: output.result, provenance });
    if (!response.success) {
      throw new ApiError("provider_error");
    }

    if (idempotencyScope !== undefined) {
      idempotency.store(idempotencyScope, bodyFingerprint, response.data);
    }

    status = 200;
    return c.json(response.data, 200);
  } catch (error) {
    status = error instanceof ApiError ? statusFor(error.code) : 500;
    const failure = providerFailureKey(error);
    if (!invokedEmissionAttempted && failure !== undefined && auditContext !== undefined) {
      await emitCatalogueEvent(auditDeps, {
        ...actorForContext(auditContext),
        action: providerFailedAction(spec.route),
        organizationId: auditContext.organizationId,
        ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
        route: sanitizeRoute(c.req.method, c.req.path),
        metadata: providerFailedMetadata(
          failure,
          failure !== "provider_unconfigured" && deps.providers?.[spec.route] !== undefined,
        ),
        posture: "fail_open",
      });
    }
    throw error;
  } finally {
    deps.logger.log({ route: spec.template, status, durationMs: Date.now() - started, ...detail });
  }
}

/**
 * Guard action for the consult send (E4-T1 PR1). The word `cloud` makes the guard require verified cloud
 * consent; the name is not a prohibited, research, reminder or consequential action, so a model draft is
 * clamped (labelled draft) rather than automatically escalated for reasons unrelated to the send.
 */
export const CHAT_GUARD_ACTION = "send_consult_message_to_cloud";

/** Guard reasons that mean a required consent is missing or declined on a stored record. */
const CONSENT_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  "mic_consent_missing_or_declined",
  "camera_consent_missing_or_declined",
  "cloud_consent_missing_or_declined",
  "research_consent_missing_or_declined",
  "reminder_consent_missing_or_declined",
]);

/** How `/v1/chat` must act on a guard decision. `proceed_labelled` is the `clamp` branch. */
export type ChatGuardOutcome =
  | "proceed"
  | "proceed_labelled"
  | "degrade_scripted"
  | "consent_required"
  | "guardrail_refused";

/**
 * Builds the guard input for one live `/v1/chat` send from verified server-side sources only. The client
 * supplies ids to look up (`consentId`, optional `caseId`); it asserts no consent, red-flag or pack fact.
 * Cloud consent is the stored-record lookup the caller verified. Microphone/camera come from the
 * tenant-checked case record when a case was named. Research consent is always false here: no
 * `research_personal` consent kind exists yet, so the guard fails closed for research actions (this
 * action is not one). Without a case, red-flag state defaults to `not_screened` and the pack to
 * `machine_draft` — both only tighten. Speech confidence (X10): the caller passes the aggregate ASR
 * confidence of a voice-origin message when the chat request carries one (absent stays `null`, today's
 * typed-input behaviour). `guardAction` itself only consults confidence for a voice source, so the chat
 * handler additionally applies it through the monotone `tighten` bridge (`decideChatGuard`): a low or
 * missing score can only raise the posture to clinician review, and a high score changes nothing — a
 * client-reported score can therefore never loosen a decision.
 */
export function buildChatGuardInput(args: {
  readonly cloudGranted: boolean;
  readonly caseRecord?: CaseRecord;
  readonly languageTag: string;
  readonly asrConfidence?: number | null;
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
    action: CHAT_GUARD_ACTION,
    source: "model_draft",
    consent: {
      mic: granted("microphone"),
      camera: granted("camera"),
      cloud: args.cloudGranted,
      research: false,
    },
    redFlagState: args.caseRecord?.redFlagState ?? "not_screened",
    packReview,
    asrConfidence: args.asrConfidence ?? null,
  };
}

/** Reason code recorded when ASR confidence is what abstains a chat send to clinician review (X10). */
export const CHAT_ASR_CONFIDENCE_REASON = "low_or_missing_asr_confidence_abstain_clinician_review";

/**
 * Applies a voice-origin ASR confidence to a chat guard decision, tightening-only (X10). `undefined`
 * means the request carried no voice confidence (typed input) and the decision is returned unchanged.
 * `null` (voice input whose provider gave no score) and any score below `ASR_CONFIDENCE_FLOOR` tighten
 * via the governance monotone bridge; a score at/above the floor tightens with the high-confidence
 * signal, whose floor is `allow`, so it can never change the decision. The abstain reason is recorded
 * whenever the confidence signal lands on clinician review — including when another reason already
 * abstained — so the guard field shows confidence was among the causes.
 */
export function applyAsrConfidenceTightening(
  decision: GuardResult,
  asrConfidence: number | null | undefined,
): GuardResult {
  if (asrConfidence === undefined) {
    return decision;
  }
  const signal =
    asrConfidence === null
      ? "missing_asr_confidence"
      : typeof asrConfidence !== "number" ||
          !Number.isFinite(asrConfidence) ||
          asrConfidence < 0 ||
          asrConfidence > 1 ||
          asrConfidence < ASR_CONFIDENCE_FLOOR
        ? "low_asr_confidence"
        : "high_asr_confidence";
  const tightenedDecision = tighten(decision.decision, signal);
  const reasons = [...decision.reasons];
  if (
    tightenedDecision === "clinician_review" &&
    signal !== "high_asr_confidence" &&
    !reasons.includes(CHAT_ASR_CONFIDENCE_REASON)
  ) {
    reasons.push(CHAT_ASR_CONFIDENCE_REASON);
  }
  return tightenedDecision === decision.decision && reasons.length === decision.reasons.length
    ? decision
    : { decision: tightenedDecision, reasons };
}

/**
 * Maps a guard decision to the chat outcome (design §2.0, brief PR1): consent-caused refusals keep the
 * existing `consent_required` code; other refusals become `guardrail_refused` with the guard's closed
 * reason codes as `fields` (category codes only, never message content); `clinician_review` degrades to
 * the scripted demo provider; `clamp` proceeds live with a labelled draft guard field.
 */
export function decideChatGuard(
  input: GuardActionInput,
  asrConfidence?: number | null,
): {
  readonly outcome: ChatGuardOutcome;
  readonly decision: GuardResult;
} {
  const decision = applyAsrConfidenceTightening(guardAction(input), asrConfidence);
  if (decision.decision === "refuse") {
    const outcome: ChatGuardOutcome = decision.reasons.some((reason) => CONSENT_REFUSAL_REASONS.has(reason))
      ? "consent_required"
      : "guardrail_refused";
    return { outcome, decision };
  }
  if (decision.decision === "clinician_review") {
    return { outcome: "degrade_scripted", decision };
  }
  if (decision.decision === "clamp") {
    return { outcome: "proceed_labelled", decision };
  }
  return { outcome: "proceed", decision };
}

/** Short backoff before the single demo-mode chat retry. */
export const CHAT_RETRY_BACKOFF_MS = 500;

export interface ChatRecoveryResult<T> {
  readonly output: T;
  /** Number of retries actually performed (0 or 1). */
  readonly retries: number;
  /** True when the output came from the scripted demo fallback after a failed retry. */
  readonly fallbackDemo: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs one chat attempt with demo-mode recovery (CHAT-DIAG): in demo mode a
 * throwing provider (429/5xx/timeout/empty content, as mapped by the caller)
 * is retried once with the same provider after a short backoff, and only a
 * second failure falls back to the scripted demo provider. `onFirstFailure`
 * fires exactly once, after the first failure and before the retry, so the
 * caller can audit that first failure without double-emitting on recovery.
 * Live mode is unchanged: the first error propagates typed, no retry, no
 * fallback. No message content is touched here — attempts/retries only.
 */
export async function executeChatWithDemoRecovery<T>(args: {
  readonly demoMode: boolean;
  readonly attempt: () => Promise<T>;
  readonly fallback: () => Promise<T>;
  readonly onFirstFailure?: (error: unknown) => Promise<void>;
  readonly retryDelayMs?: number;
}): Promise<ChatRecoveryResult<T>> {
  try {
    return { output: await args.attempt(), retries: 0, fallbackDemo: false };
  } catch (firstError) {
    if (!args.demoMode) throw firstError;
    await args.onFirstFailure?.(firstError);
    const delay = args.retryDelayMs ?? CHAT_RETRY_BACKOFF_MS;
    if (delay > 0) await sleep(delay);
    try {
      return { output: await args.attempt(), retries: 1, fallbackDemo: false };
    } catch {
      return { output: await args.fallback(), retries: 1, fallbackDemo: true };
    }
  }
}

/**
 * Registers the six provider routes. Each one answers from the provider set, which is fixtures in demo mode.
 */
export function registerProviderRoutes(app: Hono, deps: ProviderRouteDeps): void {
  // X11: one bounded replay cache shared by the batch provider routes and
  // /v1/chat for the lifetime of this app instance.
  const providerIdempotencyCache = new ProviderIdempotencyCache();
  app.post("/v1/asr", (c) =>
    runProviderRoute(c, deps, providerIdempotencyCache, {
      template: "/v1/asr",
      route: "asr",
      limit: LIMITS.audioBytes,
      request: AsrRequestSchema,
      response: AsrResponseSchema,
      run: async (providers, call, body) => {
        const asr = providers.asr;
        if (asr === undefined) throw new ApiError("provider_unconfigured");
        const output = await asr.transcribe({
          ...call,
          audio: decodeBase64(body.audioBase64),
          fixtureId: body.fixtureId,
        });
        // X10: confidence/language/segments ride along only when the provider supplied them; the
        // response schema validates the whole shape before anything leaves.
        return {
          provider: output.provider,
          model: output.model,
          result: {
            transcript: output.transcript,
            ...(output.confidence === undefined ? {} : { confidence: output.confidence }),
            ...(output.languageTag === undefined ? {} : { languageTag: output.languageTag }),
            ...(output.segments === undefined ? {} : { segments: [...output.segments] }),
          },
        };
      },
    }),
  );

  /**
   * Streaming ASR (X10): same checks as the batch route (body bound, schema, rate limit, tenant/case,
   * cloud consent, language router), then NDJSON lines — `{type:"interim",…}` / `{type:"final",…}` per
   * provider event, a terminal `{type:"result", result, provenance}` line on success, or one
   * `{type:"error", error:{code}}` line (no upstream text). Providers without a native stream answer with
   * the batch fallback (one final line, no invented interims). The 15s provider deadline aborts the
   * stream signal exactly as `withTimeout` aborts a batch call.
   */
  app.post("/v1/asr/stream", async (c) => {
    const started = Date.now();
    let status = 500;
    const detail: { provider?: string; model?: string; language?: string; consentFlags?: Record<string, boolean> } = {};
    const auditDeps: CatalogueAuditDeps = deps;
    let auditContext: TenantContext | undefined;
    let auditCaseId: string | undefined;
    let invokedEmissionAttempted = false;
    let deferLog = false;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, PROVIDER_TIMEOUT_MS);
    try {
      const raw = await readBoundedJson(c.req.raw, LIMITS.audioBytes);
      const parsed = AsrRequestSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
      }
      const body = parsed.data;
      if (!deps.rateLimit(clientAddress(c, deps.trustProxy))) {
        throw new ApiError("rate_limited");
      }
      const context = await readTenantContext(c, deps.tenantDemoMode, deps.auth);
      auditContext = context;
      if (body.caseId !== undefined) {
        const demoSyntheticCase = deps.demoMode && deps.demoAutoConsent;
        const owner = await deps.store.organizationFor(body.caseId);
        if (owner === undefined) {
          if (!deps.tenantDemoMode && !demoSyntheticCase) throw new ApiError("not_found");
          if (!demoSyntheticCase) requireTenantAction(context, "case_write", context.organizationId);
        } else {
          requireTenantAction(context, "case_write", owner);
        }
        if (!demoSyntheticCase && (await deps.store.get(body.caseId)) === undefined) throw new ApiError("not_found");
        auditCaseId = body.caseId;
      }
      if (!(deps.demoMode && deps.demoAutoConsent)) {
        try {
          await requireCloudConsent(deps.store)(body.consentId, deps.tenantDemoMode ? undefined : context.organizationId, {
            caseId: body.caseId,
            subjectId: context.subjectId,
            now: deps.auth.now?.(),
          });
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
      }
      detail.consentFlags = { cloud_processing: true };
      const language = selectLanguage(deps.registry, "asr", body.languageTag);
      detail.language = language.bcp47;
      const asr = deps.providers?.asr;
      if (asr === undefined) {
        throw new ApiError("provider_unconfigured");
      }
      const audio = decodeBase64(body.audioBase64);
      const encoder = new TextEncoder();
      const encodeLine = (value: unknown): Uint8Array => encoder.encode(`${JSON.stringify(value)}\n`);
      const stream = new ReadableStream<Uint8Array>({
        start: async (streamController) => {
          const finals: AsrStreamEvent[] = [];
          try {
            for await (const event of iterateAsrStream(asr, {
              languageTag: language.bcp47,
              consentId: body.consentId,
              signal: controller.signal,
              audio,
              fixtureId: body.fixtureId,
            })) {
              detail.provider = event.provider;
              detail.model = event.model;
              if (event.kind === "final") finals.push(event);
              streamController.enqueue(
                encodeLine({
                  type: event.kind,
                  text: event.text,
                  confidence: event.confidence,
                  ...(event.languageTag === undefined ? {} : { languageTag: event.languageTag }),
                  ...(event.segment === undefined ? {} : { segment: event.segment }),
                  ...(event.segments === undefined ? {} : { segments: event.segments }),
                  ...(event.utteranceIndex === undefined ? {} : { utteranceIndex: event.utteranceIndex }),
                }),
              );
            }
            if (finals.length === 0) {
              throw new ApiError("provider_error");
            }
            const collected = transcriptionFromFinals(finals, {
              provider: detail.provider ?? "asr",
              model: detail.model ?? "asr",
            });
            detail.provider = collected.provider;
            detail.model = collected.model;
            const provenance: ProvenanceRecord = {
              provider: collected.provider,
              model: collected.model,
              language: language.bcp47,
              consentId: body.consentId,
              timestamp: new Date().toISOString(),
              retentionNote: retentionNoteFor(collected.provider),
            };
            if (body.caseId !== undefined && (await deps.store.get(body.caseId)) !== undefined) {
              await deps.store.appendProvenance(body.caseId, provenance);
            }
            invokedEmissionAttempted = true;
            await emitCatalogueEvent(auditDeps, {
              ...actorForContext(context),
              action: providerInvokedAction("asr"),
              organizationId: context.organizationId,
              ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
              route: sanitizeRoute(c.req.method, c.req.path),
              metadata: providerInvokedMetadata(true),
              posture: "fail_closed",
            });
            const result = {
              transcript: collected.transcript,
              ...(collected.confidence === undefined ? {} : { confidence: collected.confidence }),
              ...(collected.languageTag === undefined ? {} : { languageTag: collected.languageTag }),
              ...(collected.segments === undefined ? {} : { segments: [...collected.segments] }),
            };
            const validated = AsrResponseSchema.safeParse({ result, provenance });
            if (!validated.success) {
              throw new ApiError("provider_error");
            }
            streamController.enqueue(encodeLine({ type: "result", result: validated.data.result, provenance }));
            status = 200;
          } catch (error) {
            const mapped = timedOut ? new ApiError("timeout") : mapProviderError(error);
            status = statusFor(mapped.code);
            const failure = providerFailureKey(error);
            if (!invokedEmissionAttempted && failure !== undefined) {
              await emitCatalogueEvent(auditDeps, {
                ...actorForContext(context),
                action: providerFailedAction("asr"),
                organizationId: context.organizationId,
                ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
                route: sanitizeRoute(c.req.method, c.req.path),
                metadata: providerFailedMetadata(failure, failure !== "provider_unconfigured"),
                posture: "fail_open",
              });
            }
            try {
              streamController.enqueue(encodeLine({ type: "error", error: { code: mapped.code } }));
            } catch {
              // Consumer already gone; the close below is the only signal left.
            }
          } finally {
            clearTimeout(timer);
            try {
              streamController.close();
            } catch {
              // Already closed by a disconnect.
            }
            deps.logger.log({ route: "/v1/asr/stream", status, durationMs: Date.now() - started, ...detail });
          }
        },
        cancel: () => {
          controller.abort();
        },
      });
      deferLog = true;
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
      });
    } catch (error) {
      status = error instanceof ApiError ? statusFor(error.code) : 500;
      const failure = providerFailureKey(error);
      if (!invokedEmissionAttempted && failure !== undefined && auditContext !== undefined) {
        await emitCatalogueEvent(auditDeps, {
          ...actorForContext(auditContext),
          action: providerFailedAction("asr"),
          organizationId: auditContext.organizationId,
          ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
          route: sanitizeRoute(c.req.method, c.req.path),
          metadata: providerFailedMetadata(
            failure,
            failure !== "provider_unconfigured" && deps.providers?.asr !== undefined,
          ),
          posture: "fail_open",
        });
      }
      throw error;
    } finally {
      if (!deferLog) {
        clearTimeout(timer);
        deps.logger.log({ route: "/v1/asr/stream", status, durationMs: Date.now() - started, ...detail });
      }
    }
  });

  app.post("/v1/lid", (c) =>
    runProviderRoute(c, deps, providerIdempotencyCache, {
      template: "/v1/lid",
      route: "lid",
      limit: LIMITS.audioBytes,
      request: LidRequestSchema,
      response: LidResponseSchema,
      run: async (providers, call, body) => {
        const lid = providers.lid;
        if (lid === undefined) throw new ApiError("provider_unconfigured");
        const output = await lid.identify({
          ...call,
          audio: decodeBase64(body.audioBase64),
          fixtureId: body.fixtureId,
        });
        return { provider: output.provider, model: output.model, result: { languageTag: output.languageTag } };
      },
    }),
  );

  app.post("/v1/translate", (c) =>
    runProviderRoute(c, deps, providerIdempotencyCache, {
      template: "/v1/translate",
      route: "translate",
      limit: LIMITS.jsonBytes,
      request: TranslateRequestSchema,
      response: TranslateResponseSchema,
      run: async (providers, call, body) => {
        const translate = providers.translate;
        if (translate === undefined) throw new ApiError("provider_unconfigured");
        const output = await translate.translate({
          ...call,
          text: body.text,
          targetTag: body.targetTag,
          fixtureId: body.fixtureId,
        });
        return { provider: output.provider, model: output.model, result: { text: output.text } };
      },
    }),
  );

  app.post("/v1/tts", (c) =>
    runProviderRoute(c, deps, providerIdempotencyCache, {
      template: "/v1/tts",
      route: "tts",
      limit: LIMITS.jsonBytes,
      request: TtsRequestSchema,
      response: TtsResponseSchema,
      run: async (providers, call, body) => {
        const tts = providers.tts;
        if (tts === undefined) throw new ApiError("provider_unconfigured");
        const output = await tts.speak({
          ...call,
          text: body.text,
          fixtureId: body.fixtureId,
          voice: body.voice,
        });
        return { provider: output.provider, model: output.model, result: { audioBase64: output.audioBase64 } };
      },
    }),
  );

  app.post("/v1/ocr", (c) =>
    runProviderRoute(c, deps, providerIdempotencyCache, {
      template: "/v1/ocr",
      route: "ocr",
      limit: LIMITS.imageBytes,
      request: OcrRequestSchema,
      response: OcrResponseSchema,
      run: async (providers, call, body) => {
        const ocr = providers.ocr;
        if (ocr === undefined) throw new ApiError("provider_unconfigured");
        const output = await ocr.read({
          ...call,
          image: decodeBase64(body.imageBase64),
          fixtureId: body.fixtureId,
        });
        return { provider: output.provider, model: output.model, result: { candidates: [...output.candidates] } };
      },
    }),
  );

  app.post("/v1/extract", (c) =>
    runProviderRoute(c, deps, providerIdempotencyCache, {
      template: "/v1/extract",
      route: "extract",
      limit: LIMITS.jsonBytes,
      request: ExtractRequestSchema,
      response: ExtractResponseSchema,
      run: async (providers, call, body) => {
        const extract = providers.extract;
        if (extract === undefined) throw new ApiError("provider_unconfigured");
        const output = await extract.extract({
          ...call,
          transcript: body.transcript,
          fixtureId: body.fixtureId,
        });
        // Model keys and red-flag fields are dropped here. Only candidates that pass every check become facts.
        const extracted = toReportedFacts({
          transcript: body.transcript,
          language: call.languageTag,
          candidates: output.candidates,
          newId: createUuidV4,
          answerId: body.answerId,
          sourceMessageId: body.sourceMessageId,
          segmentStartMs: body.segmentStartMs,
          segmentEndMs: body.segmentEndMs,
        });
        return {
          provider: output.provider,
          model: output.model,
          result: { facts: [...extracted.facts], meta: extracted.meta },
        };
      },
    }),
  );

  app.post("/v1/chat", async (c) => {
    const started = Date.now();
    let status = 500;
    // `fallbackDemo` / `chatRetry` are attempt counts only (never message
    // content):  they ride the same detail object handed to deps.logger.log.
    // createApp's logger projects onto the core PrivacySafeEvent allowlist,
    // which has no fields for them yet, so they are dropped from the emitted
    // JSON line until that allowlist grows (core is out of scope here); the
    // provenance provider/model and the audit rows still record the recovery.
    const detail: {
      provider?: string;
      model?: string;
      language?: string;
      consentFlags?: Record<string, boolean>;
      fallbackDemo?: boolean;
      chatRetry?: number;
      outputGuardrail?: boolean;
    } = {};
    const auditDeps: CatalogueAuditDeps = deps;
    let auditContext: TenantContext | undefined;
    let auditCaseId: string | undefined;
    let invokedEmissionAttempted = false;
    let chatFailedEmitted = false;

    try {
      const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
      const parsed = ChatRequestSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
      }
      const body = parsed.data;

      // X11: a malformed Idempotency-Key is refused before any provider call.
      const idempotencyKey = c.req.header("Idempotency-Key");
      if (idempotencyKey !== undefined && !isValidProviderIdempotencyKey(idempotencyKey)) {
        throw new ApiError("invalid_request", ["Idempotency-Key"]);
      }

      if (!deps.rateLimit(clientAddress(c, deps.trustProxy))) {
        throw new ApiError("rate_limited");
      }

      const context = await readTenantContext(c, deps.tenantDemoMode, deps.auth);
      auditContext = context;

      // Same order as the provider routes above: a named case is resolved (404/403) before the consent check.
      // The resolved record also feeds the guard input below (mic/camera/red-flag/pack facts).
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

      // E4-T1 PR1: the guard applies to the live provider path only. Demo (fixture) mode keeps its
      // pre-guard behaviour exactly — stored-consent check first, scripted provider, no guard field —
      // so existing demo chat behaviour and tests are unchanged. Both branches carry the F-02
      // binding (P0): consent must belong to this case/subject at the server clock.
      const guardApplies = !deps.demoMode;
      const consentBinding = { caseId: body.caseId, subjectId: context.subjectId, now: deps.auth.now?.() };
      let cloudGranted = true;
      if (guardApplies) {
        cloudGranted = await deps.store.hasCloudConsent(
          body.consentId,
          deps.tenantDemoMode ? undefined : context.organizationId,
          consentBinding,
        );
        if (cloudGranted) detail.consentFlags = { cloud_processing: true };
      } else if (deps.demoAutoConsent) {
        // Demo auto-consent (SANCHO_DEMO_AUTO_CONSENT): synthetic demo only.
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

      const language = selectLanguage(deps.registry, "chat", body.languageTag);
      detail.language = language.bcp47;

      const liveChat = deps.providers?.chat ?? (deps.openrouterKey ? createNemotronChatProvider({ apiKey: deps.openrouterKey }) : undefined);
      let provider = liveChat ?? createDemoChatProvider();
      let guardDecision: GuardResult | undefined;
      let usedLiveChat = false;
      // X11: only a reply from a configured live provider is screened by the
      // output guard and cached under an Idempotency-Key; scripted demo
      // replies (degraded or fixture) are exempt from both.
      let chatProviderIsLive = liveChat !== undefined;
      if (guardApplies) {
        const decided = decideChatGuard(
          buildChatGuardInput({
            cloudGranted,
            caseRecord,
            languageTag: language.bcp47,
            asrConfidence: body.asrConfidence,
          }),
          body.asrConfidence,
        );
        guardDecision = decided.decision;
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
        // R2 fail-closed: refusals above fire first (so a consent refusal never
        // leaks configuration state, as on the crew route), then an unconfigured
        // live chat route answers 503 provider_unconfigured instead of silently
        // serving the scripted demo reply as a live answer. The labelled
        // degrade below is reached only when a live chat provider IS configured.
        if (liveChat === undefined) {
          throw new ApiError("provider_unconfigured");
        }
        if (decided.outcome === "degrade_scripted") {
          provider = createDemoChatProvider();
          chatProviderIsLive = false;
        } else {
          usedLiveChat = liveChat !== undefined;
        }
      }
      // X11: replay under the same Idempotency-Key returns the stored live
      // reply with no second provider call or provenance row; the same key
      // under a different body is refused. Guard/consent checks above run first.
      const idempotencyScope =
        idempotencyKey === undefined || !chatProviderIsLive
          ? undefined
          : providerIdempotencyScope("/v1/chat", context.organizationId, context.subjectId, idempotencyKey);
      const bodyFingerprint = idempotencyScope === undefined ? "" : fingerprintProviderBody(raw);
      if (idempotencyScope !== undefined) {
        const cached = providerIdempotencyCache.lookup<{ provenance?: { provider?: string; model?: string } }>(
          idempotencyScope,
          bodyFingerprint,
        );
        if (cached.kind === "conflict") {
          throw new ApiError("invalid_request", ["Idempotency-Key"]);
        }
        if (cached.kind === "hit") {
          detail.provider = cached.data.provenance?.provider;
          detail.model = cached.data.provenance?.model;
          status = 200;
          return c.json(cached.data, 200);
        }
      }
      // Demo-mode recovery (see executeChatWithDemoRecovery): one same-provider
      // retry after a short backoff, then the scripted demo provider, so jury
      // chat never surfaces a transient upstream 502 in demo mode. The first
      // failure is audited once (chat_failed, fail-open, mirroring the catch
      // block below) before the retry; chat_invoked is still emitted exactly
      // once on the success path below — never double-emitted. Each attempt
      // gets a fresh timeout signal via withTimeout. Live mode is unchanged.
      const emitFirstChatFailure = async (error: unknown): Promise<void> => {
        if (chatFailedEmitted) return;
        const failure = providerFailureKey(error);
        if (failure === undefined) return;
        chatFailedEmitted = true;
        await emitCatalogueEvent(auditDeps, {
          ...actorForContext(context),
          action: "chat_failed",
          organizationId: context.organizationId,
          ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
          route: sanitizeRoute(c.req.method, c.req.path),
          metadata: providerFailedMetadata(failure, failure !== "provider_unconfigured"),
          posture: "fail_open",
        });
      };
      const callChat = (chatProvider: ChatProvider) =>
        withTimeout((signal) =>
          chatProvider.chat({
            messages: body.messages,
            languageTag: language.bcp47,
            signal,
          }),
        );
      const recovered = await executeChatWithDemoRecovery({
        demoMode: deps.demoMode,
        attempt: () => callChat(provider),
        fallback: async () => {
          detail.fallbackDemo = true;
          usedLiveChat = false;
          return callChat(createDemoChatProvider());
        },
        onFirstFailure: async (error) => {
          detail.chatRetry = 1;
          await emitFirstChatFailure(error);
        },
      });
      let output = recovered.output;
      // X11 output guard: a live provider reply carrying a diagnosis claim,
      // a dosing/prescribing directive or leaked internal material is
      // replaced by the safe clinician-review reply before provenance,
      // audit or the client ever see it. Demo fixture and deterministic
      // safety replies are exempt (they are scripted, never model output).
      const outputGuard =
        output.provider === "demo-fixture" || output.provider === "deterministic-safety"
          ? { blocked: false, categories: [] as readonly string[] }
          : checkLiveChatOutput(output.text);
      if (outputGuard.blocked) {
        detail.outputGuardrail = true;
        output = {
          provider: "output-guardrail",
          model: "output-guard-v1",
          text: outputGuardSafeReply(language.bcp47),
        };
      }
      detail.provider = output.provider;
      detail.model = output.model;
      const provenance: ProvenanceRecord = {
        provider: output.provider,
        model: output.model,
        language: language.bcp47,
        consentId: body.consentId,
        timestamp: new Date().toISOString(),
        // The note follows the provider that actually answered (see retentionNoteFor): a live
        // provider on the demo domain gets the live note; scripted-degraded and demo-fallback
        // replies answer as demo-fixture and keep the fixture note.
        retentionNote: retentionNoteFor(output.provider),
      };
      if (body.caseId !== undefined) {
        await deps.store.appendProvenance(body.caseId, provenance);
      }

      // Chat egress audit before the reply leaves (fail-closed). The demo/degraded
      // fallback reports `provider_configured: false` (usedLiveChat); messages never audit.
      invokedEmissionAttempted = true;
      await emitCatalogueEvent(auditDeps, {
        ...actorForContext(context),
        action: "chat_invoked",
        organizationId: context.organizationId,
        ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
        route: sanitizeRoute(c.req.method, c.req.path),
        metadata: outputGuard.blocked
          ? {
              ...providerInvokedMetadata(usedLiveChat),
              output_guardrail_blocked: true,
              ...(outputGuard.categories.includes("diagnosis") ? { output_guard_diagnosis: true } : {}),
              ...(outputGuard.categories.includes("dosing") ? { output_guard_dosing: true } : {}),
              ...(outputGuard.categories.includes("leakage") ? { output_guard_leakage: true } : {}),
            }
          : providerInvokedMetadata(usedLiveChat),
        posture: "fail_closed",
      });

      const result = outputGuard.blocked
        ? {
            text: output.text,
            guard: {
              decision: "clinician_review" as const,
              reasons: [
                ...(guardDecision === undefined ? [] : [...guardDecision.reasons]),
                "output_guardrail_blocked",
              ],
            },
          }
        : guardDecision === undefined
          ? { text: output.text }
          : {
              text: output.text,
              guard: { decision: guardDecision.decision, reasons: [...guardDecision.reasons] },
            };

      if (idempotencyScope !== undefined && output.provider !== "demo-fixture") {
        providerIdempotencyCache.store(idempotencyScope, bodyFingerprint, { result, provenance });
      }

      status = 200;
      return c.json({ result, provenance }, 200);
    } catch (error) {
      status = error instanceof ApiError ? statusFor(error.code) : 500;
      const failure = providerFailureKey(error);
      if (!invokedEmissionAttempted && !chatFailedEmitted && failure !== undefined && auditContext !== undefined) {
        await emitCatalogueEvent(auditDeps, {
          ...actorForContext(auditContext),
          action: "chat_failed",
          organizationId: auditContext.organizationId,
          ...(auditCaseId === undefined ? {} : { caseId: auditCaseId }),
          route: sanitizeRoute(c.req.method, c.req.path),
          metadata: providerFailedMetadata(failure, failure !== "provider_unconfigured"),
          posture: "fail_open",
        });
      }
      throw error;
    } finally {
      deps.logger.log({ route: "/v1/chat", status, durationMs: Date.now() - started, ...detail });
    }
  });

}
