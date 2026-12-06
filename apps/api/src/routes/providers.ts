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
  createUuidV4,
  type ApiRoute,
  type LanguageEntry,
  type Provenance as ProvenanceRecord,
} from "@sancho/core";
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
import { withTimeout } from "../providers/timeout.js";
import type { ProviderCall, ProviderSetOptions } from "../providers/types.js";
import type { CaseStore } from "../store/case-store.js";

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
  readonly logger: { log(entry: LogLine): void };
  readonly demoMode: boolean;
  readonly tenantDemoMode: boolean;
  readonly auth: TenantAuthOptions;
}

const RETENTION_DEMO = "Demo fixture. No provider was called and nothing left this machine.";
const RETENTION_LIVE = "Sent to the provider for this call only. The gateway keeps no copy. Provider terms apply.";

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
  spec: RouteSpec<Body, Result>,
): Promise<Response> {
  const started = Date.now();
  let status = 500;
  const detail: { provider?: string; model?: string; language?: string; consentFlags?: Record<string, boolean> } = {};

  try {
    const raw = await readBoundedJson(c.req.raw, spec.limit);

    const parsed = spec.request.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const body = parsed.data;

    if (!deps.rateLimit(clientAddress(c))) {
      throw new ApiError("rate_limited");
    }

    const context = readTenantContext(c, deps.tenantDemoMode, deps.auth);
    await requireCloudConsent(deps.store)(
      body.consentId,
      deps.tenantDemoMode ? undefined : context.organizationId,
    );
    detail.consentFlags = { cloud_processing: true };

    const language = selectLanguage(deps.registry, spec.route, body.languageTag);
    detail.language = language.bcp47;

    if (body.caseId !== undefined) {
      const owner = await deps.store.organizationFor(body.caseId);
      if (owner === undefined) {
        if (!deps.tenantDemoMode) throw new ApiError("not_found");
        requireTenantAction(context, "case_write", context.organizationId);
      } else {
        requireTenantAction(context, "case_write", owner);
      }
      if ((await deps.store.get(body.caseId)) === undefined) throw new ApiError("not_found");
    }

    const providers = deps.providers;
    if (providers === undefined || providers[spec.route] === undefined) {
      throw new ApiError("provider_unconfigured");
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
      retentionNote: deps.demoMode ? RETENTION_DEMO : RETENTION_LIVE,
    };
    if (body.caseId !== undefined) {
      await deps.store.appendProvenance(body.caseId, provenance);
    }

    const response = spec.response.safeParse({ result: output.result, provenance });
    if (!response.success) {
      throw new ApiError("provider_error");
    }

    status = 200;
    return c.json(response.data, 200);
  } catch (error) {
    status = error instanceof ApiError ? statusFor(error.code) : 500;
    throw error;
  } finally {
    deps.logger.log({ route: spec.template, status, durationMs: Date.now() - started, ...detail });
  }
}

/**
 * Registers the six provider routes. Each one answers from the provider set, which is fixtures in demo mode.
 */
export function registerProviderRoutes(app: Hono, deps: ProviderRouteDeps): void {
  app.post("/v1/asr", (c) =>
    runProviderRoute(c, deps, {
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
        return { provider: output.provider, model: output.model, result: { transcript: output.transcript } };
      },
    }),
  );

  app.post("/v1/lid", (c) =>
    runProviderRoute(c, deps, {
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
    runProviderRoute(c, deps, {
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
    runProviderRoute(c, deps, {
      template: "/v1/tts",
      route: "tts",
      limit: LIMITS.jsonBytes,
      request: TtsRequestSchema,
      response: TtsResponseSchema,
      run: async (providers, call, body) => {
        const tts = providers.tts;
        if (tts === undefined) throw new ApiError("provider_unconfigured");
        const output = await tts.speak({ ...call, text: body.text, fixtureId: body.fixtureId });
        return { provider: output.provider, model: output.model, result: { audioBase64: output.audioBase64 } };
      },
    }),
  );

  app.post("/v1/ocr", (c) =>
    runProviderRoute(c, deps, {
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
    runProviderRoute(c, deps, {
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
    const detail: { provider?: string; model?: string; language?: string; consentFlags?: Record<string, boolean> } = {};

    try {
      const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
      const parsed = ChatRequestSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
      }
      const body = parsed.data;

      if (!deps.rateLimit(clientAddress(c))) {
        throw new ApiError("rate_limited");
      }

      const context = readTenantContext(c, deps.tenantDemoMode, deps.auth);
      await requireCloudConsent(deps.store)(
        body.consentId,
        deps.tenantDemoMode ? undefined : context.organizationId,
      );
      detail.consentFlags = { cloud_processing: true };

      const language = selectLanguage(deps.registry, "chat", body.languageTag);
      detail.language = language.bcp47;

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

      const liveChat = deps.providers?.chat ?? (deps.openrouterKey ? createNemotronChatProvider({ apiKey: deps.openrouterKey }) : undefined);
      const provider = liveChat ?? createDemoChatProvider();
      const isLiveChat = !deps.demoMode && (deps.providers?.chat !== undefined || Boolean(deps.openrouterKey));
      const output = await withTimeout((signal) =>
        provider.chat({
          messages: body.messages,
          languageTag: language.bcp47,
          signal,
        }),
      );
      detail.provider = output.provider;
      detail.model = output.model;
      const provenance: ProvenanceRecord = {
        provider: output.provider,
        model: output.model,
        language: language.bcp47,
        consentId: body.consentId,
        timestamp: new Date().toISOString(),
        retentionNote: isLiveChat ? RETENTION_LIVE : RETENTION_DEMO,
      };
      if (body.caseId !== undefined) {
        await deps.store.appendProvenance(body.caseId, provenance);
      }

      status = 200;
      return c.json({ result: { text: output.text }, provenance }, 200);
    } catch (error) {
      status = error instanceof ApiError ? statusFor(error.code) : 500;
      throw error;
    } finally {
      deps.logger.log({ route: "/v1/chat", status, durationMs: Date.now() - started, ...detail });
    }
  });

}
