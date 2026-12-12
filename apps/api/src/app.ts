import { Hono } from "hono";
import { cors } from "hono/cors";
import { bundledRegistry } from "@sancho/core";
import { generateSigningKeyPair, type SigningKeyPair } from "@sancho/governance";
import { ApiError, errorBody, statusFor } from "./errors.js";
import { ConfigError, type ProviderMode } from "./config.js";
import { createLogger } from "./logger.js";
import { requireTenantContext } from "./middleware/tenant.js";
import { createRateLimiter } from "./middleware/rate-limit.js";
import { createProviders } from "./providers/factory.js";
import { supportsRoute } from "./providers/router.js";
import type { DemoFixtures } from "./providers/demo.js";
import { registerCaseRoutes } from "./routes/cases.js";
import { registerCrewRoutes } from "./routes/crew.js";
import { registerProviderRoutes } from "./routes/providers.js";
import { registerVoiceRoutes, type LiveKitOptions } from "./routes/voice.js";
import { CmekManager, type CmekEnvelope, type KmsKeyProvider } from "./crypto/cmek-manager.js";
import { registerScimRoutes } from "./routes/scim.js";
import { ScimListener, type ScimUserDirectory } from "./scim/scim-listener.js";
import { registerFamilyRoutes } from "./routes/family.js";
import { registerSharedRoutes } from "./routes/shared.js";
import type { FamilyAuditEmit } from "./family/audit.js";
import type { OptInReceiptSigning } from "./family/receipts.js";
import { MemoryProjectionSource, type SharedProjectionSource } from "./family/projections.js";
import { MemoryFamilyStore, type FamilyStore } from "./family/store.js";
import { MemoryCaseStore, type CaseStore } from "./store/case-store.js";
import { PostgresRlsCaseStore, type PostgresPool } from "./store/postgres-rls-store.js";

export interface AppOptions {
  readonly demoMode: boolean;
  /** The one browser origin allowed by CORS. Defaults to the local web dev server. */
  readonly webOrigin?: string;
  readonly jwtSecret?: string;
  readonly jwtIssuer?: string;
  readonly providerMode?: ProviderMode;
  readonly heyGenKey?: string;
  readonly openrouterKey?: string;
  readonly geminiKey?: string;
  readonly geminiModel?: string;
  /** Base URL of the optional dirgha-crew sidecar. Without it `POST /v1/crew/run` reports `provider_unconfigured`. */
  readonly dirghaCrewUrl?: string;
  /** LiveKit credentials. Without them the voice route reports `unconfigured` and the app runs in tap mode. */
  readonly livekit?: LiveKitOptions | null;
  /**
   * Ed25519 public keys trusted to sign clinician approvals. When this is non-empty, an
   * approval must carry a valid signature over the exact payload, or it is refused.
   */
  readonly trustedClinicianKeys?: readonly string[];
  /**
   * Ed25519 key pair that signs approval receipts. When unset, an ephemeral pair is generated for this
   * app instance: issued receipts still verify from their embedded public key, but the signing identity
   * does not survive a restart. Production deployments pin a key through the server configuration.
   */
  readonly receiptSigningKeyPair?: SigningKeyPair;
}

