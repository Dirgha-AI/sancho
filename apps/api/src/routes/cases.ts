import {
  BUNDLED_RED_FLAG_PACK_ID,
  CaseRecord,
  CaseStatus,
  ConsultationSaveResponseSchema,
  ConsultationSaveSchema,
  Prescription,
  bundledRedFlagPack,
  bundledRegistry,
  createApprovedInstruction,
  createAuditId,
  evaluateRedFlags,
  isNdhmProfileKey,
  lookupLanguage,
  reviewedRedFlagLocales,
  routeRedFlags,
  toFhirR4Bundle,
  toIpsR4BundleFromCase,
  toNdhmProfileBundleFromCase,
  type AuditEvent,
  type ConsentRecord as ConsentRecordType,
  type RedFlagAnswer,
  type ReportedFact,
  type TenantContext,
} from "@sancho/core";
import { generateSigningKeyPair, reviewVerifier, type SigningKeyPair } from "@sancho/governance";
import type { Hono } from "hono";
import type { Context } from "hono";
import { ApiError, issuePaths } from "../errors.js";
import {
  caseAuditEventToLedgerDraft,
  platformEventToLedgerDraft,
  type AuditLedgerStore,
} from "../audit/audit-ledger.js";
import {
  createPlatformAuditEvent,
  sanitizeRoute,
  type PlatformAuditSink,
} from "../audit/platform-audit.js";
import { approvalSignatureValid } from "../governance/approval-signature.js";
import { issueApprovalReceipt } from "../governance/receipt-issuance.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { clientAddress, type RateLimiter } from "../middleware/rate-limit.js";
import type { CaseStore } from "../store/case-store.js";
import { purgeDeletionRequest } from "../store/deletion-purge-worker.js";
import { pseudonymisedSubjectRef, type DeletionRequestStore } from "../store/deletion-store.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { ReviewStore } from "../review/review-store.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIST_PAGE_SIZE = 20;
const QUERY_KEYS: ReadonlySet<string> = new Set(["status", "cursor"]);
const CONSULTATION_SPEAKER_LABELS: Readonly<Record<"user" | "assistant" | "system", string>> = {
  user: "Patient",
  assistant: "Guide",
  system: "System",
};

function formatConsultationTranscript(
  messages: readonly { readonly role: "user" | "assistant" | "system"; readonly content: string }[],
): string {
  return messages
    .map((message) => `${CONSULTATION_SPEAKER_LABELS[message.role]}: ${message.content.trim()}`)
    .join("\n");
}

const CONSULTATION_MARKER = "\n\n--- Consultation ---\n\n";
const SPEAKER_PREFIXES = ["Patient: ", "Guide: ", "System: "] as const;

/**
 * Merge one consultation snapshot into the stored transcript (X7 idempotency).
 * The web client re-saves the WHOLE thread after every reply, so a snapshot
 * that starts with the previously stored consultation section REPLACES that
 * section instead of appending a duplicate copy (a byte-identical retry then
 * leaves the transcript untouched). A snapshot that does not extend the last
 * section is a genuinely separate consultation and keeps the append
 * behaviour. Content before the last marker (intake transcript) never moves,
 * so existing fact evidence spans at fixed offsets stay invariant.
 */
