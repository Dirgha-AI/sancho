import type { TenantContext } from "@sancho/core";
import { ApiError, type ErrorCode } from "../errors.js";
import { platformEventToLedgerDraft, type AuditLedgerStore } from "./audit-ledger.js";
import {
  createPlatformAuditEvent,
  type PlatformAuditAction,
  type PlatformAuditEvent,
  type PlatformAuditSink,
} from "./platform-audit.js";

/**
 * E5 PR3 catalogue emission helpers (design §1.3–§1.6).
 *
 * Every event built here is PHI-free by construction: the only fields are a
 * server-minted id/timestamp, the verified actor, a sanitized route template,
 * an optional verified case reference, and number/boolean metadata from a
 * fixed per-action vocabulary. Provider names/models, transcripts, chat
 * messages, consent text, guardrail *free* reasons and upstream error bodies
 * never enter. Guardrail reason strings (some >32 chars, illegal as metadata
 * keys) are encoded through the fixed short-key map below; an unmapped reason
 * collapses to `reason_other` plus `reason_count`, so the vocabulary can never
 * grow by accident.
 *
 * Ledger mirroring (PR2): in `createApp` the platform sink already writes the
 * ledger row first (`createLedgerPlatformAuditSink`), so catalogue events go
 * through the sink exactly once. When a route is wired with a ledger but no
 * platform sink, the draft is appended directly — the same fallback
 * `case_deleted` uses — never both (no double content, eventId referenced once).
 *
 * Posture: pass `fail_closed` for disclosures/state changes (provider result,
 * voice token, released research brief — the audit throw fails the action and
 * nothing is returned) and `fail_open` for rejections/degradations (consent /
 * guardrail / provider failures — the original refusal stands even if the
 * sink throws; PR1/PR2 semantics).
 */

export interface CatalogueAuditDeps {
  readonly platformAudit?: PlatformAuditSink;
  readonly auditLedger?: AuditLedgerStore;
  readonly now?: () => number;
}

/**
 * Audit actor for a verified caller. Core's enum has no `org_admin`/`support`
 * value (design §0), so clinician-like roles map to `clinician`,
 * patient/caregiver to `patient`, everything else to `system`; `actorId` is
 * always the verified token subject, never a body field.
 */
export function actorForContext(
  context: TenantContext,
): Pick<PlatformAuditEvent, "actorType" | "actorId"> {
  const actorType = context.roles.some((role) => role === "clinician" || role === "org_admin")
    ? "clinician"
    : context.roles.some((role) => role === "patient" || role === "caregiver")
      ? "patient"
      : "system";
  return { actorType, actorId: context.subjectId };
}

export async function emitCatalogueEvent(
  deps: CatalogueAuditDeps,
  input: {
    readonly actorType: PlatformAuditEvent["actorType"];
    readonly actorId: string;
    readonly action: PlatformAuditAction;
    readonly organizationId?: string;
    readonly caseId?: string;
    readonly route?: string;
    readonly metadata?: Readonly<Record<string, number | boolean>>;
    /** `fail_closed` rethrows sink failures; `fail_open` swallows them. */
    readonly posture: "fail_closed" | "fail_open";
  },
): Promise<void> {
  const emit = async (): Promise<void> => {
    if (deps.platformAudit === undefined && deps.auditLedger === undefined) return;
    const event = createPlatformAuditEvent({
      now: deps.now ?? Date.now,
      actorType: input.actorType,
      actorId: input.actorId,
      action: input.action,
      ...(input.organizationId === undefined ? {} : { organizationId: input.organizationId }),
      ...(input.caseId === undefined ? {} : { caseId: input.caseId }),
      ...(input.route === undefined ? {} : { route: input.route }),
      ...(input.metadata === undefined ? {} : { metadata: { ...input.metadata } }),
    });
    if (deps.platformAudit !== undefined) {
      // In createApp this sink writes the PR2 ledger entry first, then notifies.
      await deps.platformAudit(event);
    } else if (deps.auditLedger !== undefined) {
      await deps.auditLedger.append(platformEventToLedgerDraft(event));
    }
  };
  if (input.posture === "fail_open") {
    try {
      await emit();
    } catch {
      // Fail open for rejections: the refusal being audited is the decision.
    }
  } else {
    await emit();
  }
}

/** Provider capability keys: the `<key>_invoked` / `<key>_failed` action stems. */
export const PROVIDER_ROUTE_KEYS = [
  "asr",
  "lid",
  "translate",
  "tts",
  "ocr",
  "extract",
  "chat",
  "crew",
  "voice",
] as const;
export type ProviderRouteKey = (typeof PROVIDER_ROUTE_KEYS)[number];

