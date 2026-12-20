import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { matchedRoutes } from "hono/route";
import { bundledRegistry } from "@sancho/core";
import { generateSigningKeyPair, type SigningKeyPair } from "@sancho/governance";
import { ApiError, errorBody, statusFor } from "./errors.js";
import { ConfigError, type ProviderMode } from "./config.js";
import { createLogger } from "./logger.js";
import {
  createLedgerPlatformAuditSink,
  InMemoryAuditLedgerStore,
  JsonFileAuditLedgerStore,
  type AuditLedgerStore,
} from "./audit/audit-ledger.js";
import {
  createPlatformAuditEvent,
  type PlatformAuditAction,
  type PlatformAuditEvent,
  type PlatformAuditSink,
} from "./audit/platform-audit.js";
import { emitCatalogueEvent } from "./audit/catalogue-audit.js";
import { OidcConfigError, OidcVerifier } from "./middleware/auth.js";
import { createStepUpGuard, requireTenantContext, tenantContextFromClaims } from "./middleware/tenant.js";
import { createOriginGuard } from "./middleware/origin-guard.js";
import {
  createSecurityHeadersMiddleware,
  type CspMode,
} from "./middleware/security-headers.js";
import { createRateLimiter, parseTrustProxy } from "./middleware/rate-limit.js";
import { createRequestIdMiddleware } from "./middleware/request-id.js";
import { MetricsRegistry } from "./observability/metrics.js";
import {
  evaluateReadiness,
  type ReadinessProbes,
} from "./observability/readiness.js";
import { createProviders } from "./providers/factory.js";
import { supportsRoute } from "./providers/router.js";
import type { DemoFixtures } from "./providers/demo.js";
import { registerCaseRoutes } from "./routes/cases.js";
import { registerReviewRoutes } from "./routes/reviews.js";
import { MemoryReviewStore, type ReviewStore } from "./review/review-store.js";
import { registerDeletionRoutes } from "./routes/deletions.js";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  type DeletionRequestStore,
} from "./store/deletion-store.js";
import { PostgresDeletionRequestStore } from "./store/postgres-deletion-request-store.js";
import { registerCrewRoutes } from "./routes/crew.js";
import { registerProviderRoutes } from "./routes/providers.js";
import { registerVoiceRoutes, type LiveKitOptions } from "./routes/voice.js";
import { registerResearchRoutes } from "./routes/research.js";
import type { EvidenceBoardStore } from "./lab/board.js";
import { registerLabRoutes } from "./lab/routes.js";
import type { LabEngineDeps } from "./lab/service.js";
import {
  FileTraceSource,
  registerRegulatorRoutes,
  type AuditSink,
  type TraceSource,
} from "./routes/regulator.js";
import { registerCdsRoutes } from "./routes/cds.js";
import { registerAuditExportRoutes } from "./routes/audit.js";
import type { RuleOverrideLogStore } from "./cds/override-log.js";
import {
  JsonlAuditSink,
  createJsonlPlatformAuditSink,
  createLedgerFirstAuditSink,
} from "./regulator/ledger-sink.js";
import { loadPinnedBundleKey, type GuardrailDecisionTable } from "./regulator/bundle.js";
import {
  CmekManager,
  type CmekAadOptions,
  type CmekEnvelope,
  type KmsKeyProvider,
  type KmsRefusalSink,
} from "./crypto/cmek-manager.js";
import { MemoryAppointmentStore, type AppointmentStore } from "./appointments/store.js";
import { registerAppointmentRoutes } from "./appointments/routes.js";
import { registerFamilyRoutes } from "./routes/family.js";
import { registerSharedRoutes } from "./routes/shared.js";
import { registerSharedDeviceRoutes } from "./routes/shared-device.js";
import type { FamilyAuditEmit } from "./family/audit.js";
import type { OptInReceiptSigning } from "./family/receipts.js";
import { MemoryProjectionSource, type SharedProjectionSource } from "./family/projections.js";
import { MemoryFamilyStore, type FamilyStore } from "./family/store.js";
import { MemoryCaseStore, type CaseStore } from "./store/case-store.js";
import { PostgresRlsCaseStore, type PostgresPool } from "./store/postgres-rls-store.js";
import { AuthSessionStore, OidcLoginService } from "./auth/oidc-login.js";
import { MfaService } from "./auth/mfa.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { SmartService } from "./smart/service.js";
import { registerSmartRoutes } from "./smart/routes.js";
import type { SmartClient, SmartLaunchContext } from "./smart/config.js";

