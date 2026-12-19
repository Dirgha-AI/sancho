/**
 * Lab research-brief route: `POST /v1/lab/brief` (synthetic engine only).
 *
 * This module only READS the case store: it never writes clinical records.
 * Flow: bounded JSON, rate limit, tenant context (sync reader, as the case
 * routes use), tenant-scoped case load, consent gate inside the engine, then
 * snapshot -> synthetic-corpus claims -> twin gate -> schema-valid brief.
 * The engine is the synthetic-only service in service.ts, and every released
 * brief is labelled `retrieval.source: "synthetic"`.
 *
 * PR3 wiring (released briefs only): when a pack signing key is configured,
 * a released brief also gets a signed evidence pack (evidence-pack.ts) and a
 * persisted board record (board.ts), and the response gains the additive
 * `boardId`/`packDigest` fields. Withheld and consent-denied briefs never
 * get a pack or a board. Pack/board wiring failures fail closed with a
 * generic 500 — a released brief is never returned pretending to be packed.
 * `GET /v1/lab/boards/:boardId` returns the digests-only public projection
 * of a board, tenant-scoped, plus additive enrichment (claims with spans,
 * stance, grade reasons, gaps, clinician questions — board-enrichment.ts,
 * projected from the stored pack with span digests re-verified). The anchor
 * hook runs at board creation and its outcome is recorded verbatim — today
 * always typed `unavailable` (anchor.ts).
 *
 * PR4 guardrail gate (live mode only; demo mode skips it entirely, unchanged):
 * before the engine runs, the governance `guardAction` decides on verified
 * inputs only — the stored consent record as re-bound below (research validity
 * via the same core `checkConsent` the engine uses), the case red-flag state,
 * `source: "model_draft"`, the bundled-pack review state for the case language
 * (machine-draft unless reviewed), and `asrConfidence: null`. Mapping: a
 * consent-caused refuse falls through so the engine returns the denied brief
 * unchanged (200, snapshot never built); any other refuse is 403
 * `guardrail_refused` with the closed reason codes in `fields`;
 * `clinician_review` returns a withheld brief (`twinMetrics: null`, reasons in
 * the additive `guard` field) without running the engine; `allow`/`clamp`
 * proceed. With a consequential research action from a model draft,
 * `allow`/`clamp` are unreachable over HTTP today (the branch is unit-tested).
 *
 * Consent: the engine needs a core `ConsentEdgeV2` for purpose `research`
 * with scope `research_personal`. The stored `ConsentRecord` cannot express
 * that edge (its kinds are microphone/camera/cloud_processing), so this route
 * re-binds a stored `cloud_processing` record under fail-closed rules:
 * non-cloud records never become an edge, an unnamed record keeps the
 * `case-consent-record` placeholder provider (denied `provider_mismatch`
 * against `sancho-lab`), and `granted: false` becomes a withdrawal instant.
 * KNOWN LIMITATION: that re-binding is an adapter decision, not a stored
 * research consent. Subject binding (integrated P0-1): the effective subject
 * is the case's server-stamped bound subject (`store.subjectFor`), falling
 * back to the verified caller subject for legacy unbound cases; a
 * client-supplied `subjectId` that disagrees is refused, never trusted.
 * Subject-scoped callers (live, non-clinician/org_admin — the cases-route
 * pattern) may only brief cases bound to them (404 otherwise). A stored
 * consent stamped for a different subject never becomes an edge.
 *
 * Audit (integrated E5 route layer): released briefs and board reads are
 * disclosures and emit fail-closed `lab_brief_released`/`lab_board_read`
 * rows before the response leaves; withheld/denied/refused outcomes emit
 * fail-open rows. The service itself has no sink — emission lives here.
 *
 * Response: every engine outcome is returned as the brief itself with 200 —
 * `released`, `withheld_instability` (claims `[]`), and `denied_consent`
 * (claims `[]`, `denialReason` set, snapshot never built). A missing/blank
 * pseudonym secret fails closed with `internal_error` (500): no fallback
 * secret and no throwaway key are ever invented. When no Lab deps are
 * configured at all the route reports `provider_unconfigured`, matching the
 * crew optional-route style in app.ts.
 */