export function providerInvokedAction(key: ProviderRouteKey): PlatformAuditAction {
  return `${key}_invoked` as PlatformAuditAction;
}

export function providerFailedAction(key: ProviderRouteKey): PlatformAuditAction {
  return `${key}_failed` as PlatformAuditAction;
}

/** Success metadata: egress to a configured provider happened (`chat` demo fallback reports `provider_configured: false`). */
export function providerInvokedMetadata(providerConfigured: boolean): Record<string, number | boolean> {
  return { provider_configured: providerConfigured, success: true };
}

/** The one failure-class boolean (mirrors `authn_failed`): exactly one true. */
export const PROVIDER_FAILURE_KEYS = [
  "timeout",
  "provider_error",
  "provider_unconfigured",
  "unsupported_language",
  "rate_limited",
] as const;
export type ProviderFailureKey = (typeof PROVIDER_FAILURE_KEYS)[number];

/**
 * Maps a thrown provider-route error to its failure class, or `undefined`
 * when the error is not a provider failure (structural `invalid_request`,
 * tenant/`not_found` refusals before any egress attempt, consent refusals —
 * those carry their own catalogue row). Non-`ApiError` throws from a provider
 * call are provider errors by construction (the runner maps them upstream).
 */
export function providerFailureKey(error: unknown): ProviderFailureKey | undefined {
  if (error instanceof ApiError) {
    const code: ErrorCode = error.code;
    if (
      code === "timeout" ||
      code === "provider_error" ||
      code === "provider_unconfigured" ||
      code === "unsupported_language" ||
      code === "rate_limited"
    ) {
      return code;
    }
    return undefined;
  }
  return "provider_error";
}

export function providerFailedMetadata(
  failure: ProviderFailureKey,
  providerConfigured: boolean,
): Record<string, number | boolean> {
  return {
    provider_configured: providerConfigured,
    timeout: failure === "timeout",
    provider_error: failure === "provider_error",
    provider_unconfigured: failure === "provider_unconfigured",
    unsupported_language: failure === "unsupported_language",
    rate_limited: failure === "rate_limited",
  };
}

/**
 * Fixed guardrail reason → short metadata-key map. Keys obey the core/ledger
 * grammar (`^[a-z_]{1,32}$`); full reason strings such as
 * `research_consent_missing_or_declined` (35 chars) cannot be keys, and the
 * full string is never stored — the HTTP `fields` list is the only place a
 * client sees it, per the existing `errors.ts` reason-code convention.
 */
export const GUARDRAIL_REASON_METADATA_KEYS: Readonly<Record<string, string>> = {
  prohibited_action: "reason_prohibited",
  unknown_action_fail_closed: "reason_unknown_action",
  unknown_source_fail_closed: "reason_unknown_source",
  unknown_red_flag_state_fail_closed: "reason_unknown_red_flag",
  unknown_pack_review_fail_closed: "reason_unknown_pack_review",
  red_flag_triggered_non_emergency_refused: "reason_red_flag_triggered",
  red_flag_triggered_emergency_route: "reason_emergency_route",
  red_flag_unclear_requires_clinician_review: "reason_red_flag_unclear",
  mic_consent_missing_or_declined: "reason_mic_consent",
  camera_consent_missing_or_declined: "reason_camera_consent",
  research_consent_missing_or_declined: "reason_research_consent",
  cloud_consent_missing_or_declined: "reason_cloud_consent",
  model_draft_clamped: "reason_model_draft_clamped",
  model_draft_requires_clinician_review: "reason_model_draft_review",
  photo_candidate_unconfirmed_requires_clinician_review: "reason_photo_candidate",
  photo_candidate_cannot_become_instruction: "reason_photo_instruction",
  machine_draft_spoken_input_requires_clinician_review: "reason_machine_draft_voice",
  machine_draft_pack_cannot_clear_red_flag: "reason_machine_draft_pack",
  low_or_missing_asr_confidence_abstain_clinician_review: "reason_low_asr",
};

/** Boolean-per-reason metadata over the fixed vocabulary, plus the total count. */
export function guardrailReasonMetadata(
  reasons: readonly string[],
  extra: Readonly<Record<string, number | boolean>> = {},
): Record<string, number | boolean> {
  const metadata: Record<string, number | boolean> = { ...extra, reason_count: reasons.length };
  for (const reason of reasons) {
    const key = GUARDRAIL_REASON_METADATA_KEYS[reason] ?? "reason_other";
    metadata[key] = true;
  }
  return metadata;
}