export interface AppOptions {
  readonly demoMode: boolean;
  /** Demo-only auto-consent for provider/chat routes (see config SANCHO_DEMO_AUTO_CONSENT). */
  readonly demoAutoConsent?: boolean;
  /** The one browser origin allowed by CORS. Defaults to the local web dev server. */
  readonly webOrigin?: string;
  /** CSP rollout mode for the API header class. Defaults to report-only in demo, enforce in live. */
  readonly cspMode?: CspMode;
  /** Send HSTS. Defaults to whether webOrigin is https. */
  readonly deployedHttps?: boolean;
  /**
   * W6: trust `X-Forwarded-For` for rate-limit keys, but only from a loopback socket peer (the
   * trusted local reverse proxy). Defaults to the `TRUST_PROXY` env value (`"true"` only), else false.
   */
  readonly trustProxy?: boolean;
  /**
   * X3: enable the privacy-safe aggregate metrics endpoint (`GET /v1/metrics`).
   * Defaults to the `SANCHO_METRICS_ENABLED` env value (`"true"` only), else false
   * (endpoint answers 404). Metrics carry counts by route template/status class
   * and duration buckets only — never request ids, paths with identifiers, or PHI.
   */
  readonly metricsEnabled?: boolean;
  readonly jwtSecret?: string;
  readonly jwtIssuer?: string;
  /**
   * X5 OIDC: issuer base URL. When set it is the expected `iss` for asymmetric
   * tokens and (without `oidcJwksJson`) the discovery base for the JWKS.
   */
  readonly oidcIssuerUrl?: string;
  /** X5 OIDC: inline JWKS JSON (public keys only), parsed eagerly — a bad JWKS throws ConfigError here. */
  readonly oidcJwksJson?: string;
  /** X5 OIDC: required `aud` for asymmetric tokens when set. */
  readonly oidcAudience?: string;
  /** X5 OIDC: dotted claim path carrying roles (default `roles`, e.g. `realm_access.roles`). */
  readonly oidcRolesClaim?: string;
  /** X5 OIDC: dotted claim path carrying the organization id (default `organizationId`). */
  readonly oidcOrgClaim?: string;
  /** Browser OIDC login client id (public). Enables Authorization Code + PKCE login when set with oidcIssuerUrl. */
  readonly oidcClientId?: string;
  /** OIDC login client secret (confidential clients); read from env and never stored/logged. */
  readonly oidcClientSecret?: string;
  /** OIDC callback URL; defaults to `${webOrigin}/v1/auth/callback`. */
  readonly oidcRedirectUri?: string;
  /** OIDC login scopes; defaults to `openid profile email`. */
  readonly oidcScopes?: string;
  /** Browser session lifetime in seconds (default 3600). */
  readonly sessionTtlSeconds?: number;
  /** Require MFA `amr` claim or a live step-up token on sensitive actions. */
  readonly mfaRequired?: boolean;
  /** SMART on FHIR launch configuration (client registrations, launch contexts, issuer/audience). */
  readonly smart?: {
    readonly issuer: string;
    readonly fhirBaseUrl: string;
    readonly clients: readonly SmartClient[];
    readonly launchContexts?: Readonly<Record<string, SmartLaunchContext>>;
    readonly standalonePatientId?: string;
  };
  readonly providerMode?: ProviderMode;
  readonly heyGenKey?: string;
  readonly openrouterKey?: string;
  readonly nebiusKey?: string;
  readonly nebiusModel?: string;
  readonly geminiKey?: string;
  readonly geminiModel?: string;
  /** Base URL of the optional dirgha-crew sidecar. Without it `POST /v1/crew/run` reports `provider_unconfigured`. */
  readonly dirghaCrewUrl?: string;
  /** Shared bearer token forwarded to the dirgha-crew sidecar when it requires one (F2). */
  readonly crewAuthToken?: string;
  /** LiveKit credentials. Without them the voice route reports `unconfigured` and the app runs in tap mode. */
  readonly livekit?: LiveKitOptions | null;
  /**
   * Ed25519 public keys trusted to sign clinician approvals. When this is non-empty, an
   * approval must carry a valid signature over the exact payload, or it is refused. In live
   * mode (`demoMode: false`) a valid signature is required even when this list is empty —
   * no signature can verify against an empty list, so live approvals fail closed until keys
   * are pinned (R3). Demo mode with an empty list keeps the unsigned demo path.
   */
  readonly trustedClinicianKeys?: readonly string[];
  /**
   * Ed25519 key pair that signs approval receipts. When unset, an ephemeral pair is generated for this
   * app instance: issued receipts still verify from their embedded public key, but the signing identity
   * does not survive a restart. Production deployments pin a key through the server configuration.
   */
  readonly receiptSigningKeyPair?: SigningKeyPair;
  /**
   * Ed25519 public keys trusted to sign clinical pack-review records. Live mode
   * fails closed without a pinned key; demo mode accepts self-consistent embedded
   * keys when the list is empty.
   */
  readonly trustedReviewerKeys?: readonly string[];
}