import { createHash } from "node:crypto";
import {
  ConsentEdgeV2,
  bundledRedFlagPack,
  checkConsent,
  isLanguageReviewed,
  resolvePhraseLanguage,
  subjectRefFor,
} from "@sancho/core";
import type {
  CaseRecord as CaseRecordDocument,
  ConsentEdgeV2 as ConsentEdgeV2Document,
  ConsentRecord as ConsentRecordDocument,
} from "@sancho/core";
import { z } from "zod";
import type { Hono } from "hono";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { clientAddress } from "../middleware/rate-limit.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import { guardAction } from "@sancho/governance";
import type { GuardActionInput, GuardResult, SigningKeyPair } from "@sancho/governance";
import type { CaseStore } from "../store/case-store.js";
import type { AuditLedgerStore } from "../audit/audit-ledger.js";
import {
  actorForContext,
  emitCatalogueEvent,
  guardrailReasonMetadata,
  type CatalogueAuditDeps,
} from "../audit/catalogue-audit.js";
import { sanitizeRoute, type PlatformAuditSink } from "../audit/platform-audit.js";
import { runAnchorHook, unavailableAnchorHook, type AnchorHook } from "./anchor.js";
import {
  EvidenceBoardError,
  InMemoryEvidenceBoardStore,
  briefDigestFor,
  createEvidenceBoardRecord,
  publicBoardProjection,
  type EvidenceBoardStore,
} from "./board.js";
import { enrichStoredBoard } from "./board-enrichment.js";
import { projectBoardFollowUps } from "./board-followups.js";
import {
  BoardReceiptError,
  boardReceiptWire,
  issueBoardReceipt,
  type BoardReceiptKeyOrigin,
} from "./board-receipt.js";
import { SYNTHETIC_CORPUS } from "./corpus.js";
import { LabEvidencePackError, buildLabEvidencePack } from "./evidence-pack.js";
import {
  LAB_CONSENT_PURPOSE,
  LAB_CONSENT_SCOPE,
  ResearchBriefV1Schema,
  createGuardrailWithheldBrief,
  runResearchBrief,
} from "./service.js";
import type { LabCaseInput, LabEngineDeps } from "./service.js";

/** Provider the Lab consent must name. */
export const LAB_PROVIDER = "sancho-lab" as const;

/** Env fallback for the pseudonym secret when neither deps field supplies one. */
export const LAB_PSEUDONYM_SECRET_ENV = "SANCHO_LAB_PSEUDONYM_SECRET";

/** Placeholder provider an unnamed stored consent carries; the gate denies it for `sancho-lab`. */
const UNNAMED_RECORD_PROVIDER = "case-consent-record";

/** Same UUIDv4 shape the case routes require for case ids. */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const BriefRequest = z.strictObject({
  caseId: z.string().regex(UUID_V4),
  subjectId: z.string().trim().min(1).max(256).optional(),
  consentId: z.string().regex(UUID_V4).optional(),
});

export interface LabRouteDeps {
  readonly store: CaseStore;
  /** Tenant auth options, exactly as cases/crew receive them from `app.ts`. */
  readonly auth: TenantAuthOptions;
  /** Demo-mode flag for the tenant reader (`options.demoMode` in `app.ts`). */
  readonly tenantDemoMode: boolean;
  /** Sliding-window limiter keyed by client address (crew pattern). */
  readonly rateLimit: (clientKey: string) => boolean;
  /** W6: key the limiter by `X-Forwarded-For` only from a loopback peer when true (see `clientAddress`). */
  readonly trustProxy?: boolean;
  /** Clock in ms epoch. Defaults to `auth.now`, then the wall clock. */
  readonly now?: () => number;
  /** Provider the consent must name. Defaults to {@link LAB_PROVIDER}. */
  readonly provider?: string;
  /**
   * Pseudonym secret for the engine. Resolution order: `engine.pseudonymSecret`,
   * then this field, then `SANCHO_LAB_PSEUDONYM_SECRET`. Blank everywhere fails
   * closed with a generic 500 rather than inventing a secret. The JWT secret is
   * deliberately not a fallback: auth and pseudonymisation are separate purposes.
   */
  readonly pseudonymSecret?: string;
  /**
   * Synthetic-engine overrides (retriever, corpus, twin decider/threshold,
   * snapshot builder, claim cap). Unset in production, which keeps the default
   * synthetic-corpus retriever and decider.
   */
  readonly engine?: Partial<LabEngineDeps>;
  /**
   * False when no Lab deps were configured in `app.ts`: the route then reports
   * `provider_unconfigured` after tenant auth, changing nothing. True with a
   * blank secret is a misconfiguration and fails closed with 500 instead.
   */
  readonly configured: boolean;
  /**
   * Ed25519 key pair for the optional signed evidence pack on released
   * briefs. Absent: no pack and no board are created (the brief still
   * releases). Present but malformed: pack wiring fails closed with 500.
   * `app.ts` supplies an ephemeral per-instance pair when the Lab is
   * configured and none is pinned, mirroring the governance receipt pair.
   */
  readonly packKeyPair?: SigningKeyPair;
  /**
   * Origin of `packKeyPair` for the PR5 board-receipt key label: `pinned`
   * when the deployer supplied the pair, `ephemeral` when app.ts generated
   * a per-instance pair. Unset labels the key by its `ed25519:` id only.
   */
  readonly packKeyOrigin?: BoardReceiptKeyOrigin;
  /**
   * Board store for released-brief board records. Defaults to a process-local
   * in-memory store created at registration when absent.
   */
  readonly boardStore?: EvidenceBoardStore;
  /**
   * Anchor seam run at board creation. Defaults to the typed-`unavailable`
   * stub in anchor.ts; any other outcome shape is coerced back to unavailable.
   */
  readonly anchorHook?: AnchorHook;
  /** E5 catalogue sink (ledger-mirrored by createApp). Absent = no lab audit rows. */
  readonly platformAudit?: PlatformAuditSink;
  readonly auditLedger?: AuditLedgerStore;
}

