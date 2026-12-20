/**
 * Clinician workflow breadth (SA12): pure model for the clinician workspace.
 *
 * Covers per-fact review helpers, SOAP note templates, orders/labs/meds
 * sections with linked evidence quotes, simple slot scheduling, two-step
 * approval (request + second, different clinician sign-off), queue handoff
 * and role inboxes, PHI-redacted handoff summaries, and the offline queue
 * snapshot. Every mutating action returns a structural AuditEvent that the
 * screen appends to the case audit timeline. No network or browser APIs are
 * used here so the model stays deterministic and unit-testable.
 */

import type { AuditEvent, CaseRecord } from "@sancho/core";
import { redactText, type RedactionFinding } from "@sancho/governance";
import { applyFactDecision, type FactDecision } from "./facts";

export const WORKFLOW_ACTION = {
  soapUpdated: "soap_note_updated",
  sectionAdded: "section_item_added",
  scheduleBooked: "schedule_booked",
  approvalRequested: "approval_requested",
  approvalSecondSigned: "approval_second_signed",
  approvalCancelled: "approval_cancelled",
  approvalRefused: "approval_refused",
  handoff: "queue_handoff",
} as const;

export type WorkflowAuditMetadata = Readonly<Record<string, number | boolean>>;

export interface AuditContext {
  readonly caseId: string;
  readonly actorId: string;
  readonly nowISO: string;
  readonly newAuditId: () => string;
}