export interface AppDeps {
  /** The Sarvam key from the environment. It is used only for the outbound auth header and never stored. */
  readonly sarvamKey?: string;
  readonly smallestKey?: string;
  /** The case store. Defaults to an in-memory store, so nothing is written to disk unless the caller passes one. */
  readonly store?: CaseStore;
  /** Persisted clinician pack-review records. Defaults to an in-memory store. */
  readonly reviewStore?: ReviewStore;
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
  /** The appointment store. Defaults to an in-memory store, so nothing is written to disk unless the caller passes one. */
  readonly appointments?: AppointmentStore;
  /**
   * The deletion-request register. Defaults to an in-memory store, so nothing is written to disk unless the caller
   * passes one or a `deletionStoreFile`. Cannot combine with `deletionStoreFile`.
   */
  readonly deletionStore?: DeletionRequestStore;
  /** JSON file backing the deletion-request register when no explicit `deletionStore` is supplied. Cannot combine with it. */
  readonly deletionStoreFile?: URL;
  /**
   * Postgres pool used to build a `PostgresDeletionRequestStore` when no explicit `deletionStore` is supplied.
   * Cannot combine with `deletionStore` or `deletionStoreFile`. The pool's database must already carry
   * `deploy/db/deletion-requests.sql` (FORCE RLS keyed on the `app.tenant_id` GUC this store sets).
   */
  readonly deletionPostgresPool?: PostgresPool;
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
  readonly nebiusKey?: string;
  readonly nebiusModel?: string;
  readonly geminiKey?: string;
  readonly geminiModel?: string;
  /** Base URL of the optional dirgha-crew sidecar used by `POST /v1/crew/run`. */
  readonly dirghaCrewUrl?: string;
  /** Shared bearer token forwarded to the dirgha-crew sidecar when it requires one (F2). */
  readonly crewAuthToken?: string;
  /**
   * Synthetic Lab engine overrides for `POST /v1/lab/brief` (retriever, corpus,
   * twin decider/threshold, snapshot builder). Supplying this (or
   * `labPseudonymSecret`) configures the route; with neither, the route reports
   * `provider_unconfigured` after tenant auth, like the crew route.
   */
  readonly labEngine?: Partial<LabEngineDeps>;
  /**
   * Pseudonym secret for Lab briefs. Resolution in the route: `labEngine.pseudonymSecret`,
   * then this field, then `SANCHO_LAB_PSEUDONYM_SECRET`. Configured-but-blank
   * fails closed with 500; there is no JWT-secret fallback.
   */
  readonly labPseudonymSecret?: string;
  /**
   * Ed25519 key pair signing Lab evidence packs on released briefs. When unset
   * and the Lab is configured (`labEngine` or `labPseudonymSecret` supplied), an
   * ephemeral pair is generated for this app instance — packs verify under it
   * while the app lives, but the signing identity does not survive a restart.
   * Pin this in real deployments, like `receiptSigningKeyPair`.
   */
  readonly labPackKeyPair?: SigningKeyPair;
  /**
   * Store for Lab evidence-board records. Defaults to a process-local in-memory
   * store created by the Lab route registration when unset.
   */
  readonly labBoardStore?: EvidenceBoardStore;
  readonly now?: () => number;
  /** Replaces the demo fixtures. The default is the synthetic set in `fixtures/api`. */
  readonly fixtures?: DemoFixtures;
  /** Receives one JSON line per provider call. The default drops the lines. */
  readonly logSink?: (line: string) => void;
  /**
   * Receives platform audit events that have no surviving case-bound trail (`authn_failed`,
   * `case_deleted`, and the E5 PR3 catalogue rows). Every such event is also written to the audit ledger first
   * (see `auditLedger`); this sink is the legacy notification/collector half. Defaults to
   * an in-memory collector readable via `platformAuditEventsFor(app)`.
   */
  readonly platformAudit?: PlatformAuditSink;
  /**
   * Dual-Surface regulator endpoints override. When unset, regulator trace
   * events ride the unified ledger-first platform sink above (single
   * emission path); supplying this replaces that adapter (test/embedder seam).
   */
  readonly auditSink?: AuditSink;
  /** Trace source for `GET /v1/regulator/trace`. Defaults: env file dir, else labelled synthetic fixture. */
  readonly traceSource?: TraceSource;
  /** Decision table for signed regulator bundles. Defaults to the bundled synthetic fixture table. */
  readonly guardrailDecisionTable?: GuardrailDecisionTable;
  readonly regulatorBundleKeyPair?: SigningKeyPair;
  readonly regulatorBundleKeyLabel?: string;
  /**
   * Per-tenant hash-chained audit ledger (E5 PR2). Defaults to an in-memory ledger
   * readable via `auditLedgerFor(app)`; embedders pass e.g. `JsonFileAuditLedgerStore`
   * for durability. A Postgres ledger backend is deferred (see audit-ledger.ts).
   */
  readonly auditLedger?: AuditLedgerStore;
  /**
   * SA11 clinician override log for CDS cards. Defaults to an in-memory store;
   * the standalone server wires a JSON file store for durable case-store kinds.
   */
  readonly overrideLogStore?: RuleOverrideLogStore;
  /**
   * X3 readiness probe overrides (tests/embedders). Each override replaces the
   * backend's own writable probe for `GET /v1/ready`; a throwing override reads
   * as not-writable. Unset overrides use the store/ledger probes (or the read
   * fallback) in `observability/readiness.ts`.
   */
  readonly readinessProbes?: ReadinessProbes;
  /** Optional pre-built SMART service (tests/embedders); otherwise built from AppOptions.smart. */
  readonly smart?: SmartService;
}

const DEFAULT_WEB_ORIGIN = "http://127.0.0.1:5173";