/**
 * Adapts a stored case to the engine's `LabCaseInput`: confirmed facts become
 * `facts` (clinician-corrected value when edited), approved prescription
 * medicine names become `medications` (names only, no doses). The raw
 * transcript is deliberately not fed into the snapshot.
 */
export function labCaseInputFor(record: CaseRecordDocument): LabCaseInput {
  const facts = record.facts
    .filter((fact) => fact.confirmed)
    .map((fact) => ({ key: fact.key, value: fact.clinicianValue ?? fact.value }));
  const medications = record.prescriptions.map((prescription) => prescription.medicineName);
  return {
    id: record.id,
    ...(facts.length > 0 ? { facts } : {}),
    ...(medications.length > 0 ? { medications } : {}),
  };
}

/**
 * Builds the Lab `ConsentEdgeV2` for one stored record, bound to `subjectId`.
 * Returns undefined (the engine then denies as missing consent) for
 * non-`cloud_processing` records and blank subjects — the two bindings this
 * adapter is never allowed to invent. A refused record keeps its instant as
 * the withdrawal instant, so the engine denies it as withdrawn.
 */
export function labConsentEdgeFor(
  record: ConsentRecordDocument,
  caseId: string,
  subjectId: string,
): ConsentEdgeV2Document | undefined {
  if (record.kind !== "cloud_processing") return undefined;
  if (subjectId.trim().length === 0) return undefined;
  return ConsentEdgeV2.parse({
    consent_id: record.id,
    subject_id: subjectId,
    case_id: caseId,
    granted_by: subjectId,
    granted_to_provider: record.cloudProvider ?? UNNAMED_RECORD_PROVIDER,
    purpose: LAB_CONSENT_PURPOSE,
    scope: [LAB_CONSENT_SCOPE],
    granted_at: record.recordedAtISO,
    expires_at: null,
    withdrawn_at: record.granted ? null : record.recordedAtISO,
    notice_version: record.textVersion ?? "v1",
    evidence_digest: createHash("sha256").update(JSON.stringify(record)).digest("hex"),
  });
}

/**
 * Latest `cloud_processing` record on a case: greatest `recordedAtISO`, later
 * array position breaking an equal-time tie (a later withdrawal therefore
 * wins over an earlier grant).
 */
function latestCloudConsent(
  consents: readonly ConsentRecordDocument[],
): ConsentRecordDocument | undefined {
  let latest: ConsentRecordDocument | undefined;
  let latestTime = Number.NEGATIVE_INFINITY;
  let latestIndex = -1;
  consents.forEach((consent, index) => {
    if (consent.kind !== "cloud_processing") return;
    const parsed = Date.parse(consent.recordedAtISO);
    const time = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    if (time > latestTime || (time === latestTime && index > latestIndex)) {
      latest = consent;
      latestTime = time;
      latestIndex = index;
    }
  });
  return latest;
}