export function mergeConsultationTranscript(
  existingTranscript: string | undefined,
  consultationText: string,
): string {
  if (existingTranscript === undefined || existingTranscript.length === 0) return consultationText;
  const markerIndex = existingTranscript.lastIndexOf(CONSULTATION_MARKER);
  if (markerIndex >= 0) {
    const head = existingTranscript.slice(0, markerIndex + CONSULTATION_MARKER.length);
    const lastSection = existingTranscript.slice(markerIndex + CONSULTATION_MARKER.length);
    return consultationText.startsWith(lastSection)
      ? `${head}${consultationText}`
      : `${existingTranscript}${CONSULTATION_MARKER}${consultationText}`;
  }
  if (existingTranscript === consultationText) return existingTranscript;
  const looksFormatted = SPEAKER_PREFIXES.some((prefix) => existingTranscript.startsWith(prefix));
  if (looksFormatted && consultationText.startsWith(existingTranscript)) return consultationText;
  return `${existingTranscript}${CONSULTATION_MARKER}${consultationText}`;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Server-derived consent lifetime on live upsert (F-02): one year from the server clock, never client-supplied. */
export const SERVER_CONSENT_TTL_MS = 365 * 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Audit actor for the verified caller (E5 PR1). Core's `AuditEvent.actorType` has no
 * `org_admin`/`support` value (design §0), so those map lossily — clinician-like roles to
 * `clinician`, patient/caregiver to `patient`, everything else (support_readonly) to
 * `system` — while `actorId` always stays the real verified subject. It is never taken
 * from the request body.
 */
function auditActor(context: TenantContext): Pick<AuditEvent, "actorType" | "actorId"> {
  const actorType = context.roles.some((role) => role === "clinician" || role === "org_admin")
    ? "clinician"
    : context.roles.some((role) => role === "patient" || role === "caregiver")
      ? "patient"
      : "system";
  return { actorType, actorId: context.subjectId };
}

type ConsentKindName = "microphone" | "camera" | "cloud_processing";
const CONSENT_KINDS: readonly ConsentKindName[] = ["microphone", "camera", "cloud_processing"];

/** Latest granted state per kind (last record for a kind wins), or undefined when the kind never appears. */
function latestConsentByKind(
  consents: CaseRecord["consents"],
): Readonly<Partial<Record<ConsentKindName, boolean>>> {
  const latest: Partial<Record<ConsentKindName, boolean>> = {};
  for (const consent of consents) {
    latest[consent.kind] = consent.granted;
  }
  return latest;
}

/**
 * Consent transitions between the previously stored record and the incoming upsert
 * (E5 design §1.3; there is no dedicated consent endpoint in this tree — consent records
 * arrive inside `POST /v1/cases`). Grant = latest state becomes true; withdrawal = latest
 * state was true and is now false or the kind's record disappeared entirely. Idempotent
 * re-POSTs produce no transition. Only kind names leave this function, never consent
 * text/version/provider values.
 */
function consentTransitions(
  prior: CaseRecord | undefined,
  next: CaseRecord,
): { readonly granted: readonly ConsentKindName[]; readonly withdrawn: readonly ConsentKindName[] } {
  const before = latestConsentByKind(prior?.consents ?? []);
  const after = latestConsentByKind(next.consents);
  const granted: ConsentKindName[] = [];
  const withdrawn: ConsentKindName[] = [];
  for (const kind of CONSENT_KINDS) {
    if (before[kind] !== true && after[kind] === true) {
      granted.push(kind);
    } else if (before[kind] === true && after[kind] !== true) {
      withdrawn.push(kind);
    }
  }
  return { granted, withdrawn };
}

function requireUuid(value: string, field: string): string {
  if (!UUID_V4.test(value)) {
    throw new ApiError("invalid_request", [field]);
  }
  return value;
}

/**
 * Recomputes the red-flag screen server-side from the submitted answers and transcript with the bundled pack
 * (P0-2). The client-sent `redFlagState`/`redFlagEvidence` are never stored as current state; the derived
 * result is. With the bundled pack every phrase list is `machine_draft`, so spoken phrases never trigger or
 * clear here — only explicit tap answers drive the result (`evaluateRedFlags` precedence), and a draft pack can
 * never produce `negative_by_explicit_answer`. Answers are used verbatim as evidence input and never mutated.
 * Duplicate question IDs resolve last-wins, mirroring the web intake machine.
 */
function deriveServerRedFlags(
  record: {
    readonly answers: readonly { readonly questionId: string; readonly answer: RedFlagAnswer }[];
    readonly languageDetected?: string;
    readonly languagesSpoken: readonly string[];
    readonly transcriptOriginal?: string;
  },
  reviewedLocales: readonly string[] = [],
): ReturnType<typeof evaluateRedFlags> {
  const explicit: Record<string, RedFlagAnswer> = {};
  for (const answer of record.answers) {
    explicit[answer.questionId] = answer.answer;
  }
  return evaluateRedFlags({
    language: record.languageDetected ?? record.languagesSpoken[0] ?? "en",
    languagesSpoken: record.languagesSpoken,
    transcript: record.transcriptOriginal,
    answers: explicit,
    pack: bundledRedFlagPack,
    reviewedLocales,
  });
}

/**
 * Strips client-asserted trust escalation from facts arriving on case-create (P0-2/P0-3 seam): a fact claiming
 * `source: "clinician"`, `confirmed: true`, or a confirmed/edited review status is downgraded server-side to an
 * unconfirmed patient-reported candidate (`confirmed: false`, `reviewStatus: "drafted"`, no clinician value).
 * A downgraded clinician fact becomes `patient_text` when it already carries evidence, otherwise `caregiver`;
 * either way it gains `originalText` (its own value, else its key) so the stored fact stays schema-valid.
 * Facts are otherwise preserved verbatim. Server-side writes that bypass this route (demo seeds, store-direct
 * fixtures) are unaffected — this route is the enforcement point for client input.
 */
function downgradeClientFacts(facts: readonly ReportedFact[]): ReportedFact[] {
  return facts.map((fact) => {
    const escalated =
      fact.source === "clinician" ||
      fact.confirmed ||
      fact.reviewStatus === "confirmed" ||
      fact.reviewStatus === "edited";
    if (!escalated) {
      return fact;
    }
    const { clinicianValue: _clinicianValue, ...kept } = fact;
    const source =
      fact.source === "clinician"
        ? fact.evidenceRef !== undefined
          ? "patient_text"
          : "caregiver"
        : fact.source;
    const originalText =
      fact.originalText ?? (fact.source === "clinician" ? (fact.value.trim().length > 0 ? fact.value : fact.key) : undefined);
    return {
      ...kept,
      source,
      confirmed: false,
      reviewStatus: "drafted",
      ...(originalText === undefined ? {} : { originalText }),
    };
  });
}

/**
 * Registers the case routes: create or update, read, review queue, and approval. Every stored case is checked with
 * core's `CaseRecord` schema, and every approval goes through core's `createApprovedInstruction`.
 */
export function registerCaseRoutes(
  app: Hono,
  store: CaseStore,
  demoMode: boolean,
  auth: TenantAuthOptions,
  trustedClinicianKeys: readonly string[] = [],
  receiptSigningKeys: SigningKeyPair = generateSigningKeyPair(),
  platformAudit?: PlatformAuditSink,
  auditLedger?: AuditLedgerStore,
  /**
   * Configured server provider identity stamped onto live cloud-processing consents (F-02), derived server-side from
   * the provider mode. Unused in demo mode, where consents pass through unstamped so the demo flow is unchanged.
   * Trailing so audit's positional (platformAudit, auditLedger) wiring keeps its order.
   */
  serverConsentProvider: string = "sarvam",
  /**
   * W6 write limiter for the case mutation routes (create/consultation/approve/delete), keyed by
   * `clientAddress`. Trailing and optional so direct registrations (tests) keep working unlimited.
   */
  rateLimit?: RateLimiter,
  /** W6 proxy trust for the limiter key; omitted falls back to `TRUST_PROXY` env in `clientAddress`. */
  trustProxy?: boolean,
  /**
   * X13: the deletion-request register. When wired (createApp always wires one), `DELETE /v1/cases/:id`
   * creates/reuses + verifies a register entry and purges through the purge worker (tombstone +
   * signed certificate) instead of the legacy hard delete below. Omitted only by direct registrations
   * (tests/embedders that never wired a register), which keep the legacy hard-delete path.
   */
  deletionStore?: DeletionRequestStore,
  reviewStore?: ReviewStore,
  trustedReviewerKeys: readonly string[] = [],
): void {
  async function contextFor(c: Context) {
    return readTenantContext(c, demoMode, auth);
  }

  const now = (): number => (auth.now ?? Date.now)();

  /** W6: refuse over-limit case writes before any body parsing, tenant check, or store access. */
  function enforceCaseRateLimit(c: Context): void {
    if (rateLimit !== undefined && !rateLimit(clientAddress(c, trustProxy))) {
      throw new ApiError("rate_limited");
    }
  }

  /**
   * PHI-free case-bound event (E5 PR1): server id + server timestamp, verified actor,
   * boolean/number metadata only. Never `before`/`after`/`factKey`, never clinical text.
   * Appends through `store.appendAudit`, which preserves `clinicianStatus` (verified in
   * all three stores — they share `appendApprovalToRecord` with no prescription).
   */
  function caseAuditEvent(
    context: TenantContext,
    caseId: string,
    action: string,
    metadata: Readonly<Record<string, number | boolean>>,
  ): AuditEvent {
    return {
      id: createAuditId(),
      atISO: new Date(now()).toISOString(),
      ...auditActor(context),
      action,
      caseId,
      metadata: { ...metadata },
    };
  }

  /**
   * Mirrors a just-stored case-bound event into the tenant audit ledger by reference
   * (E5 PR2): the ledger entry carries the event id plus actor/action/case/metadata —
   * never clinical content, and never a second copy of the case trail. Runs after the
   * case-bound append, so a mirror failure still fails the request closed (500, no 2xx)
   * without leaving a ledger reference to an event that was never stored.
   */
  async function mirrorCaseEvent(context: TenantContext, event: AuditEvent): Promise<void> {
    if (auditLedger === undefined) return;
    await auditLedger.append(caseAuditEventToLedgerDraft(event, context.organizationId));
  }

  /**
   * `approval_refused` (E5 PR3, design §1.3): case-bound + ledger-mirrored like
   * the approval it shadows, with exactly one failure boolean. Fail-open: this
   * is a rejection, so a throwing append/mirror is swallowed and the original
   * 403/422 stands. `requireCase` has already passed, so the case is
   * same-tenant and a case-bound row cannot pollute another tenant's trail.
   */
  async function refuseApproval(
    context: TenantContext,
    caseId: string,
    metadata: { readonly bad_signature: true } | { readonly incomplete: true },
  ): Promise<void> {
    try {
      const event = caseAuditEvent(context, caseId, "approval_refused", metadata);
      await store.appendAudit(caseId, event);
      await mirrorCaseEvent(context, event);
    } catch {
      // Fail open for rejections (PR1/PR2 posture).
    }
  }

  /**
   * Subject scoping applies in live mode to every role except clinician/org_admin/support_readonly, who keep
   * tenant-wide read access per the role matrix (support_readonly remains read-only at the action layer).
   * Demo mode is never scoped: its synthetic context already spans every demo role.
   */
  function isSubjectScoped(context: Awaited<ReturnType<typeof contextFor>>): boolean {
    return (
      !demoMode &&
      !context.roles.includes("clinician") &&
      !context.roles.includes("org_admin") &&
      !context.roles.includes("support_readonly")
    );
  }

  /**
   * Fails closed with the same 404 as a nonexistent case when the stored subject binding is not the caller's.
   * Emits a PHI-free `subject_access_denied` platform/ledger row (fail-open: the 404 is the security decision).
   */
  async function requireSubjectAccess(context: Awaited<ReturnType<typeof contextFor>>, id: string): Promise<void> {
    if (!isSubjectScoped(context)) return;
    const storedSubject = await store.subjectFor(id);
    if (storedSubject !== context.subjectId) {
      try {
        const event = createPlatformAuditEvent({
          now,
          ...auditActor(context),
          action: "subject_access_denied",
          organizationId: context.organizationId,
          metadata: { subject_bound: storedSubject !== undefined },
        });
        if (platformAudit !== undefined) {
          await platformAudit(event);
        } else if (auditLedger !== undefined) {
          await auditLedger.append(platformEventToLedgerDraft(event));
        }
      } catch {
        // Fail open for rejections: the generic not_found response stands.
      }
      throw new ApiError("not_found");
    }
  }

  async function requireCase(
    c: Context,
    id: string,
    action: "case_read" | "case_write" | "clinician_approval" | "delete" | "export",
  ) {
    const context = await contextFor(c);
    const organizationId = await store.organizationFor(id);
    if (organizationId === undefined) {
      if (!demoMode || (await store.get(id)) === undefined) throw new ApiError("not_found");
      requireTenantAction(context, action, context.organizationId);
      return context;
    }
    requireTenantAction(context, action, organizationId);
    await requireSubjectAccess(context, id);
    return context;
  }

  /**
   * Authorizes creating a new case or writing to an existing case (tenant ownership + live-mode subject binding).
   * One read serves the tenant guard, the P0-1 subject check, and callers that merge with the existing record.
   */
  async function authorizeCaseWrite(
    c: Context,
    id: string,
  ): Promise<{ readonly context: Awaited<ReturnType<typeof contextFor>>; readonly existing: CaseRecord | undefined }> {
    const context = await contextFor(c);
    requireTenantAction(context, "case_write", context.organizationId);
    const owner = await store.organizationFor(id);
    const existing = await store.get(id);
    if (owner === undefined && !demoMode && existing !== undefined) {
      throw new ApiError("not_found");
    }
    if (owner !== undefined) {
      requireTenantAction(context, "case_write", owner);
    }
    // A subject-scoped caller may only update a case already bound to them; an unbound legacy case cannot be
    // claimed this way. New cases are stamped with the caller's authenticated subject inside `upsert`.
    if (existing !== undefined) {
      await requireSubjectAccess(context, id);
    }
    return { context, existing };
  }

  /**
   * Server-binds consent fields on a live upsert (F-02). Mirrors the approve route's server-overwrite pattern for
   * `clinicianId`/`approvedAtISO` and the fabrication rejection above it:
   * - a client-supplied provider that is not the configured server provider is refused (`invalid_request`);
   * - a client-supplied subject other than the verified caller is refused (`invalid_request`);
   * - `recordedAtISO`, `expiresAtISO` and `withdrawnAtISO` are always derived from the server clock
   *   (`withdrawnAtISO` only for a declined consent), so a forged expiry or backdated grant is overwritten;
   * - for a consent id that is already stored, its server-bound fields are preserved verbatim.
   * Demo mode passes consents through unstamped: it is the synthetic single-tenant harness, and the shipped demo
   * flow (including the `"DEMO_MODE"` provider label) must keep working there unchanged.
   */
  function bindConsentsToServer(
    data: CaseRecord,
    subjectId: string,
    existing: CaseRecord | undefined,
  ): CaseRecord {
    if (demoMode) return data;
    const nowMs = (auth.now ?? Date.now)();
    const nowISO = new Date(nowMs).toISOString();
    const expiresAtISO = new Date(nowMs + SERVER_CONSENT_TTL_MS).toISOString();
    const consents: ConsentRecordType[] = data.consents.map((consent) => {
      const stored = existing?.consents.find((item) => item.id === consent.id);
      if (stored !== undefined) {
        return {
          id: consent.id,
          kind: consent.kind,
          granted: consent.granted,
          language: consent.language,
          ...(consent.textVersion === undefined ? {} : { textVersion: consent.textVersion }),
          recordedAtISO: stored.recordedAtISO,
          ...(stored.cloudProvider === undefined ? {} : { cloudProvider: stored.cloudProvider }),
          ...(stored.subjectId === undefined ? {} : { subjectId: stored.subjectId }),
          ...(stored.expiresAtISO === undefined ? {} : { expiresAtISO: stored.expiresAtISO }),
          ...(stored.withdrawnAtISO === undefined ? {} : { withdrawnAtISO: stored.withdrawnAtISO }),
        };
      }
      if (
        consent.cloudProvider !== undefined &&
        consent.cloudProvider !== serverConsentProvider
      ) {
        throw new ApiError("invalid_request", ["consents"]);
      }
      if (consent.subjectId !== undefined && consent.subjectId !== subjectId) {
        throw new ApiError("invalid_request", ["consents"]);
      }
      return {
        id: consent.id,
        kind: consent.kind,
        granted: consent.granted,
        language: consent.language,
        ...(consent.textVersion === undefined ? {} : { textVersion: consent.textVersion }),
        recordedAtISO: nowISO,
        ...(consent.kind === "cloud_processing" ? { cloudProvider: serverConsentProvider } : {}),
        subjectId,
        expiresAtISO,
        ...(consent.granted ? {} : { withdrawnAtISO: nowISO }),
      };
    });
    return { ...data, consents };
  }

  app.post("/v1/cases", async (c) => {
    enforceCaseRateLimit(c);
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = CaseRecord.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const idempotencyKey = c.req.header("Idempotency-Key");
    if (idempotencyKey !== undefined && idempotencyKey !== parsed.data.id) {
      throw new ApiError("invalid_request", ["Idempotency-Key"]);
    }
    if (
      parsed.data.clinicianStatus !== "needs_review" ||
      parsed.data.prescriptions.length > 0 ||
      parsed.data.auditEvents.length > 0
    ) {
      throw new ApiError("invalid_request", ["clinicianStatus", "prescriptions", "auditEvents"]);
    }
    const { context, existing: existingRecord } = await authorizeCaseWrite(c, parsed.data.id);
    // P0-2: the server derives red-flag state from the submitted answers; the client's value is never stored as
    // current state. `not_screened` is the placeholder every existing builder sends before a screen runs, so it
    // is overwritten with the derived value in both modes. Any other client claim that disagrees with the
    // derivation is a forgery signal in live mode and is rejected (400, same server-owned pattern as the
    // prescriptions/audit rejection above); in demo mode the derived value wins silently so hand-set demo
    // fixtures keep working. This runs after the tenant/subject checks so a mismatch response cannot oracle
    // a foreign case's existence.
    // Phrase matching is enabled only for locales with a signature-verified clinician
    // sign-off record matching the exact bundled pack digest. No store/record keeps the
    // bundled machine-draft pack fail-closed for spoken phrases.
    const reviewRecords =
      reviewStore === undefined
        ? []
        : await reviewStore.list({ packKind: "red_flags", packId: BUNDLED_RED_FLAG_PACK_ID });
    const verifyReview = reviewVerifier(
      trustedReviewerKeys.length > 0
        ? { trustedPublicKeys: trustedReviewerKeys }
        : demoMode
          ? {}
          : { requirePinnedKey: true },
    );
    const reviewedLocales = reviewedRedFlagLocales(bundledRedFlagPack, reviewRecords, {
      verifySignature: verifyReview,
    });
    const derived = deriveServerRedFlags(parsed.data, reviewedLocales);
    if (
      !demoMode &&
      parsed.data.redFlagState !== "not_screened" &&
      parsed.data.redFlagState !== derived.state
    ) {
      throw new ApiError("invalid_request", ["redFlagState"]);
    }
    // F-02: bind consents to the server (provider, subject, server-clock timestamps) after the tenant,
    // subject and red-flag checks above, so a forged-provider/subject rejection cannot oracle a foreign
    // case either. Stored consent ids keep their stored server-bound fields verbatim inside the binder.
    const consentBound = bindConsentsToServer(parsed.data, context.subjectId, existingRecord);
    const routing = routeRedFlags(derived);
    const serverRecord = {
      ...consentBound,
      facts: downgradeClientFacts(consentBound.facts),
      redFlagState: derived.state,
      redFlagEvidence: [...routing.evidence],
    };
    const { created } = await store.upsert(serverRecord, context.organizationId, context.subjectId);
    // Audit emission is part of the state change (E5 PR1, fail-closed per design §0):
    // appended before the response, so a failed append returns no 2xx. Consent kinds are
    // derived by diffing the previously stored record against the stored (server-bound) one.
    const transitions = consentTransitions(existingRecord, serverRecord);
    const events: AuditEvent[] = [
      caseAuditEvent(context, parsed.data.id, created ? "case_created" : "case_updated", { created }),
    ];
    if (transitions.granted.length > 0) {
      events.push(
        caseAuditEvent(
          context,
          parsed.data.id,
          "consent_granted",
          Object.fromEntries(transitions.granted.map((kind) => [kind, true])),
        ),
      );
    }
    if (transitions.withdrawn.length > 0) {
      events.push(
        caseAuditEvent(
          context,
          parsed.data.id,
          "consent_withdrawn",
          Object.fromEntries(transitions.withdrawn.map((kind) => [kind, true])),
        ),
      );
    }
    for (const event of events) {
      await store.appendAudit(parsed.data.id, event);
      await mirrorCaseEvent(context, event);
    }
    return c.json((await store.get(parsed.data.id)) ?? serverRecord, created ? 201 : 200);
  });

  app.get("/v1/cases/:id", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    await requireCase(c, id, "case_read");
    const record = await store.get(id);
    if (record === undefined) {
      throw new ApiError("not_found");
    }
    return c.json(record);
  });

  app.get("/v1/cases/:id/receipt", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    await requireCase(c, id, "case_read");
    const receipt = await store.receiptFor(id);
    if (receipt === undefined) {
      throw new ApiError("not_found");
    }
    return c.json(receipt);
  });

  app.get("/v1/cases/:id/fhir", async (c) => {
    const id = requireUuid(c.req.param("id"), "id");
    const queries = c.req.queries();
    if (Object.keys(queries).some((key) => key !== "profile")) {
      throw new ApiError("invalid_request", ["query"]);
    }
    const profileValues = queries.profile ?? [];
    if (profileValues.length > 1) throw new ApiError("invalid_request", ["profile"]);
    const profile = profileValues[0];
    if (profile !== undefined && profile !== "ips" && !isNdhmProfileKey(profile)) {
      throw new ApiError("invalid_request", ["profile"]);
    }
    const context = await requireCase(c, id, "export");
    const record = await store.get(id);
    if (record === undefined) throw new ApiError("not_found");
    // Latest cloud-processing consent controls disclosure: a declined, withdrawn or
    // expired consent fails closed with consent_required before the audit append or
    // bundle build. A case with no cloud-processing record keeps legacy behaviour.
    const cloudConsents = record.consents.filter((consent) => consent.kind === "cloud_processing");
    const latestCloud =
      cloudConsents.length === 0
        ? undefined
        : cloudConsents.reduce((latest, current) =>
            Date.parse(current.recordedAtISO) >= Date.parse(latest.recordedAtISO) ? current : latest,
          );
    if (
      latestCloud !== undefined &&
      (!latestCloud.granted ||
        latestCloud.withdrawnAtISO !== undefined ||
        (latestCloud.expiresAtISO !== undefined && Date.parse(latestCloud.expiresAtISO) <= now()))
    ) {
      throw new ApiError("consent_required");
    }
    // Disclosure audit before the bundle leaves (fail-closed, design §0/§1.2): a failed
    // append returns 500 and no FHIR document. The bundle is built from the pre-append
    // snapshot, so its content is unchanged by the audit write itself.
    const exportEvent = caseAuditEvent(context, id, "export_fhir", { export_fhir: true });
    await store.appendAudit(id, exportEvent);
    await mirrorCaseEvent(context, exportEvent);
    const bundle =
      profile === undefined
        ? toFhirR4Bundle(record)
        : profile === "ips"
          ? toIpsR4BundleFromCase(record)
          : toNdhmProfileBundleFromCase(record, profile);
    return c.body(JSON.stringify(bundle), 200, { "content-type": "application/fhir+json" });
  });

  app.get("/v1/cases", async (c) => {
    const queries = c.req.queries();
    if (Object.keys(queries).some((key) => !QUERY_KEYS.has(key))) {
      throw new ApiError("invalid_request", ["query"]);
    }
    const statusValues = queries.status ?? [];
    const cursorValues = queries.cursor ?? [];
    if (statusValues.length > 1 || cursorValues.length > 1) {
      throw new ApiError("invalid_request", ["query"]);
    }

    let status: CaseStatus | undefined;
    const rawStatus = statusValues[0];
    if (rawStatus !== undefined) {
      const parsed = CaseStatus.safeParse(rawStatus);
      if (!parsed.success) {
        throw new ApiError("invalid_request", ["status"]);
      }
      status = parsed.data;
    }

    const rawCursor = cursorValues[0];
    const cursor = rawCursor === undefined ? undefined : requireUuid(rawCursor, "cursor");
    const context = await contextFor(c);
    requireTenantAction(context, "case_read", context.organizationId);
    const page = await store.list({
      status,
      cursor,
      limit: LIST_PAGE_SIZE,
      organizationId: context.organizationId,
      includeUnowned: demoMode,
      ...(isSubjectScoped(context) ? { subjectId: context.subjectId } : {}),
    });
    return c.json({ items: page.items, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) });
  });

  app.delete("/v1/cases/:id", async (c) => {
    enforceCaseRateLimit(c);
    const id = requireUuid(c.req.param("id"), "id");
    const context = await requireCase(c, id, "delete");
    // A case-bound event would be erased with the case, so `case_deleted` goes to the
    // platform sink before the shred (design §1.2/§3.3). Fail-closed: a throwing sink aborts
    // the deletion and the case remains. Exactly once: in `createApp` the platform sink
    // already writes the ledger entry; the direct ledger append is only the fallback
    // for a caller that wires a ledger without a platform sink.
    const emitCaseDeleted = async (): Promise<void> => {
      const platformEvent = createPlatformAuditEvent({
        now,
        ...auditActor(context),
        action: "case_deleted",
        organizationId: context.organizationId,
        caseId: id,
        route: sanitizeRoute(c.req.method, c.req.path),
        metadata: { case_deleted: true },
      });
      if (platformAudit !== undefined) {
        await platformAudit(platformEvent);
      } else if (auditLedger !== undefined) {
        await auditLedger.append(platformEventToLedgerDraft(platformEvent));
      }
    };

    if (deletionStore === undefined) {
      // Direct registration without a register (legacy path): hard delete after emission.
      await emitCaseDeleted();
      await store.delete(id);
      return c.body(null, 204);
    }

    // X13 register-first path: a live case is deleted only through the deletion register —
    // create/reuse the entry, verify it as the authenticated caller, then purge (tombstone
    // shred + signed certificate in the register). No hard-delete bypass remains in the app.
    if ((await store.get(id)) === undefined) {
      throw new ApiError("not_found");
    }
    if (store.tombstoneCase === undefined || store.tombstoneFor === undefined) {
      throw new Error("case store does not support tombstone deletion");
    }
    const organizationId = (await store.organizationFor(id)) ?? context.organizationId;
    const atISO = new Date(now()).toISOString();
    let entry = await deletionStore.getForCase(organizationId, id);
    if (entry?.state === "legal_hold_paused" || entry?.legalHold || entry?.state === "rejected") {
      // A held or rejected deletion does not delete: fail closed before any emission or shred,
      // so the case (and its legal-hold protection) remains exactly as it was.
      throw new ApiError("conflict", ["state"]);
    }
    if (entry === undefined) {
      entry = await deletionStore.create({
        organizationId,
        caseId: id,
        subjectRef: pseudonymisedSubjectRef(context.subjectId),
        reasonCode: "subject_request",
        requestedAtISO: atISO,
      });
    }
    if (entry.state === "requested") {
      entry = await deletionStore.verify(organizationId, entry.id, {
        atISO,
        verifiedByRef: pseudonymisedSubjectRef(context.subjectId),
      });
    }
    // Emission sits between verify and purge: a throwing sink leaves the case live (the entry
    // stays verified and the scheduler or a retry completes it), never deleted-without-audit.
    await emitCaseDeleted();
    if (entry.state === "purged") {
      // A restored backup resurrecting a case whose register entry already purged (certificate
      // replay not yet run): retire it under the same deletion id instead of serving it.
      await store.tombstoneCase(id, {
        deletedAtISO: atISO,
        deletionId: entry.id,
        ...(entry.verifiedByRef === undefined ? {} : { actorRef: entry.verifiedByRef }),
      });
      return c.body(null, 204);
    }
    // The purge worker's own `deletion_purged` catalogue emission is deliberately not wired
    // here: this route emits the fail-closed `case_deleted` platform event above, so exactly
    // one platform event records a route-driven deletion. Scheduler-driven purges emit
    // `deletion_purged` instead. Certificates are signed with the app receipt key when one
    // is pinned (durable identity), else the worker's labelled ephemeral signer.
    const outcome = await purgeDeletionRequest(
      {
        caseStore: store,
        deletionStore,
        certificateSigner: { keys: receiptSigningKeys, keyLabel: "receipt-signing-key" },
        now: () => new Date(now()),
      },
      { organizationId, deletionId: entry.id, atISO },
    );
    if (outcome.kind !== "purged") {
      if (
        outcome.reason === "legal_hold_paused" ||
        outcome.reason === "rejected" ||
        outcome.reason === "not_verified"
      ) {
        throw new ApiError("conflict", ["state"]);
      }
      throw new Error("deletion purge could not complete");
    }
    return c.body(null, 204);
  });

  app.post("/v1/cases/:id/approve", async (c) => {
    enforceCaseRateLimit(c);
    const id = requireUuid(c.req.param("id"), "id");
    const context = await requireCase(c, id, "clinician_approval");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const input = isRecord(body) ? body.prescription : undefined;
    if (!isRecord(input)) {
      throw new ApiError("invalid_request", ["prescription"]);
    }
    if ((await store.get(id)) === undefined) {
      throw new ApiError("not_found");
    }

    // Server-side approval enforcement (R3): with trusted clinician keys configured the approval must be
    // signed by one of them; in live mode (demoMode=false) a valid signature is required even when no
    // keys are configured — `approvalSignatureValid` can never verify against an empty key list, so an
    // unsigned (or unverifiable) live approval is refused fail-closed until the operator pins
    // CLINICIAN_TRUSTED_KEYS. Demo mode with no keys keeps the historic unsigned demo path. Stripping
    // or altering the signature is refused before any prescription is stored.
    if (trustedClinicianKeys.length > 0 || !demoMode) {
      const signature = isRecord(body) ? body.signature : undefined;
      if (!approvalSignatureValid(signature, { caseId: id, prescription: input }, trustedClinicianKeys)) {
        await refuseApproval(context, id, { bad_signature: true });
        throw new ApiError("approval_signature_invalid");
      }
    }

    const approval = createApprovedInstruction({
      ...input,
      clinicianId: context.subjectId,
      approvedAtISO: new Date((auth.now ?? Date.now)()).toISOString(),
    });
    if (!approval.ok) {
      await refuseApproval(context, id, { incomplete: true });
      throw new ApiError("incomplete_approval", approval.missing);
    }

    const { prescriptionId, ...fields } = approval.value;
    const prescription = Prescription.safeParse({ id: prescriptionId, ...fields });
    if (!prescription.success) {
      await refuseApproval(context, id, { incomplete: true });
      throw new ApiError("incomplete_approval", ["prescription"]);
    }

    const event: AuditEvent = {
      id: createAuditId(),
      atISO: prescription.data.approvedAtISO,
      actorType: "clinician",
      actorId: approval.value.clinicianId,
      action: "approve_instruction",
      caseId: id,
      // The signed receipt reuses this event's id (below); the metadata boolean
      // is the catalogue's receipt marker — never a second receipt event with
      // a second id (design §1.3 `receipt_issued`).
      metadata: { receipt_issued: true },
    };
    // Signed before the store write, so a signing failure stores no approval and no receipt.
    const receipt = issueApprovalReceipt({
      receiptId: event.id,
      caseId: id,
      prescription: prescription.data,
      keys: receiptSigningKeys,
    });
    await store.approve(id, prescription.data, event, receipt);
    await mirrorCaseEvent(context, event);
    return c.json({ ...approval.value, receipt });
  });

  app.post("/v1/cases/:id/consultation", async (c) => {
    enforceCaseRateLimit(c);
    const id = requireUuid(c.req.param("id"), "id");
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = ConsultationSaveSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    if (parsed.data.caseId !== id) {
      throw new ApiError("invalid_request", ["caseId"]);
    }
    // X7: the key itself is not trusted as proof of anything (tenant/subject
    // checks below still run first for the write), but a present key must be
    // a bounded token. Deduplication is by snapshot content (see
    // mergeConsultationTranscript), so a retry after a lost response — with
    // or without the header — leaves the stored transcript unchanged.
    const idempotencyKey = c.req.header("Idempotency-Key");
    if (idempotencyKey !== undefined && !/^[^\s]{1,256}$/.test(idempotencyKey)) {
      throw new ApiError("invalid_request", ["Idempotency-Key"]);
    }

    const language = lookupLanguage(bundledRegistry, parsed.data.languageTag);
    const { context, existing } = await authorizeCaseWrite(c, id);

    const consultationText = formatConsultationTranscript(parsed.data.messages);
    const transcriptOriginal = mergeConsultationTranscript(existing?.transcriptOriginal, consultationText);

    const record = CaseRecord.parse(
      existing !== undefined
        ? {
            ...existing,
            ...(existing.languageDetected === undefined ? { languageDetected: language.bcp47 } : {}),
            languagesSpoken: [...new Set([...existing.languagesSpoken, language.bcp47])],
            scriptsObserved: [...new Set([...existing.scriptsObserved, language.script])],
            transcriptOriginal,
          }
        : {
            id,
            createdAtISO: new Date(now()).toISOString(),
            languageDetected: language.bcp47,
            languagesSpoken: [language.bcp47],
            scriptsObserved: [language.script],
            capabilityAtCapture: language.tier,
            facts: [],
            consents: [],
            answers: [],
            transcriptOriginal,
            translationStatus: "not_requested",
            ocrCandidates: [],
            redFlagState: "not_screened",
            redFlagEvidence: [],
            clinicianStatus: "needs_review",
            prescriptions: [],
            provenance: [],
            auditEvents: [],
          },
    );

    // Byte-identical retry (lost response re-sent by the client): the merged
    // record equals the stored one, so skip the write and the duplicate
    // audit event entirely — the retry is a no-op, not a second update.
    if (
      existing !== undefined &&
      record.transcriptOriginal === existing.transcriptOriginal &&
      record.languageDetected === existing.languageDetected &&
      sameStringList(record.languagesSpoken, existing.languagesSpoken) &&
      sameStringList(record.scriptsObserved, existing.scriptsObserved)
    ) {
      return c.json(
        ConsultationSaveResponseSchema.parse({ ok: true, caseId: id, messageCount: parsed.data.messages.length }),
        200,
      );
    }

    const { created } = await store.upsert(record, context.organizationId, context.subjectId);
    const event = caseAuditEvent(context, id, created ? "case_created" : "case_updated", { created });
    await store.appendAudit(id, event);
    await mirrorCaseEvent(context, event);

    return c.json(
      ConsultationSaveResponseSchema.parse({
        ok: true,
        caseId: id,
        messageCount: parsed.data.messages.length,
      }),
      200,
    );
  });
}