/** Envelope helper bound to one CMEK key. Every operation fails closed when the key is inactive. */
export interface CmekEnvelopeHelper {
  readonly keyId: string;
  encrypt(plaintext: Buffer | string, options?: CmekAadOptions): Promise<CmekEnvelope>;
  decrypt(envelope: CmekEnvelope, options?: CmekAadOptions): Promise<Buffer>;
  rotate(envelope: CmekEnvelope, newKeyId: string, options?: CmekAadOptions): Promise<CmekEnvelope>;
}

const cmekHelpers = new WeakMap<object, CmekEnvelopeHelper>();

/** Returns the CMEK helper wired into an app created by `createApp`, or undefined when CMEK is unconfigured. */
export function getCmekHelper(app: Hono): CmekEnvelopeHelper | undefined {
  return cmekHelpers.get(app);
}

const platformAuditCollectors = new WeakMap<object, PlatformAuditEvent[]>();

/**
 * Platform audit events collected by the default in-memory sink for an app created by
 * `createApp`. Empty when a custom `platformAudit` sink was supplied (events went there).
 */
export function platformAuditEventsFor(app: Hono): readonly PlatformAuditEvent[] {
  return platformAuditCollectors.get(app) ?? [];
}

const auditLedgers = new WeakMap<object, AuditLedgerStore>();

/** The audit ledger wired into an app created by `createApp`, or undefined for a foreign app object. */
export function auditLedgerFor(app: Hono): AuditLedgerStore | undefined {
  return auditLedgers.get(app);
}

const metricsRegistries = new WeakMap<object, MetricsRegistry>();

/** The metrics registry wired into an app created by `createApp`, or undefined for a foreign app object. */
export function metricsFor(app: Hono): MetricsRegistry | undefined {
  return metricsRegistries.get(app);
}

export function resolveCaseStore(deps: Pick<AppDeps, "store" | "postgresPool">): CaseStore {
  if (deps.store !== undefined && deps.postgresPool !== undefined) {
    throw new ConfigError("Provide either a case store or a Postgres pool, not both");
  }
  if (deps.store !== undefined) return deps.store;
  if (deps.postgresPool !== undefined) return new PostgresRlsCaseStore(deps.postgresPool);
  return new MemoryCaseStore();
}

/**
 * Family audit adapter (step 12 prep): maps catalogue-typed family events
 * onto the unified ledger-first platform sink — the single emission path.
 * Hashed refs only: actorRefHash rides as actorId, subjectRefHash as the
 * opaque caseId slot; scope/toggle ride as boolean metadata. Fail-closed:
 * a ledger failure propagates to the family routes' 500 mapping.
 */
function createFamilyAuditAdapter(platformAudit: PlatformAuditSink, now: () => number): FamilyAuditEmit {
  return async (event) => {
    await emitCatalogueEvent(
      { platformAudit, now },
      {
        actorType: "system",
        actorId: event.actorRefHash,
        action: `family_${event.action}` as PlatformAuditAction,
        ...(event.organizationId !== undefined ? { organizationId: event.organizationId } : {}),
        caseId: event.subjectRefHash,
        route: "/v1/family",
        metadata: {
          outcome: event.outcome,
          scope_caregiver: event.scope === "caregiver",
          scope_friend: event.scope === "friend",
          scope_consultant: event.scope === "consultant",
          toggle_care_research: event.toggle === "careResearch",
          toggle_screening_test: event.toggle === "screeningTest",
          toggle_family_cascade_invite: event.toggle === "familyCascadeInvite",
        },
        posture: "fail_closed",
      },
    );
  };
}

export function resolveAppointmentStore(deps: Pick<AppDeps, "appointments">): AppointmentStore {
  if (deps.appointments !== undefined) return deps.appointments;
  return new MemoryAppointmentStore();
}

export function resolveDeletionRequestStore(
  deps: Pick<AppDeps, "deletionStore" | "deletionStoreFile" | "deletionPostgresPool">,
): DeletionRequestStore {
  if (deps.deletionStore !== undefined && deps.deletionStoreFile !== undefined) {
    throw new ConfigError("Provide either a deletion request store or a deletion store file, not both");
  }
  if (deps.deletionStore !== undefined && deps.deletionPostgresPool !== undefined) {
    throw new ConfigError("Provide either a deletion request store or a Postgres pool, not both");
  }
  if (deps.deletionStoreFile !== undefined && deps.deletionPostgresPool !== undefined) {
    throw new ConfigError("Provide either a deletion store file or a Postgres pool, not both");
  }
  if (deps.deletionStore !== undefined) return deps.deletionStore;
  if (deps.deletionStoreFile !== undefined) return new JsonFileDeletionRequestStore(deps.deletionStoreFile);
  if (deps.deletionPostgresPool !== undefined) return new PostgresDeletionRequestStore(deps.deletionPostgresPool);
  return new MemoryDeletionRequestStore();
}