export interface AppDeps {
  /** The Sarvam key from the environment. It is used only for the outbound auth header and never stored. */
  readonly sarvamKey?: string;
  readonly smallestKey?: string;
  /** The case store. Defaults to an in-memory store, so nothing is written to disk unless the caller passes one. */
  readonly store?: CaseStore;
  /** Family/Share store (PR-2). Defaults to an in-memory store. */
  readonly familyStore?: FamilyStore;
  /** Shared-projection source (PR-4). Defaults to an empty fixture source (all projections 404). */
  readonly sharedProjectionSource?: SharedProjectionSource;
  /** Family audit emit seam (PR-5). Defaults to no-op; production injects the ledger sink. */
  readonly familyAuditEmit?: FamilyAuditEmit;
  /** Opt-in receipt signing seam (PR-5). Defaults to an ephemeral dev pair, labelled as such. */
  readonly optInReceiptSigning?: OptInReceiptSigning;
  /** Postgres pool used to build a PostgresRlsCaseStore when no explicit store is supplied. Cannot combine with `store`. */
  readonly postgresPool?: PostgresPool;
  /** Directory backing SCIM provisioning. Without one (or a listener) the SCIM routes report `provider_unconfigured`. */
  readonly scimDirectory?: ScimUserDirectory;
  /** Pre-built SCIM listener. Cannot be combined with `scimDirectory` or `onUserDeactivated`. */
  readonly scimListener?: ScimListener;
  /** Called when SCIM provisioning deactivates or deletes a user. Only applies with `scimDirectory`. */
  readonly onUserDeactivated?: (tenantId: string, userId: string) => Promise<void>;
  /** KMS provider for the CMEK envelope helper. Requires `cmekKeyId` and cannot combine with `cmek`. */
  readonly kms?: KmsKeyProvider;
  /** Pre-built CMEK manager. Requires `cmekKeyId` and cannot combine with `kms`. */
  readonly cmek?: CmekManager;
  /** Default CMEK key ID used by the envelope helper. Requires `kms` or `cmek`. */
  readonly cmekKeyId?: string;
  /** Replaces the HTTP client used by live provider adapters. */
  readonly fetch?: typeof fetch;
  readonly whisperApiKey?: string;
  readonly whisperApiUrl?: string;
  readonly wisprflowKey?: string;
  readonly wisprflowApiUrl?: string;
  readonly heyGenKey?: string;
  readonly openrouterKey?: string;
  readonly geminiKey?: string;
  readonly geminiModel?: string;
  /** Base URL of the optional dirgha-crew sidecar used by `POST /v1/crew/run`. */
  readonly dirghaCrewUrl?: string;
  readonly now?: () => number;
  /** Replaces the demo fixtures. The default is the synthetic set in `fixtures/api`. */
  readonly fixtures?: DemoFixtures;
  /** Receives one JSON line per provider call. The default drops the lines. */
  readonly logSink?: (line: string) => void;
}

const DEFAULT_WEB_ORIGIN = "http://127.0.0.1:5173";

/** Envelope helper bound to one CMEK key. Every operation fails closed when the key is inactive. */
export interface CmekEnvelopeHelper {
  readonly keyId: string;
  encrypt(plaintext: Buffer | string): Promise<CmekEnvelope>;
  decrypt(envelope: CmekEnvelope): Promise<Buffer>;
  rotate(envelope: CmekEnvelope, newKeyId: string): Promise<CmekEnvelope>;
}

const cmekHelpers = new WeakMap<object, CmekEnvelopeHelper>();

/** Returns the CMEK helper wired into an app created by `createApp`, or undefined when CMEK is unconfigured. */
export function getCmekHelper(app: Hono): CmekEnvelopeHelper | undefined {
  return cmekHelpers.get(app);
}

export function resolveCaseStore(deps: Pick<AppDeps, "store" | "postgresPool">): CaseStore {
  if (deps.store !== undefined && deps.postgresPool !== undefined) {
    throw new ConfigError("Provide either a case store or a Postgres pool, not both");
  }
  if (deps.store !== undefined) return deps.store;
  if (deps.postgresPool !== undefined) return new PostgresRlsCaseStore(deps.postgresPool);
  return new MemoryCaseStore();
}

export function resolveScimListener(
  deps: Pick<AppDeps, "scimDirectory" | "scimListener" | "onUserDeactivated">,
): ScimListener | null {
  if (deps.scimListener !== undefined && deps.scimDirectory !== undefined) {
    throw new ConfigError("Provide either a SCIM listener or a SCIM directory, not both");
  }
  if (deps.scimListener !== undefined && deps.onUserDeactivated !== undefined) {
    throw new ConfigError("onUserDeactivated requires a SCIM directory, not a pre-built listener");
  }
  if (deps.scimListener !== undefined) return deps.scimListener;
  if (deps.scimDirectory !== undefined) {
    return new ScimListener({ directory: deps.scimDirectory, onUserDeactivated: deps.onUserDeactivated });
  }
  return null;
}