/** Guard action for creating a Lab brief (contains `research`, so research consent gates it). */
export const LAB_GUARD_ACTION = "create_research_brief" as const;

/** True for guard reasons caused by a missing/declined consent (`*_consent_missing_or_declined`). */
export function isLabGuardConsentReason(reason: string): boolean {
  return reason.endsWith("_consent_missing_or_declined");
}

/** Route-level reading of a guard decision (see the PR4 note in the file header). */
export type LabGuardOutcome = "proceed" | "denied_consent" | "refuse" | "withhold";

/**
 * Maps a guard result to the route outcome. Consent-caused refusals keep the
 * PR2 denied-brief semantics (the engine produces that brief); every other
 * refuse is `guardrail_refused`; `clinician_review` withholds before the
 * engine; `allow` and `clamp` proceed to the engine.
 */
export function decideLabGuard(guard: GuardResult): LabGuardOutcome {
  if (guard.decision === "refuse") {
    return guard.reasons.some(isLabGuardConsentReason) ? "denied_consent" : "refuse";
  }
  if (guard.decision === "clinician_review") return "withhold";
  return "proceed";
}

/** Verified server-side basis for one guard decision on a loaded case. */
export interface LabGuardBasis {
  readonly record: CaseRecordDocument;
  /** Stored consent re-bound for research passes the core consent gate for this brief. */
  readonly researchConsent: boolean;
  /** The consent record this brief presents is a granted `cloud_processing` record. */
  readonly cloudConsent: boolean;
}

/**
 * Builds the guard input from verified sources only: the case record's
 * red-flag state, its granted microphone/camera consents and its first spoken
 * language (pack review derived from the bundled pack, machine-draft unless
 * that language is reviewed), the caller-verified research/cloud booleans,
 * `source: "model_draft"`, and `asrConfidence: null` (a brief is never spoken
 * input; the guard ignores confidence for model drafts in any case).
 */
export function labGuardInputFor(basis: LabGuardBasis): GuardActionInput {
  const granted = (kind: ConsentRecordDocument["kind"]): boolean =>
    basis.record.consents.some((consent) => consent.kind === kind && consent.granted === true);
  const language = basis.record.languagesSpoken[0];
  const packReview =
    language !== undefined &&
    isLanguageReviewed(bundledRedFlagPack, resolvePhraseLanguage(bundledRedFlagPack, language))
      ? "reviewed"
      : "machine_draft";
  return {
    action: LAB_GUARD_ACTION,
    source: "model_draft",
    consent: {
      mic: granted("microphone"),
      camera: granted("camera"),
      cloud: basis.cloudConsent,
      research: basis.researchConsent,
    },
    redFlagState: basis.record.redFlagState,
    packReview,
    asrConfidence: null,
  };
}

function resolvePseudonymSecret(deps: LabRouteDeps): string {
  const candidates = [
    deps.engine?.pseudonymSecret,
    deps.pseudonymSecret,
    process.env[LAB_PSEUDONYM_SECRET_ENV],
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.trim().length > 0) return candidate;
  }
  return "";
}

/** Board id shape accepted by the board read route (unknown shapes are 404, never a lookup). */
const BOARD_ID = /^board-lab-[0-9a-f]{16}$/;

/**
 * Registers `POST /v1/lab/brief` and `GET /v1/lab/boards/:boardId`.
 * Errors are thrown as `ApiError` for `app.ts` to render.
 */