export function resolveCmekHelper(
  deps: Pick<AppDeps, "cmek" | "kms" | "cmekKeyId">,
  onKmsRefusal?: KmsRefusalSink,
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
  // A pre-built `cmek` manager carries its own refusal sink; the app-level
  // KMS catalogue sink (E5 PR3) applies to a manager built here from `kms`.
  const manager =
    deps.cmek ?? (deps.kms !== undefined ? new CmekManager(deps.kms, onKmsRefusal) : undefined);
  if (manager === undefined) return undefined;
  return {
    keyId,
    encrypt: (plaintext, options) => manager.encrypt(keyId, plaintext, options),
    decrypt: (envelope, options) => manager.decrypt(envelope, options),
    rotate: (envelope, newKeyId, options) => manager.rotate(envelope, newKeyId, options),
  };
}

export function createApp(options: AppOptions, deps: AppDeps = {}): Hono {
  const app = new Hono();
  const webOrigin = options.webOrigin ?? DEFAULT_WEB_ORIGIN;
  const jwtSecret = options.jwtSecret ?? "";
  const oidcIssuerUrl = (options.oidcIssuerUrl ?? "").trim();
  const oidcJwksJson = options.oidcJwksJson ?? "";
  const oidcConfigured = oidcIssuerUrl.length > 0 || oidcJwksJson.trim().length > 0;
  if (!options.demoMode && jwtSecret.trim().length === 0 && !oidcConfigured) {
    throw new ConfigError(
      "AUTH_JWT_SECRET is required when DEMO_MODE=false (or configure OIDC_ISSUER_URL / OIDC_JWKS_JSON)",
    );
  }
  // X5: build the JWKS verifier eagerly so a bad inline JWKS refuses startup
  // (fail closed) rather than failing the first request. Remote discovery is
  // lazy (deps.fetch is reused) and fails closed per-request. The expected
  // issuer is the OIDC issuer URL when set, else the shared-secret issuer.
  let oidcVerifier: OidcVerifier | undefined;
  if (oidcConfigured) {
    try {
      oidcVerifier = new OidcVerifier({
        issuer: oidcIssuerUrl.length > 0 ? oidcIssuerUrl : (options.jwtIssuer ?? "sancho"),
        audience: options.oidcAudience,
        jwksJson: oidcJwksJson.trim().length > 0 ? oidcJwksJson : undefined,
        issuerUrl: oidcIssuerUrl.length > 0 ? oidcIssuerUrl : undefined,
        fetch: deps.fetch,
        now: deps.now,
      });
    } catch (error) {
      if (error instanceof OidcConfigError) throw new ConfigError(error.message);
      throw error;
    }
  }
  let login: OidcLoginService | undefined;
  if (oidcIssuerUrl.length > 0 && (options.oidcClientId ?? "").trim().length > 0) {
    try {
      login = new OidcLoginService({
        issuer: oidcIssuerUrl,
        issuerUrl: oidcIssuerUrl,
        clientId: (options.oidcClientId ?? "").trim(),
        ...(options.oidcClientSecret !== undefined && options.oidcClientSecret.trim().length > 0
          ? { clientSecret: options.oidcClientSecret }
          : {}),
        redirectUri: (options.oidcRedirectUri ?? "").trim() || `${webOrigin}/v1/auth/callback`,
        ...(options.oidcScopes !== undefined ? { scopes: options.oidcScopes } : {}),
        ...(oidcJwksJson.trim().length > 0 ? { jwksJson: oidcJwksJson } : {}),
        fetch: deps.fetch,
        now: deps.now,
        sessionTtlMs: (options.sessionTtlSeconds ?? 3600) * 1000,
        sessions: new AuthSessionStore({ now: deps.now }),
        mapClaims: (claims) =>
          tenantContextFromClaims(claims, true, options.oidcOrgClaim, options.oidcRolesClaim),
      });
    } catch (error) {
      if (error instanceof OidcConfigError) throw new ConfigError(error.message);
      throw error;
    }
  }
  const mfa = new MfaService({ now: deps.now });
  const auth = {
    jwtSecret,
    jwtIssuer: options.jwtIssuer ?? "sancho",
    oidcVerifier,
    oidcOrgClaim: options.oidcOrgClaim,
    oidcRolesClaim: options.oidcRolesClaim,
    ...(login === undefined ? {} : { sessions: login.sessions }),
    mfa,
    mfaRequired: options.mfaRequired === true,
    now: deps.now,
  };
  const smart =
    deps.smart ??
    (options.smart === undefined
      ? undefined
      : new SmartService({
          issuer: options.smart.issuer,
          fhirBaseUrl: options.smart.fhirBaseUrl,
          clients: options.smart.clients,
          ...(options.smart.launchContexts === undefined ? {} : { launchContexts: options.smart.launchContexts }),
          ...(options.smart.standalonePatientId === undefined ? {} : { standalonePatientId: options.smart.standalonePatientId }),
          now: deps.now,
        }));
  const store = resolveCaseStore(deps);
  const appointments = resolveAppointmentStore(deps);
  const deletionStore = resolveDeletionRequestStore(deps);
  // Audit sink/ledger first (E5 PR3): the CMEK helper's KMS refusal kinds are
  // catalogue platform events (`kms_key_unavailable`/`kms_key_revoked`),
  // ledger-mirrored by the same PR2 sink composition as every other row.
  const auditLedger: AuditLedgerStore = deps.auditLedger ?? new InMemoryAuditLedgerStore();
  auditLedgers.set(app, auditLedger);
  const collectedPlatformAudit: PlatformAuditEvent[] = [];
  // Step-8 sink unification: SANCHO_AUDIT_LEDGER_PATH (env, read at creation)
  // makes the JSONL journal the legacy half of this ONE ledger-first
  // composition (explicit deps.platformAudit still wins). Regulator trace
  // events emit through createLedgerFirstAuditSink over `platformAudit`
  // below — never a second sink. Unset env keeps the in-memory collector.
  const auditLedgerPath = process.env.SANCHO_AUDIT_LEDGER_PATH?.trim() ?? "";
  // W13: server.ts consumes a non-blank SANCHO_AUDIT_LEDGER_PATH as the
  // JsonFileAuditLedgerStore file for any case-store kind. The same file must
  // not also serve as the append-only JSONL journal below (whole-file JSON
  // rewrite vs JSONL append would corrupt the ledger on the next load), so
  // when an explicit file ledger already owns that exact path the ledger-first
  // composition writes the ledger only. A distinct env path, or no explicit
  // file ledger, keeps the legacy JSONL behaviour.
  const auditLedgerPathOwnedByFileLedger =
    auditLedgerPath !== "" &&
    deps.auditLedger instanceof JsonFileAuditLedgerStore &&
    resolve(auditLedgerPath) === fileURLToPath(deps.auditLedger.fileUrl);
  const legacyPlatformAudit: PlatformAuditSink =
    deps.platformAudit ??
    (auditLedgerPath !== "" && !auditLedgerPathOwnedByFileLedger
      ? createJsonlPlatformAuditSink(new JsonlAuditSink(auditLedgerPath))
      : (event) => {
          collectedPlatformAudit.push(event);
        });
  platformAuditCollectors.set(app, collectedPlatformAudit);
  // PR2: the ledger is written first (system of record), then the PR1 sink is notified.
  const platformAudit: PlatformAuditSink = createLedgerPlatformAuditSink(auditLedger, legacyPlatformAudit);
  const serverNow = (): number => (deps.now ?? Date.now)();
  const cmekHelper = resolveCmekHelper(deps, async (kind) => {
    await platformAudit(
      createPlatformAuditEvent({
        now: serverNow,
        actorType: "system",
        actorId: "sancho-cmek",
        action: kind === "encrypt_denied" ? "kms_key_unavailable" : "kms_key_revoked",
        metadata: {
          encrypt_denied: kind === "encrypt_denied",
          decrypt_denied: kind === "decrypt_denied",
        },
      }),
    );
  });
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
    heyGenKey: deps.heyGenKey ?? options.heyGenKey,
    openrouterKey: deps.openrouterKey ?? options.openrouterKey,
    nebiusKey: deps.nebiusKey ?? options.nebiusKey,
    nebiusModel: deps.nebiusModel ?? options.nebiusModel,
    geminiKey: deps.geminiKey ?? options.geminiKey,
    geminiModel: deps.geminiModel ?? options.geminiModel,
    fetch: deps.fetch,
    fixtures: deps.fixtures,
  });

  // X3: request-id propagation is outermost on `/v1/*` so every response (incl.
  // errors) carries `X-Request-Id` and structured logs inherit it via ALS; the
  // metrics recorder times the downstream chain. Neither touches request bodies.
  app.use("/v1/*", createRequestIdMiddleware());
  const metrics = new MetricsRegistry(serverNow);
  metricsRegistries.set(app, metrics);
  const metricsEnabled =
    options.metricsEnabled ?? (process.env.SANCHO_METRICS_ENABLED ?? "").trim().toLowerCase() === "true";
  app.use("/v1/*", async (c, next) => {
    const started = serverNow();
    await next();
    // Only a matched endpoint route contributes its template; middleware matches
    // (ALL) and not-found requests contribute `undefined` -> the registry's
    // `unmatched` bucket, so concrete request paths never reach metrics.
    const routeTemplate = matchedRoutes(c)
      .filter((route) => route.method !== "ALL" && route.path.startsWith("/v1/"))
      .at(-1)?.path;
    metrics.record(routeTemplate, c.res.status, serverNow() - started);
  });

  // Only the configured web origin gets an Access-Control-Allow-Origin header. Other origins get none.
  app.use(
    "/v1/*",
    cors({
      origin: (origin) => (origin === webOrigin ? origin : null),
      credentials: false,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
      allowHeaders: ["Content-Type", "Idempotency-Key", "Authorization", "X-Request-Id", "X-Step-Up-Token"],
      exposeHeaders: ["X-Request-Id"],
      maxAge: 600,
    }),
  );

  // Order is part of the design: request-id/metrics -> CORS -> security headers -> origin guard -> tenant auth.
  const cspMode: CspMode = options.cspMode ?? (options.demoMode ? "report-only" : "enforce");
  const deployedHttps = options.deployedHttps ?? webOrigin.startsWith("https://");
  const apiSecurityHeaders = createSecurityHeadersMiddleware("api", { mode: cspMode, deployedHttps });
  app.use("/v1/*", apiSecurityHeaders);
  app.use("/v1/*", createOriginGuard(webOrigin));

  const requireTenant = requireTenantContext(options.demoMode, auth, async (reason, route) => {
    await platformAudit(
      createPlatformAuditEvent({
        now: serverNow,
        actorType: "system",
        actorId: "unauthenticated",
        action: "authn_failed",
        route,
        metadata: { expired: reason === "expired", bad_signature: reason === "bad_signature", wrong_issuer: reason === "wrong_issuer", malformed: reason === "malformed" },
      }),
    );
  });
  for (const path of [
    "/v1/appointments",
    "/v1/appointments/*",
    "/v1/cases",
    "/v1/cases/*",
    "/v1/reviews",
    "/v1/reviews/*",
    "/v1/deletion-requests",
    "/v1/deletion-requests/*",
    "/v1/deletions",
    "/v1/deletions/*",
    "/v1/asr",
    "/v1/asr/stream",
    "/v1/lid",
    "/v1/translate",
    "/v1/tts",
    "/v1/ocr",
    "/v1/extract",
    "/v1/chat",
    "/v1/crew/run",
    "/v1/voice/status",
    "/v1/voice/session",
    "/v1/research/briefs",
    "/v1/lab/brief",
    "/v1/lab/boards/*",
    "/v1/audit/events",
    "/v1/audit/export",
    "/v1/regulator/trace",
    "/v1/regulator/bundle",
    "/v1/cds-services",
    "/v1/cds-services/*",
    "/v1/cds/overrides",
    "/v1/family",
    "/v1/family/*",
    "/v1/shared/summary-for/*",
    "/v1/me/contribute-optins",
    "/v1/me/export",
    "/v1/me/data",
    "/v1/me/proxy-consent",
    "/v1/device/lock",
    "/v1/device/handover",
  ]) {
    app.use(path, requireTenant);
  }
  app.use("/v1/*", createStepUpGuard(options.demoMode, auth));
  registerAuthRoutes(app, {
    demoMode: options.demoMode,
    auth,
    ...(login === undefined ? {} : { login }),
    mfa,
    mfaRequired: options.mfaRequired === true,
    webOrigin,
    now: deps.now,
  });
  if (smart !== undefined) registerSmartRoutes(app, smart);

  // X3 split: `/v1/health` is liveness only (process up; body shape unchanged for
  // existing probes), `/v1/ready` is readiness (store+ledger writable, providers
  // reported as booleans — see observability/readiness.ts).
  app.get("/v1/health", (c) =>
    c.json({
      status: "ok",
      demoMode: options.demoMode,
      providers: { configured },
    }),
  );

  app.get("/v1/ready", async (c) => {
    const result = await evaluateReadiness({
      store,
      ledger: auditLedger,
      providersConfigured: configured,
      probes: deps.readinessProbes,
    });
    return c.json(
      {
        status: result.ready ? "ready" : "not_ready",
        ready: result.ready,
        demoMode: options.demoMode,
        checks: result.checks,
      },
      result.ready ? 200 : 503,
    );
  });

  // X3: privacy-safe aggregate metrics, env/option-gated (default off -> 404).
  app.get("/v1/metrics", (c) => {
    if (!metricsEnabled) return c.json(errorBody("not_found"), 404);
    return c.json({ enabled: true, ...metrics.snapshot() });
  });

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

  // W6: one proxy-trust resolution for every limiter key. Explicit option wins, else the
  // TRUST_PROXY env seam read at creation (the standalone unit sets it); `clientAddress` still
  // only honours X-Forwarded-For from a loopback socket peer. The case/deletion write limiter is
  // separate from the provider limiter below, so a burst of provider calls cannot lock out record
  // writes (or vice versa); both maps are capped (see createRateLimiter).
  const trustProxy = options.trustProxy ?? parseTrustProxy(process.env.TRUST_PROXY);
  const rateLimit = createRateLimiter();
  const caseRateLimit = createRateLimiter();
  const reviewStore = deps.reviewStore ?? new MemoryReviewStore();
  registerCaseRoutes(
    app,
    store,
    options.demoMode,
    auth,
    options.trustedClinicianKeys ?? [],
    options.receiptSigningKeyPair ?? generateSigningKeyPair(),
    platformAudit,
    auditLedger,
    mode,
    caseRateLimit,
    trustProxy,
    deletionStore,
    reviewStore,
    options.trustedReviewerKeys ?? [],
  );
  registerReviewRoutes(app, {
    store: reviewStore,
    demoMode: options.demoMode,
    auth,
    trustedReviewerKeys: options.trustedReviewerKeys ?? [],
  });
  registerDeletionRoutes(
    app,
    store,
    deletionStore,
    options.demoMode,
    auth,
    {
      platformAudit,
      auditLedger,
      now: serverNow,
    },
    { rateLimit: caseRateLimit, trustProxy },
  );
  registerAppointmentRoutes(app, appointments, options.demoMode, auth, {
    platformAudit,
    auditLedger,
    now: serverNow,
  });
  registerVoiceRoutes(app, store, options.livekit ?? null, options.demoMode, auth, platformAudit, auditLedger, serverNow);
  registerResearchRoutes(app, {
    store,
    demoMode: options.demoMode,
    auth,
    platformAudit,
    auditLedger,
    now: serverNow,
  });
  const familyStore = deps.familyStore ?? new MemoryFamilyStore();
  registerFamilyRoutes(app, familyStore, options.demoMode, auth, {
    auditEmit: deps.familyAuditEmit ?? createFamilyAuditAdapter(platformAudit, serverNow),
    optInSigning: deps.optInReceiptSigning ?? { keys: generateSigningKeyPair(), label: "ephemeral-dev" },
  });
  registerSharedRoutes(app, familyStore, deps.sharedProjectionSource ?? new MemoryProjectionSource(), options.demoMode, auth, {
    auditEmit: deps.familyAuditEmit ?? createFamilyAuditAdapter(platformAudit, serverNow),
  });
  registerSharedDeviceRoutes(app, {
    store,
    deletionStore,
    demoMode: options.demoMode,
    auth,
    platformAudit,
    auditLedger,
    now: serverNow,
  });
  const logger = createLogger(deps.logSink ?? (() => undefined));
  registerProviderRoutes(app, {
    store,
    providers,
    openrouterKey: deps.openrouterKey ?? options.openrouterKey,
    registry: bundledRegistry,
    rateLimit,
    trustProxy,
    logger,
    demoMode: mode === "demo",
    demoAutoConsent: options.demoAutoConsent ?? false,
    tenantDemoMode: options.demoMode,
    auth,
    platformAudit,
    auditLedger,
    now: serverNow,
  });
  registerCrewRoutes(app, {
    store,
    crewUrl: deps.dirghaCrewUrl ?? options.dirghaCrewUrl,
    dirghaCrewUrl: deps.dirghaCrewUrl ?? options.dirghaCrewUrl,
    crewAuthToken: deps.crewAuthToken ?? options.crewAuthToken,
    registry: bundledRegistry,
    rateLimit,
    trustProxy,
    logger,
    demoMode: options.demoMode,
    tenantDemoMode: options.demoMode,
    auth,
    fetch: deps.fetch,
    platformAudit,
    auditLedger,
    now: serverNow,
  });
  // Lab routes registered after the research-briefs route (and crew, whose
  // rate limiter they share); audit sinks threaded like every integrated route.
  const labConfigured = deps.labEngine !== undefined || deps.labPseudonymSecret !== undefined;
  registerLabRoutes(app, {
    store,
    auth,
    tenantDemoMode: options.demoMode,
    rateLimit,
    trustProxy,
    now: serverNow,
    pseudonymSecret: deps.labPseudonymSecret,
    engine: deps.labEngine,
    configured: labConfigured,
    // Ephemeral per-instance pack pair when the Lab is configured (mirrors the
    // governance receipt pair above); undefined when the Lab is not configured.
    packKeyPair: deps.labPackKeyPair ?? (labConfigured ? generateSigningKeyPair() : undefined),
    // PR5 receipt key labelling: pinned only when the deployer supplied the pair.
    packKeyOrigin: !labConfigured ? undefined : deps.labPackKeyPair !== undefined ? "pinned" : "ephemeral",
    boardStore: deps.labBoardStore,
    platformAudit,
    auditLedger,
  });
  // Dual-Surface regulator endpoints (step 8): trace events emit through the
  // unified ledger-first platform sink above (explicit deps.auditSink wins as
  // the embedder/test seam). Env seams read at creation: trace-log dir and
  // pinned bundle key; unset env keeps labelled synthetic/ephemeral defaults.
  const traceLogDir = process.env.SANCHO_TRACE_LOG_DIR?.trim() ?? "";
  const bundleKeyPath = process.env.SANCHO_BUNDLE_SIGNING_KEY_PATH?.trim() ?? "";
  registerRegulatorRoutes(app, {
    demoMode: options.demoMode,
    auth,
    auditSink: deps.auditSink ?? createLedgerFirstAuditSink(platformAudit),
    ...(deps.traceSource !== undefined
      ? { traceSource: deps.traceSource }
      : traceLogDir !== ""
        ? { traceSource: new FileTraceSource(traceLogDir) }
        : {}),
    ...(deps.guardrailDecisionTable !== undefined ? { decisionTable: deps.guardrailDecisionTable } : {}),
    ...(deps.regulatorBundleKeyPair !== undefined ? { bundleKeyPair: deps.regulatorBundleKeyPair } : {}),
    ...(deps.regulatorBundleKeyLabel !== undefined ? { bundleKeyLabel: deps.regulatorBundleKeyLabel } : {}),
    ...(deps.regulatorBundleKeyPair === undefined && bundleKeyPath !== ""
      ? { bundleSigning: () => loadPinnedBundleKey(bundleKeyPath) }
      : {}),
    now: serverNow,
  });
  registerCdsRoutes(app, store, options.demoMode, auth, {
    platformAudit,
    auditLedger,
    now: serverNow,
    ...(deps.overrideLogStore === undefined ? {} : { overrideLog: deps.overrideLogStore }),
  });
  registerAuditExportRoutes(app, options.demoMode, auth, {
    platformAudit,
    auditLedger,
    now: serverNow,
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
