import { Hono } from "hono";
import { cors } from "hono/cors";
import { bundledRegistry, type FhirStore } from "@sancho/core";
import { ApiError, errorBody, statusFor } from "./errors.js";
import { ConfigError, type ProviderMode } from "./config.js";
import { createLogger } from "./logger.js";
import { requireTenantContext } from "./middleware/tenant.js";
import { createRateLimiter } from "./middleware/rate-limit.js";
import { createProviders } from "./providers/factory.js";
import { supportsRoute } from "./providers/router.js";
import type { DemoFixtures } from "./providers/demo.js";
import { registerCaseRoutes } from "./routes/cases.js";
import { registerFhirRoutes } from "./routes/fhir.js";
import { registerProviderRoutes } from "./routes/providers.js";
import { registerVoiceRoutes, type LiveKitOptions } from "./routes/voice.js";
import { MemoryCaseStore, type CaseStore } from "./store/case-store.js";
import { registerClinicRoutes } from "./clinic/routes.js";
import { ClinicKeyMissingError } from "./clinic/identity.js";
import type { ClinicRuntime } from "./clinic/runtime.js";

export interface AppOptions {
  readonly demoMode: boolean;
  /** The one browser origin allowed by CORS. Defaults to the local web dev server. */
  readonly webOrigin?: string;
  readonly jwtSecret?: string;
  readonly jwtIssuer?: string;
  readonly providerMode?: ProviderMode;
  readonly heyGenKey?: string;
  readonly openrouterKey?: string;
  /** LiveKit credentials. Without them the voice route reports `unconfigured` and the app runs in tap mode. */
  readonly livekit?: LiveKitOptions | null;
  /**
   * Ed25519 public keys trusted to sign clinician approvals. When this is non-empty, an
   * approval must carry a valid signature over the exact payload, or it is refused.
   */
  readonly trustedClinicianKeys?: readonly string[];
  /** Present only on a clinic box. It switches approval to local clinician keys. */
  readonly clinic?: ClinicRuntime;
}

export interface AppDeps {
  /** The Sarvam key from the environment. It is used only for the outbound auth header and never stored. */
  readonly sarvamKey?: string;
  readonly smallestKey?: string;
  /** The case store. Defaults to an in-memory store, so nothing is written to disk unless the caller passes one. */
  readonly store?: CaseStore;
  /** Replaces the HTTP client used by live provider adapters. */
  readonly fetch?: typeof fetch;
  readonly whisperApiKey?: string;
  readonly whisperApiUrl?: string;
  readonly heyGenKey?: string;
  readonly openrouterKey?: string;
  readonly now?: () => number;
  /** Replaces the demo fixtures. The default is the synthetic set in `fixtures/api`. */
  readonly fixtures?: DemoFixtures;
  /** Receives one JSON line per provider call. The default drops the lines. */
  readonly logSink?: (line: string) => void;
  /**
   * The box's FHIR store. Present only on a clinic box, where the routes are clinician-only; without it the
   * FHIR read/write surface is not mounted at all rather than answering from a store that vanishes on restart.
   */
  readonly fhirStore?: FhirStore;
}

const DEFAULT_WEB_ORIGIN = "http://127.0.0.1:5173";

export function createApp(options: AppOptions, deps: AppDeps = {}): Hono {
  const app = new Hono();
  const webOrigin = options.webOrigin ?? DEFAULT_WEB_ORIGIN;
  const jwtSecret = options.jwtSecret ?? "";
  if (!options.demoMode && jwtSecret.trim().length === 0) {
    throw new ConfigError("AUTH_JWT_SECRET is required when DEMO_MODE=false");
  }
  const auth = {
    jwtSecret,
    jwtIssuer: options.jwtIssuer ?? "sancho",
    now: deps.now,
  };
  const store = deps.store ?? new MemoryCaseStore();
  const { providers, configured, mode, supportedRoutes } = createProviders({
    demoMode: options.demoMode,
    providerMode: options.providerMode,
    sarvamKey: deps.sarvamKey,
    smallestKey: deps.smallestKey,
    whisperApiKey: deps.whisperApiKey,
    whisperApiUrl: deps.whisperApiUrl,
    heyGenKey: deps.heyGenKey,
    openrouterKey: deps.openrouterKey,
    fetch: deps.fetch,
    fixtures: deps.fixtures,
  });

  // Only the configured web origin gets an Access-Control-Allow-Origin header. Other origins get none.
  app.use(
    "/v1/*",
    cors({
      origin: (origin) => (origin === webOrigin ? origin : null),
      allowMethods: ["GET", "POST", "PUT", "DELETE"],
      allowHeaders: ["Content-Type", "Idempotency-Key", "Authorization"],
    }),
  );

  const requireTenant = requireTenantContext(options.demoMode, auth);
  for (const path of [
    "/v1/cases",
    "/v1/cases/*",
    "/v1/asr",
    "/v1/lid",
    "/v1/translate",
    "/v1/tts",
    "/v1/ocr",
    "/v1/extract",
    "/v1/chat",
    "/v1/voice/status",
    "/v1/voice/session",
  ]) {
    app.use(path, requireTenant);
  }

  app.get("/v1/health", (c) =>
    c.json({
      status: "ok",
      demoMode: options.demoMode,
      providers: { configured },
      ...(options.clinic === undefined ? {} : { clinic: options.clinic.health() }),
    }),
  );

  app.get("/v1/capabilities", (c) =>
    c.json({
      providerMode: mode,
      configured,
      supportedLanguages: bundledRegistry.flatMap((language) => {
        const capabilities = supportedRoutes.filter((route) => supportsRoute(route, language.tier));
        return capabilities.length === 0
          ? []
          : [{ bcp47: language.bcp47, tier: language.tier, capabilities }];
      }),
    }),
  );

  registerCaseRoutes(app, store, options.demoMode, auth, options.trustedClinicianKeys ?? [], options.clinic);
  registerVoiceRoutes(app, store, options.livekit ?? null, options.demoMode, auth);
  if (options.clinic !== undefined) registerClinicRoutes(app, options.clinic, store);
  if (options.clinic !== undefined && deps.fhirStore !== undefined) {
    registerFhirRoutes(app, deps.fhirStore, options.clinic, deps.now ?? Date.now);
  }
  registerProviderRoutes(app, {
    store,
    providers,
    registry: bundledRegistry,
    rateLimit: createRateLimiter(),
    logger: createLogger(deps.logSink ?? (() => undefined)),
    demoMode: mode === "demo",
    tenantDemoMode: options.demoMode,
    auth,
  });

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json(errorBody(error.code, error.fields), statusFor(error.code));
    }
    if (error instanceof ClinicKeyMissingError) {
      return c.json(errorBody("clinic_key_missing"), statusFor("clinic_key_missing"));
    }
    // The error object is not logged, so request content cannot leak through a stack trace.
    return c.json(errorBody("internal_error"), 500);
  });

  app.notFound((c) => c.json(errorBody("not_found"), 404));

  return app;
}