export function registerLabRoutes(app: Hono, deps: LabRouteDeps): void {
  const provider =
    deps.provider !== undefined && deps.provider.trim().length > 0 ? deps.provider : LAB_PROVIDER;
  const boardStore = deps.boardStore ?? new InMemoryEvidenceBoardStore();
  const anchorHook = deps.anchorHook ?? unavailableAnchorHook;
  const auditDeps: CatalogueAuditDeps = deps;

  // P0-1 subject scoping, mirroring cases.ts: live mode only, clinician/org_admin exempt.
  const isSubjectScoped = (context: Awaited<ReturnType<typeof readTenantContext>>): boolean =>
    !deps.tenantDemoMode &&
    !context.roles.includes("clinician") &&
    !context.roles.includes("org_admin") &&
    !context.roles.includes("support_readonly");

  app.post("/v1/lab/brief", async (c) => {
    const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = BriefRequest.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const body = parsed.data;

    if (!deps.rateLimit(clientAddress(c, deps.trustProxy))) {
      throw new ApiError("rate_limited");
    }

    const context = await readTenantContext(c, deps.tenantDemoMode, deps.auth);

    if (!deps.configured) {
      throw new ApiError("provider_unconfigured");
    }

    // Tenant-scoped case load, mirroring cases.requireCase: an unowned case in
    // live mode (or an unknown case in any mode) is 404, a foreign tenant 403.
    const organizationId = await deps.store.organizationFor(body.caseId);
    if (organizationId === undefined) {
      if (!deps.tenantDemoMode || (await deps.store.get(body.caseId)) === undefined) {
        throw new ApiError("not_found");
      }
      requireTenantAction(context, "case_read", context.organizationId);
    } else {
      requireTenantAction(context, "case_read", organizationId);
    }
    // Tenant scope recorded on any board this brief produces (internal only).
    const boardOrganizationId = organizationId ?? context.organizationId;
    const record = await deps.store.get(body.caseId);
    if (record === undefined) {
      throw new ApiError("not_found");
    }

    // P0-1 subject binding: the effective subject is the case's server-stamped
    // bound subject (legacy unbound cases fall back to the verified caller).
    // A subject-scoped caller may only brief a case bound to them (404, same
    // fail-closed shape as cases.requireCase). A client-supplied subjectId is
    // never trusted: disagreement with the effective subject is refused.
    const boundSubjectId = await deps.store.subjectFor(body.caseId);
    if (isSubjectScoped(context) && boundSubjectId !== context.subjectId) {
      throw new ApiError("not_found");
    }
    const subjectId = boundSubjectId ?? context.subjectId;
    if (body.subjectId !== undefined && body.subjectId !== subjectId) {
      throw new ApiError("invalid_request", ["subjectId"]);
    }

    let storedConsent: ConsentRecordDocument | undefined;
    if (body.consentId !== undefined) {
      storedConsent = record.consents.find((consent) => consent.id === body.consentId);
    } else {
      storedConsent = latestCloudConsent(record.consents);
    }
    // F-02 subject stamp: a stored consent stamped for a different subject
    // never becomes an edge (the engine then denies as missing consent).
    const consentEdge =
      storedConsent !== undefined &&
      (storedConsent.subjectId === undefined || storedConsent.subjectId === subjectId)
        ? labConsentEdgeFor(storedConsent, body.caseId, subjectId)
        : undefined;

    const pseudonymSecret = resolvePseudonymSecret(deps);
    if (pseudonymSecret.trim().length === 0) {
      // Fail closed: never invent a throwaway pseudonym key (generic 500, no detail).
      throw new ApiError("internal_error");
    }

    const at = new Date((deps.now ?? deps.auth.now ?? Date.now)()).toISOString();

    // PR4 guardrail gate, live mode only (demo mode is unchanged: the guard is
    // skipped entirely there). Runs after tenant auth + case load and before
    // the engine; research validity is the same core `checkConsent` verdict
    // the engine will reach, so a consent-caused refuse falls through to the
    // engine's PR2 denied brief, while non-consent refuses and withholdings
    // never run the engine at all.
    if (!deps.tenantDemoMode) {
      const researchConsent =
        consentEdge !== undefined &&
        consentEdge.subject_id === subjectId &&
        checkConsent(consentEdge, {
          purpose: LAB_CONSENT_PURPOSE,
          caseId: body.caseId,
          provider,
          at,
          scope: LAB_CONSENT_SCOPE,
        }).valid;
      const cloudConsent =
        storedConsent !== undefined &&
        storedConsent.kind === "cloud_processing" &&
        storedConsent.granted === true;
      const guard = guardAction(labGuardInputFor({ record, researchConsent, cloudConsent }));
      const outcome = decideLabGuard(guard);
      if (outcome === "refuse") {
        const base = {
          ...actorForContext(context),
          organizationId: boardOrganizationId,
          caseId: body.caseId,
          route: sanitizeRoute(c.req.method, c.req.path),
        };
        await emitCatalogueEvent(auditDeps, {
          ...base,
          action: "guardrail_refused",
          metadata: guardrailReasonMetadata(guard.reasons, { refused: true }),
          posture: "fail_open",
        });
        await emitCatalogueEvent(auditDeps, {
          ...base,
          action: "lab_brief_refused",
          metadata: guardrailReasonMetadata(guard.reasons, { lab: true, refused: true }),
          posture: "fail_open",
        });
        throw new ApiError("guardrail_refused", [...guard.reasons]);
      }
      if (outcome === "withhold") {
        const withheld = createGuardrailWithheldBrief({
          subjectId,
          pseudonymSecret,
          at,
          reasons: guard.reasons,
        });
        if (!ResearchBriefV1Schema.safeParse(withheld).success) {
          throw new ApiError("internal_error");
        }
        await emitCatalogueEvent(auditDeps, {
          ...actorForContext(context),
          organizationId: boardOrganizationId,
          caseId: body.caseId,
          route: sanitizeRoute(c.req.method, c.req.path),
          action: "lab_brief_withheld",
          metadata: guardrailReasonMetadata(guard.reasons, { withheld: true, clinician_review: true }),
          posture: "fail_open",
        });
        return c.json(withheld, 200);
      }
      // denied_consent and proceed (allow/clamp) fall through to the engine.
    }

    const brief = await runResearchBrief(
      {
        caseRecord: labCaseInputFor(record),
        subjectId,
        ...(consentEdge === undefined ? {} : { consentEdge }),
        provider,
        at,
      },
      { ...deps.engine, pseudonymSecret },
    );

    if (!ResearchBriefV1Schema.safeParse(brief).success) {
      throw new ApiError("internal_error");
    }

    // PR3: a signed pack + board record exist only on a released brief, and
    // only when a pack signing key is configured (optional). Withheld and
    // consent-denied briefs fall through untouched: no pack, no board, no
    // additive fields. Failures here fail closed with a generic 500.
    let responseBrief = brief;
    if (brief.status === "released" && deps.packKeyPair !== undefined && consentEdge !== undefined) {
      try {
        const pack = buildLabEvidencePack({
          brief,
          corpus: deps.engine?.corpus ?? SYNTHETIC_CORPUS,
          caseId: body.caseId,
          tenantId: boardOrganizationId,
          consentDigest: consentEdge.evidence_digest,
          at,
          keyPair: deps.packKeyPair,
        });
        const anchor = await runAnchorHook(anchorHook, {
          boardId: `board-${brief.briefId}`,
          briefDigest: briefDigestFor(brief),
          packDigest: pack.manifest_sha256,
          createdAt: at,
        });
        // PR5: signed board receipt over the canonical board payload,
        // issued with the same lab signing pair as the pack. Failure here
        // fails the whole wiring closed (generic 500 below).
        const receipt = issueBoardReceipt({
          boardId: `board-${brief.briefId}`,
          briefId: brief.briefId,
          briefDigest: briefDigestFor(brief),
          organizationId: boardOrganizationId,
          releasedAt: at,
          requesterRole: context.roles.includes("clinician") ? "clinician" : (context.roles[0] ?? "none"),
          pack,
          corpus: deps.engine?.corpus ?? SYNTHETIC_CORPUS,
          keyPair: deps.packKeyPair,
          keyOrigin: deps.packKeyOrigin,
          issuedAt: at,
        });
        const board = createEvidenceBoardRecord({
          brief,
          expectedCaseRef: brief.caseRef,
          organizationId: boardOrganizationId,
          consentScope: LAB_CONSENT_SCOPE,
          pack,
          receipt,
          anchor,
          createdAt: at,
        });
        await boardStore.put({ board, pack });
        responseBrief = {
          ...brief,
          boardId: board.boardId,
          packDigest: pack.manifest_sha256,
          receipt: boardReceiptWire(receipt),
        };
      } catch (error) {
        if (
          error instanceof LabEvidencePackError ||
          error instanceof EvidenceBoardError ||
          error instanceof BoardReceiptError
        ) {
          throw new ApiError("internal_error");
        }
        throw error;
      }
    }

    if (!ResearchBriefV1Schema.safeParse(responseBrief).success) {
      throw new ApiError("internal_error");
    }
    // E5 audit at the route layer: a release is a disclosure (fail-closed —
    // a throwing sink returns 500 and no brief leaves); withheld/denied are
    // rejections carrying no brief content (fail-open, original 200 stands).
    {
      const base = {
        ...actorForContext(context),
        organizationId: boardOrganizationId,
        caseId: body.caseId,
        route: sanitizeRoute(c.req.method, c.req.path),
      };
      if (responseBrief.status === "released") {
        await emitCatalogueEvent(auditDeps, {
          ...base,
          action: "lab_brief_released",
          metadata: { released: true, synthetic: true, board_created: responseBrief.boardId !== undefined },
          posture: "fail_closed",
        });
      } else if (responseBrief.status === "withheld_instability") {
        await emitCatalogueEvent(auditDeps, {
          ...base,
          action: "lab_brief_withheld",
          metadata: { withheld: true },
          posture: "fail_open",
        });
      } else {
        await emitCatalogueEvent(auditDeps, {
          ...base,
          action: "lab_brief_denied",
          metadata: { denied_consent: true },
          posture: "fail_open",
        });
      }
    }
    // Released, withheld and consent-denied briefs all return as data with 200:
    // a denied/withheld brief carries its status with claims [] by construction.
    return c.json(responseBrief, 200);
  });

  app.get("/v1/lab/boards/:boardId", async (c) => {
    if (!deps.rateLimit(clientAddress(c, deps.trustProxy))) {
      throw new ApiError("rate_limited");
    }
    const context = await readTenantContext(c, deps.tenantDemoMode, deps.auth);
    if (!deps.configured) {
      throw new ApiError("provider_unconfigured");
    }
    const boardId = c.req.param("boardId");
    if (!BOARD_ID.test(boardId)) {
      throw new ApiError("not_found");
    }
    let stored;
    try {
      stored = await boardStore.get(boardId);
    } catch (error) {
      // A tampered stored pack (digest mismatch) or a malformed stored record
      // is an integrity failure, never a served board: generic 500, no detail.
      if (error instanceof EvidenceBoardError) throw new ApiError("internal_error");
      throw error;
    }
    if (stored === undefined) {
      throw new ApiError("not_found");
    }
    // Tenant-scoped read, mirroring the case load: a foreign tenant is denied.
    requireTenantAction(context, "case_read", stored.board.organizationId);
    // P0-1 subject binding for board reads: a subject-scoped caller may only
    // read a board whose pseudonym caseRef is their own subjectRef (boards
    // carry no raw subject id — the HMAC pseudonym is the binding). Clinician
    // /org_admin and demo contexts are exempt, as in the cases routes.
    if (isSubjectScoped(context)) {
      const pseudonymSecret = resolvePseudonymSecret(deps);
      if (
        pseudonymSecret.trim().length === 0 ||
        subjectRefFor(pseudonymSecret, context.subjectId) !== stored.board.caseRef
      ) {
        throw new ApiError("not_found");
      }
    }
    // Additive enrichment (E3-T3 follow-up): the digests-only projection stays
    // the back-compat base; enriched claims/gaps/questions project from the
    // stored pack, with span digests re-verified. Enrichment failures (e.g.
    // PHI-shaped stored text) fail closed with a generic 500, no detail.
    let enrichment;
    let followUps;
    try {
      const corpus = deps.engine?.corpus ?? SYNTHETIC_CORPUS;
      enrichment = enrichStoredBoard(stored, corpus);
      // PR6: clinician-tier follow-up projection (drafts + confirmed).
      // Patient visibility is enforced by projectBoardFollowUps' patient
      // tier and again in the web screen; drafts never project there.
      followUps = projectBoardFollowUps(stored, corpus, "clinician");
    } catch {
      throw new ApiError("internal_error");
    }
    // Board read is a disclosure: audit before the board leaves (fail-closed).
    // No raw case id exists on a board record, so the row carries org + route.
    await emitCatalogueEvent(auditDeps, {
      ...actorForContext(context),
      organizationId: stored.board.organizationId,
      route: sanitizeRoute(c.req.method, c.req.path),
      action: "lab_board_read",
      metadata: {
        board_read: true,
        receipt_present: stored.board.receipt !== undefined,
        follow_up_count: followUps.length,
      },
      posture: "fail_closed",
    });
    return c.json(
      {
        ...publicBoardProjection(stored.board),
        claims: enrichment.claims,
        gaps: enrichment.gaps,
        clinicianQuestions: enrichment.clinicianQuestions,
        spanIntegrityFailures: enrichment.spanIntegrityFailures,
        followUps,
        // PR5 additive receipt (absent entirely on legacy boards). The
        // payload binds the organisation by digest only — no raw tenant id.
        ...(stored.board.receipt === undefined ? {} : { receipt: boardReceiptWire(stored.board.receipt) }),
      },
      200,
    );
  });
}