export function resolveCmekHelper(
  deps: Pick<AppDeps, "cmek" | "kms" | "cmekKeyId">,
): CmekEnvelopeHelper | undefined {
  if (deps.cmek !== undefined && deps.kms !== undefined) {
    throw new ConfigError("Provide either a CMEK manager or a KMS provider, not both");
  }
  const keyId = deps.cmekKeyId?.trim() ?? "";
  if (deps.cmekKeyId !== undefined && keyId.length === 0) {
    throw new ConfigError("CMEK_KEY_ID must not be blank");
  }
  if (keyId.length === 0 && (deps.cmek !== undefined || deps.kms !== undefined)) {
    throw new ConfigError("CMEK_KEY_ID is required when a CMEK manager or KMS provider is configured");
  }
  if (keyId.length > 0 && deps.cmek === undefined && deps.kms === undefined) {
    throw new ConfigError("CMEK_KEY_ID requires a CMEK manager or KMS provider");
  }
  const manager = deps.cmek ?? (deps.kms !== undefined ? new CmekManager(deps.kms) : undefined);
  if (manager === undefined) return undefined;
  return {
    keyId,
    encrypt: (plaintext) => manager.encrypt(keyId, plaintext),
    decrypt: (envelope) => manager.decrypt(envelope),
    rotate: (envelope, newKeyId) => manager.rotate(envelope, newKeyId),
  };
}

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
  const store = resolveCaseStore(deps);
  const scimListener = resolveScimListener(deps);
  const cmekHelper = resolveCmekHelper(deps);
  if (cmekHelper !== undefined) {
    cmekHelpers.set(app, cmekHelper);
  }
  const { providers, configured, mode, supportedRoutes } = createProviders({
    demoMode: options.demoMode,
    providerMode: options.providerMode,
    sarvamKey: deps.sarvamKey,
    smallestKey: deps.smallestKey,
    whisperApiKey: deps.whisperApiKey,
    whisperApiUrl: deps.whisperApiUrl,
    wisprflowKey: deps.wisprflowKey,
    wisprflowApiUrl: deps.wisprflowApiUrl,
    heyGenKey: deps.heyGenKey,
    openrouterKey: deps.openrouterKey,
    geminiKey: deps.geminiKey ?? options.geminiKey,
    geminiModel: deps.geminiModel ?? options.geminiModel,
    fetch: deps.fetch,
    fixtures: deps.fixtures,
  });

  // Only the configured web origin gets an Access-Control-Allow-Origin header. Other origins get none.
  app.use(
    "/v1/*",
    cors({
      origin: (origin) => (origin === webOrigin ? origin : null),
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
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
    "/v1/crew/run",
    "/v1/voice/status",
    "/v1/voice/session",
    "/v1/family",
    "/v1/family/*",
    "/v1/shared/summary-for/*",
    "/v1/me/contribute-optins",
    "/v1/scim/v2",
    "/v1/scim/v2/*",
    "/scim/v2",
    "/scim/v2/*",
  ]) {
    app.use(path, requireTenant);
  }

  app.get("/v1/health", (c) =>
    c.json({
      status: "ok",
      demoMode: options.demoMode,
      providers: { configured },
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

  registerScimRoutes(app, scimListener, options.demoMode, auth);
  registerCaseRoutes(
    app,
    store,
    options.demoMode,
    auth,
    options.trustedClinicianKeys ?? [],
    options.receiptSigningKeyPair ?? generateSigningKeyPair(),
  );
  registerVoiceRoutes(app, store, options.livekit ?? null, options.demoMode, auth);
  const familyStore = deps.familyStore ?? new MemoryFamilyStore();
  registerFamilyRoutes(app, familyStore, options.demoMode, auth, {
    auditEmit: deps.familyAuditEmit,
    optInSigning: deps.optInReceiptSigning ?? { keys: generateSigningKeyPair(), label: "ephemeral-dev" },
  });
  registerSharedRoutes(app, familyStore, deps.sharedProjectionSource ?? new MemoryProjectionSource(), options.demoMode, auth, {
    auditEmit: deps.familyAuditEmit,
  });
  const rateLimit = createRateLimiter();
  const logger = createLogger(deps.logSink ?? (() => undefined));
  registerProviderRoutes(app, {
    store,
    providers,
    registry: bundledRegistry,
    rateLimit,
    logger,
    demoMode: mode === "demo",
    tenantDemoMode: options.demoMode,
    auth,
  });
  registerCrewRoutes(app, {
    store,
    crewUrl: deps.dirghaCrewUrl ?? options.dirghaCrewUrl,
    dirghaCrewUrl: deps.dirghaCrewUrl ?? options.dirghaCrewUrl,
    registry: bundledRegistry,
    rateLimit,
    logger,
    demoMode: options.demoMode,
    tenantDemoMode: options.demoMode,
    auth,
    fetch: deps.fetch,
  });

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json(errorBody(error.code, error.fields), statusFor(error.code));
    }
    // The error object is not logged, so request content cannot leak through a stack trace.
    return c.json(errorBody("internal_error"), 500);
  });

  app.notFound((c) => c.json(errorBody("not_found"), 404));

  return app;
}