export function workflowAudit(
  context: AuditContext,
  action: string,
  metadata?: WorkflowAuditMetadata,
): AuditEvent {
  const actorId = context.actorId.trim();
  return {
    id: context.newAuditId(),
    atISO: context.nowISO,
    actorType: "clinician",
    actorId: actorId.length > 0 ? actorId : "unsigned",
    action,
    caseId: context.caseId,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

export function appendAudit(record: CaseRecord, event: AuditEvent): CaseRecord {
  return { ...record, auditEvents: [...record.auditEvents, event] };
}

/** Per-fact decision wrapper that also exposes the audit event to callers. */
export function reviewFact(
  record: CaseRecord,
  factId: string,
  decision: FactDecision,
  actor: { readonly clinicianId: string; readonly now: string },
  newAuditId: () => string,
): { readonly record: CaseRecord; readonly event: AuditEvent } {
  return applyFactDecision(record, factId, decision, actor, newAuditId);
}

/* ------------------------------------------------------------------ */
/* Role inbox + queue handoff                                          */
/* ------------------------------------------------------------------ */

export type ClinicianRole = "clinician" | "supervisor";
export const CLINICIAN_ROLES: readonly ClinicianRole[] = ["clinician", "supervisor"];

export type QueueWorkflowStatus = "waiting" | "in_review" | "handed_off" | "done";

export interface WorkflowQueueItem {
  readonly id: string;
  readonly caseId: string;
  readonly role: ClinicianRole;
  readonly status: QueueWorkflowStatus;
  readonly redFlagState: string;
  readonly createdAtISO: string;
  readonly languageTag: string;
  readonly assignedTo?: string;
  readonly handoffNote?: string;
}

function priority(state: string): number {
  return state === "triggered" ? 0 : state === "unclear" ? 1 : 2;
}

/** Role inbox: items assigned to one role, triage order then oldest first. */
export function roleInbox(
  items: readonly WorkflowQueueItemInput[],
  role: ClinicianRole,
): WorkflowQueueItem[] {
  return items
    .filter((item) => item.role === role)
    .map((item) => ({ ...item }))
    .sort(
      (a, b) =>
        priority(a.redFlagState) - priority(b.redFlagState) ||
        a.createdAtISO.localeCompare(b.createdAtISO),
    );
}

export type WorkflowQueueItemInput = WorkflowQueueItem;

export function handoffQueueItem(
  item: WorkflowQueueItem,
  toRole: ClinicianRole,
  actorId: string,
  nowISO: string,
  newAuditId: () => string,
): { readonly item: WorkflowQueueItem; readonly audit: AuditEvent } {
  const audit = workflowAudit(
    { caseId: item.caseId, actorId, nowISO, newAuditId },
    WORKFLOW_ACTION.handoff,
    { to_supervisor: toRole === "supervisor" },
  );
  return {
    item: { ...item, role: toRole, status: "handed_off", assignedTo: undefined },
    audit,
  };
}

/* ------------------------------------------------------------------ */
/* SOAP note + templates                                               */
/* ------------------------------------------------------------------ */

export type SoapSection = "subjective" | "objective" | "assessment" | "plan";
export const SOAP_SECTIONS: readonly SoapSection[] = ["subjective", "objective", "assessment", "plan"];

export interface SoapNote {
  readonly subjective: string;
  readonly objective: string;
  readonly assessment: string;
  readonly plan: string;
}

export interface SoapTemplate {
  readonly id: string;
  readonly label: string;
  readonly sections: SoapNote;
}

const EMPTY_NOTE: SoapNote = { subjective: "", objective: "", assessment: "", plan: "" };

export const SOAP_TEMPLATES: readonly SoapTemplate[] = [
  { id: "blank", label: "Blank note", sections: EMPTY_NOTE },
  {
    id: "respiratory",
    label: "Respiratory review",
    sections: {
      subjective: "Patient reports cough or breathing symptoms.",
      objective: "Vitals and examination findings to be entered by the clinician.",
      assessment: "Respiratory symptoms under clinician review.",
      plan: "Review findings and arrange follow-up.",
    },
  },
  {
    id: "follow_up",
    label: "Follow-up review",
    sections: {
      subjective: "Patient reports change since the last visit.",
      objective: "Interval history and examination findings to be entered.",
      assessment: "Follow-up assessment pending clinician sign-off.",
      plan: "Confirm the plan with the patient and book the next slot.",
    },
  },
];

export function createSoapNote(templateId: string = "blank"): SoapNote {
  const template = SOAP_TEMPLATES.find((entry) => entry.id === templateId) ?? SOAP_TEMPLATES[0]!;
  return { ...template.sections };
}

export function updateSoapSection(note: SoapNote, section: SoapSection, value: string): SoapNote {
  return { ...note, [section]: value };
}

export function soapNoteIsEmpty(note: SoapNote): boolean {
  return SOAP_SECTIONS.every((section) => note[section].trim() === "");
}

export function saveSoapNote(
  record: CaseRecord,
  note: SoapNote,
  context: AuditContext,
): { readonly record: CaseRecord; readonly audit: AuditEvent } {
  const filled = SOAP_SECTIONS.filter((section) => note[section].trim() !== "").length;
  const audit = workflowAudit(context, WORKFLOW_ACTION.soapUpdated, { filled_sections: filled });
  return { record: appendAudit(record, audit), audit };
}

/* ------------------------------------------------------------------ */
/* Linked evidence quotes + orders/labs/meds sections                  */
/* ------------------------------------------------------------------ */

export interface EvidenceLink {
  readonly quote: string;
  readonly ref?: string;
}

export function makeEvidenceLink(quote: string, ref?: string): EvidenceLink {
  const trimmedQuote = quote.trim();
  if (trimmedQuote.length === 0) throw new Error("evidence quote required");
  const trimmedRef = ref?.trim() ?? "";
  return { quote: trimmedQuote, ...(trimmedRef === "" ? {} : { ref: trimmedRef }) };
}

export type SectionKind = "orders" | "labs" | "meds";
export const SECTION_KINDS: readonly SectionKind[] = ["orders", "labs", "meds"];

export interface SectionEntry {
  readonly id: string;
  readonly section: SectionKind;
  readonly label: string;
  readonly status: "draft" | "pending" | "approved";
  readonly evidence?: EvidenceLink;
}

export interface NewSectionEntryInput {
  readonly section: SectionKind;
  readonly label: string;
  readonly quote?: string;
  readonly ref?: string;
}

export function addSectionEntry(
  entries: readonly SectionEntry[],
  input: NewSectionEntryInput,
  context: AuditContext,
): { readonly entries: readonly SectionEntry[]; readonly entry: SectionEntry; readonly audit: AuditEvent } {
  const label = input.label.trim();
  if (label.length === 0) throw new Error("section label required");
  const quote = input.quote?.trim() ?? "";
  const evidence = quote === "" ? undefined : makeEvidenceLink(quote, input.ref);
  const entry: SectionEntry = {
    id: context.newAuditId(),
    section: input.section,
    label,
    status: "draft",
    ...(evidence === undefined ? {} : { evidence }),
  };
  const audit = workflowAudit(context, WORKFLOW_ACTION.sectionAdded, {
    section_labs: input.section === "labs",
    section_meds: input.section === "meds",
    section_orders: input.section === "orders",
    has_evidence: evidence !== undefined,
  });
  return { entries: [...entries, entry], entry, audit };
}

/* ------------------------------------------------------------------ */
/* Scheduling: simple slot booking                                     */
/* ------------------------------------------------------------------ */

export interface ScheduleSlot {
  readonly date: string;
  readonly start: string;
  readonly end: string;
}

export type SlotValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "invalid_date" | "invalid_time" | "outside_hours" | "bad_range" };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOf(time: string): number {
  const match = TIME_RE.exec(time);
  if (match === null) return Number.NaN;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function validateScheduleSlot(slot: ScheduleSlot): SlotValidation {
  const dateMatch = DATE_RE.exec(slot.date);
  if (dateMatch === null) return { ok: false, reason: "invalid_date" };
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { ok: false, reason: "invalid_date" };
  }
  const start = minutesOf(slot.start);
  const end = minutesOf(slot.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return { ok: false, reason: "invalid_time" };
  if (start < 8 * 60 || end > 18 * 60) return { ok: false, reason: "outside_hours" };
  if (end <= start) return { ok: false, reason: "bad_range" };
  return { ok: true };
}

export function slotsOverlap(a: ScheduleSlot, b: ScheduleSlot): boolean {
  if (a.date !== b.date) return false;
  const aStart = minutesOf(a.start);
  const aEnd = minutesOf(a.end);
  const bStart = minutesOf(b.start);
  const bEnd = minutesOf(b.end);
  if ([aStart, aEnd, bStart, bEnd].some((value) => Number.isNaN(value))) return false;
  return aStart < bEnd && bStart < aEnd;
}

export type BookingResult =
  | { readonly booked: true; readonly slot: ScheduleSlot; readonly audit: AuditEvent }
  | {
      readonly booked: false;
      readonly reason: "invalid" | "conflict";
      readonly detail: string;
      readonly conflictWith?: ScheduleSlot;
    };

export function bookScheduleSlot(
  existing: readonly ScheduleSlot[],
  slot: ScheduleSlot,
  context: AuditContext,
): BookingResult {
  const validation = validateScheduleSlot(slot);
  if (!validation.ok) return { booked: false, reason: "invalid", detail: validation.reason };
  const conflict = existing.find((candidate) => slotsOverlap(candidate, slot));
  if (conflict !== undefined) {
    return { booked: false, reason: "conflict", detail: "conflict", conflictWith: conflict };
  }
  const normalized: ScheduleSlot = { date: slot.date, start: slot.start, end: slot.end };
  const audit = workflowAudit(context, WORKFLOW_ACTION.scheduleBooked, {
    duration_minutes: minutesOf(slot.end) - minutesOf(slot.start),
  });
  return { booked: true, slot: normalized, audit };
}

/* ------------------------------------------------------------------ */
/* Two-step approval                                                   */
/* ------------------------------------------------------------------ */

export type TwoStepStatus = "draft" | "awaiting_second" | "approved" | "cancelled";

export interface TwoStepApproval {
  readonly caseId: string;
  readonly status: TwoStepStatus;
  readonly requestedBy?: string;
  readonly requestedAtISO?: string;
  readonly secondSignedBy?: string;
  readonly secondSignedAtISO?: string;
  readonly cancelledBy?: string;
  readonly cancelledAtISO?: string;
}

export type ApprovalRefusal = "unsigned" | "not_requested" | "same_signer" | "already_approved";

export function initialTwoStepApproval(caseId: string): TwoStepApproval {
  return { caseId, status: "draft" };
}

export function requestApproval(
  state: TwoStepApproval,
  context: AuditContext,
): { readonly state: TwoStepApproval; readonly audit: AuditEvent; readonly refused?: ApprovalRefusal } {
  const actorId = context.actorId.trim();
  if (actorId.length === 0) {
    return {
      state,
      audit: workflowAudit(context, WORKFLOW_ACTION.approvalRefused, { unsigned: true }),
      refused: "unsigned",
    };
  }
  if (state.status === "approved") {
    return {
      state,
      audit: workflowAudit(context, WORKFLOW_ACTION.approvalRefused, { already_approved: true }),
      refused: "already_approved",
    };
  }
  const audit = workflowAudit(context, WORKFLOW_ACTION.approvalRequested, {});
  return {
    state: {
      caseId: state.caseId,
      status: "awaiting_second",
      requestedBy: actorId,
      requestedAtISO: context.nowISO,
    },
    audit,
  };
}

export function secondSignApproval(
  state: TwoStepApproval,
  context: AuditContext,
): { readonly state: TwoStepApproval; readonly audit: AuditEvent; readonly refused?: ApprovalRefusal } {
  const actorId = context.actorId.trim();
  if (actorId.length === 0) {
    return {
      state,
      audit: workflowAudit(context, WORKFLOW_ACTION.approvalRefused, { unsigned: true }),
      refused: "unsigned",
    };
  }
  if (state.status !== "awaiting_second") {
    return {
      state,
      audit: workflowAudit(context, WORKFLOW_ACTION.approvalRefused, { not_requested: true }),
      refused: "not_requested",
    };
  }
  if (state.requestedBy === actorId) {
    return {
      state,
      audit: workflowAudit(context, WORKFLOW_ACTION.approvalRefused, { same_signer: true }),
      refused: "same_signer",
    };
  }
  const audit = workflowAudit(context, WORKFLOW_ACTION.approvalSecondSigned, { two_step: true });
  return {
    state: {
      ...state,
      status: "approved",
      secondSignedBy: actorId,
      secondSignedAtISO: context.nowISO,
    },
    audit,
  };
}

export function cancelApproval(
  state: TwoStepApproval,
  context: AuditContext,
): { readonly state: TwoStepApproval; readonly audit: AuditEvent; readonly refused?: ApprovalRefusal } {
  const actorId = context.actorId.trim();
  if (actorId.length === 0) {
    return {
      state,
      audit: workflowAudit(context, WORKFLOW_ACTION.approvalRefused, { unsigned: true }),
      refused: "unsigned",
    };
  }
  if (state.status === "approved") {
    return {
      state,
      audit: workflowAudit(context, WORKFLOW_ACTION.approvalRefused, { already_approved: true }),
      refused: "already_approved",
    };
  }
  const audit = workflowAudit(context, WORKFLOW_ACTION.approvalCancelled, {});
  return {
    state: {
      caseId: state.caseId,
      status: "cancelled",
      cancelledBy: actorId,
      cancelledAtISO: context.nowISO,
    },
    audit,
  };
}

/* ------------------------------------------------------------------ */
/* PHI redaction + handoff summary                                     */
/* ------------------------------------------------------------------ */

export interface RedactedText {
  readonly text: string;
  readonly findings: readonly RedactionFinding[];
  readonly packReview: "machine_draft";
}

export function redactWorkflowText(value: string): RedactedText {
  const result = redactText(value);
  return { text: result.redacted, findings: result.findings, packReview: result.packReview };
}

export interface HandoffSummaryInput {
  readonly caseId: string;
  readonly transcript?: string;
  readonly note?: SoapNote;
  readonly evidence?: readonly EvidenceLink[];
}

export interface HandoffSummary {
  readonly caseId: string;
  readonly summary: string;
  readonly findings: readonly RedactionFinding[];
  readonly packReview: "machine_draft";
}

/**
 * Builds a plain handoff summary with structured identifiers redacted.
 * Honest scope: the redactor covers Aadhaar/PAN/phone/email only; names and
 * addresses are not covered (pack remains machine_draft).
 */
export function buildHandoffSummary(input: HandoffSummaryInput): HandoffSummary {
  const lines: string[] = [];
  if (input.transcript !== undefined && input.transcript.trim() !== "") {
    lines.push(`Patient words: ${input.transcript.trim()}`);
  }
  if (input.note !== undefined) {
    for (const section of SOAP_SECTIONS) {
      const value = input.note[section].trim();
      if (value !== "") lines.push(`${section}: ${value}`);
    }
  }
  for (const link of input.evidence ?? []) {
    const ref = link.ref === undefined ? "" : ` (${link.ref})`;
    lines.push(`Evidence: "${link.quote}"${ref}`);
  }
  const redacted = redactText(lines.join("\n"));
  return {
    caseId: input.caseId,
    summary: redacted.redacted,
    findings: redacted.findings,
    packReview: redacted.packReview,
  };
}

/* ------------------------------------------------------------------ */
/* Offline read snapshot                                               */
/* ------------------------------------------------------------------ */

export interface SnapshotStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const OFFLINE_SNAPSHOT_KEY = "sancho.clinician.offline.v1";

export interface OfflineQueueItem {
  readonly id: string;
  readonly caseId: string;
  readonly role: ClinicianRole;
  readonly status: QueueWorkflowStatus;
  readonly redFlagState: string;
  readonly createdAtISO: string;
  readonly languageTag: string;
  /** Redacted free-text note only; transcript and raw patient words are never stored. */
  readonly summary: string;
}

export interface OfflineSnapshot {
  readonly version: 1;
  readonly savedAtISO: string;
  readonly items: readonly OfflineQueueItem[];
}

export function buildOfflineSnapshot(
  items: readonly WorkflowQueueItem[],
  nowISO: string,
): OfflineSnapshot {
  return {
    version: 1,
    savedAtISO: nowISO,
    items: items.map((item) => ({
      id: item.id,
      caseId: item.caseId,
      role: item.role,
      status: item.status,
      redFlagState: item.redFlagState,
      createdAtISO: item.createdAtISO,
      languageTag: item.languageTag,
      summary: redactWorkflowText(item.handoffNote ?? "").text,
    })),
  };
}

export function saveOfflineSnapshot(
  storage: SnapshotStorage,
  items: readonly WorkflowQueueItem[],
  nowISO: string,
): OfflineSnapshot {
  const snapshot = buildOfflineSnapshot(items, nowISO);
  storage.setItem(OFFLINE_SNAPSHOT_KEY, JSON.stringify(snapshot));
  return snapshot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readOfflineSnapshot(storage: SnapshotStorage): OfflineSnapshot | null {
  let raw: string | null;
  try {
    raw = storage.getItem(OFFLINE_SNAPSHOT_KEY);
  } catch {
    return null;
  }
  if (raw === null || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || typeof parsed.savedAtISO !== "string") return null;
  if (!Array.isArray(parsed.items)) return null;
  const items: OfflineQueueItem[] = [];
  for (const candidate of parsed.items) {
    if (!isRecord(candidate)) return null;
    if (
      typeof candidate.id !== "string" ||
      typeof candidate.caseId !== "string" ||
      (candidate.role !== "clinician" && candidate.role !== "supervisor") ||
      typeof candidate.status !== "string" ||
      typeof candidate.redFlagState !== "string" ||
      typeof candidate.createdAtISO !== "string" ||
      typeof candidate.languageTag !== "string" ||
      typeof candidate.summary !== "string"
    ) {
      return null;
    }
    items.push({
      id: candidate.id,
      caseId: candidate.caseId,
      role: candidate.role,
      status: candidate.status as QueueWorkflowStatus,
      redFlagState: candidate.redFlagState,
      createdAtISO: candidate.createdAtISO,
      languageTag: candidate.languageTag,
      summary: candidate.summary,
    });
  }
  return { version: 1, savedAtISO: parsed.savedAtISO, items };
}

/** Builds an offline snapshot from inbox cases: metadata only, no transcript. */
export function offlineSnapshotFromInboxCases(
  cases: readonly {
    readonly id: string;
    readonly redFlagState?: string;
    readonly clinicianStatus?: string;
    readonly createdAtISO?: string;
    readonly languageTag?: string;
  }[],
  nowISO: string,
): OfflineSnapshot {
  return buildOfflineSnapshot(
    cases.map((entry) => ({
      id: entry.id,
      caseId: entry.id,
      role: "clinician" as const,
      status: (entry.clinicianStatus === "approved" ? "done" : "waiting") as QueueWorkflowStatus,
      redFlagState: entry.redFlagState ?? "not_screened",
      createdAtISO: entry.createdAtISO ?? nowISO,
      languageTag: entry.languageTag ?? "und",
    })),
    nowISO,
  );
}

/* ------------------------------------------------------------------ */
/* Deterministic queue fixture (perf budget)                           */
/* ------------------------------------------------------------------ */

const FIXTURE_FLAGS = ["triggered", "unclear", "negative_by_explicit_answer", "not_screened"] as const;

export function buildWorkflowFixture(count: number, nowISO = "2026-12-19T12:00:00.000Z"): WorkflowQueueItem[] {
  const base = Date.parse(nowISO);
  const items: WorkflowQueueItem[] = [];
  for (let index = 0; index < count; index += 1) {
    const createdAtISO = new Date(base - index * 60_000).toISOString();
    items.push({
      id: `fixture-case-${String(index + 1).padStart(4, "0")}`,
      caseId: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      role: "clinician",
      status: index % 5 === 0 ? "in_review" : "waiting",
      redFlagState: FIXTURE_FLAGS[index % FIXTURE_FLAGS.length]!,
      createdAtISO,
      languageTag: index % 3 === 0 ? "hi" : "en",
    });
  }
  return items;
}
