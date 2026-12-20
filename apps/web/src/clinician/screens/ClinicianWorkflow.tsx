import type * as React from "react";
import { useMemo, useState } from "react";
import type { AuditEvent, CaseRecord } from "@sancho/core";
import { useStrings } from "@/i18n/useStrings";
import "../strings";
import { Button } from "@/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card";
import { redFlagStateLabel } from "../model/clinicianBrief";
import { DEMO_CLINICIAN } from "../model/routes";
import {
  CLINICIAN_ROLES,
  SECTION_KINDS,
  SOAP_SECTIONS,
  SOAP_TEMPLATES,
  addSectionEntry,
  appendAudit,
  bookScheduleSlot,
  buildHandoffSummary,
  buildWorkflowFixture,
  cancelApproval,
  createSoapNote,
  handoffQueueItem,
  initialTwoStepApproval,
  requestApproval,
  reviewFact,
  roleInbox,
  saveSoapNote,
  secondSignApproval,
  soapNoteIsEmpty,
  updateSoapSection,
  validateScheduleSlot,
  type AuditContext,
  type ClinicianRole,
  type EvidenceLink,
  type OfflineSnapshot,
  type ScheduleSlot,
  type SectionEntry,
  type SectionKind,
  type SoapNote,
  type SoapSection,
  type TwoStepApproval,
  type WorkflowQueueItem,
} from "../model/workflow";

function defaultAuditId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "60000000-0000-4000-8000-000000000099";
}

const SECTION_LABEL_KEYS: Readonly<Record<SectionKind, string>> = {
  orders: "clinicianCase.sectionOrders",
  labs: "clinicianCase.sectionLabs",
  meds: "clinicianCase.sectionMeds",
};

const SOAP_LABEL_KEYS: Readonly<Record<SoapSection, string>> = {
  subjective: "clinicianCase.soapSubjective",
  objective: "clinicianCase.soapObjective",
  assessment: "clinicianCase.soapAssessment",
  plan: "clinicianCase.soapPlan",
};

export interface FactReviewPanelProps {
  readonly record: CaseRecord;
  readonly onRecordChange: (record: CaseRecord) => void;
  readonly clinicianId?: string;
  readonly nowISO?: string;
  readonly newAuditId?: () => string;
}

export function FactReviewPanel({
  record,
  onRecordChange,
  clinicianId = DEMO_CLINICIAN.clinicianId,
  nowISO = new Date().toISOString(),
  newAuditId = defaultAuditId,
}: FactReviewPanelProps): React.JSX.Element {
  const { text } = useStrings();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");

  const decide = (factId: string, decision: Parameters<typeof reviewFact>[2]): void => {
    const result = reviewFact(record, factId, decision, { clinicianId, now: nowISO }, newAuditId);
    onRecordChange(result.record);
    setEditingId(null);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.factReview")}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        <ul aria-label={text("clinicianCase.factListAria")} className="grid min-w-0 gap-3">
          {record.facts.map((fact) => {
            const editing = editingId === fact.id;
            const label = fact.key;
            const linkedQuote = fact.originalText ?? fact.evidenceRef?.span?.text;
            const linkedRef = fact.evidenceRef?.sourceMessageId ?? fact.evidenceRef?.answerId;
            return (
              <li key={fact.id} data-fact-id={fact.id} className="grid min-w-0 gap-2 rounded-2xl border border-border/25 p-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-medium text-ink">{fact.clinicianValue ?? fact.value}</span>
                  <span className="rounded border px-2 py-0.5 text-xs">{fact.reviewStatus ?? "drafted"}</span>
                </div>
                {linkedQuote !== undefined && linkedQuote !== "" ? (
                  <p className="min-w-0 break-words text-sm text-muted-foreground">
                    {text("clinicianCase.factEvidenceQuote")}: <q data-evidence-quote>{linkedQuote}</q>
                    {linkedRef !== undefined ? (
                      <>
                        {" "}· {text("clinicianCase.factEvidenceRef")}: <span data-evidence-ref className="break-all">{linkedRef}</span>
                      </>
                    ) : null}
                  </p>
                ) : null}
                {editing ? (
                  <div className="grid min-w-0 gap-2">
                    <label className="grid min-w-0 gap-1 text-sm font-medium text-ink-muted">
                      {text("clinicianCase.editFact")}: {label}
                      <input
                        className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                        aria-label={`${text("clinicianCase.editFact")}: ${label}`}
                        value={editValue}
                        onChange={(event) => setEditValue(event.target.value)}
                      />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        aria-label={`${text("clinicianCase.saveFact")}: ${label}`}
                        disabled={editValue.trim() === ""}
                        onClick={() => decide(fact.id, { kind: "edit", value: editValue.trim() })}
                      >
                        {text("clinicianCase.saveFact")}
                      </Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setEditingId(null)}>
                        {text("clinicianCase.cancel")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      aria-label={`${text("clinicianCase.confirmFact")}: ${label}`}
                      onClick={() => decide(fact.id, { kind: "confirm" })}
                    >
                      {text("clinicianCase.confirmFact")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`${text("clinicianCase.editFact")}: ${label}`}
                      onClick={() => {
                        setEditingId(fact.id);
                        setEditValue(fact.clinicianValue ?? fact.value);
                      }}
                    >
                      {text("clinicianCase.editFact")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`${text("clinicianCase.rejectFact")}: ${label}`}
                      onClick={() => decide(fact.id, { kind: "reject" })}
                    >
                      {text("clinicianCase.rejectFact")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <p className="text-sm text-muted-foreground">{text("clinicianCase.factActionsNote")}</p>
      </CardContent>
    </Card>
  );
}

export interface SoapPanelProps {
  readonly note: SoapNote;
  readonly onNoteChange: (note: SoapNote) => void;
  readonly onSave: () => void;
  readonly message: { readonly kind: "status" | "alert"; readonly text: string } | null;
}

export function SoapPanel({ note, onNoteChange, onSave, message }: SoapPanelProps): React.JSX.Element {
  const { text } = useStrings();
  const [templateId, setTemplateId] = useState("blank");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.soapTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <label className="grid min-w-0 flex-1 gap-1 text-sm font-medium text-ink-muted">
            {text("clinicianCase.soapTemplate")}
            <select
              className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              value={templateId}
              onChange={(event) => setTemplateId(event.target.value)}
            >
              {SOAP_TEMPLATES.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.label}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onNoteChange(createSoapNote(templateId))}
          >
            {text("clinicianCase.soapApplyTemplate")}
          </Button>
        </div>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {SOAP_SECTIONS.map((section) => (
            <label key={section} className="grid min-w-0 gap-1 text-sm font-medium text-ink-muted">
              {text(SOAP_LABEL_KEYS[section])}
              <textarea
                className="min-h-20 w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                aria-label={text(SOAP_LABEL_KEYS[section])}
                value={note[section]}
                onChange={(event) => onNoteChange(updateSoapSection(note, section, event.target.value))}
              />
            </label>
          ))}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onSave}>
            {text("clinicianCase.soapSave")}
          </Button>
          {message !== null ? (
            <p role={message.kind} className="text-sm">
              {message.text}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

export interface SectionsPanelProps {
  readonly entries: readonly SectionEntry[];
  readonly onAdd: (section: SectionKind, input: { label: string; quote: string; ref: string }) => void;
  readonly message: { readonly kind: "status" | "alert"; readonly text: string } | null;
}

interface SectionDraft {
  readonly label: string;
  readonly quote: string;
  readonly ref: string;
}

const EMPTY_DRAFT: SectionDraft = { label: "", quote: "", ref: "" };

export function SectionsPanel({ entries, onAdd, message }: SectionsPanelProps): React.JSX.Element {
  const { text } = useStrings();
  const [drafts, setDrafts] = useState<Record<SectionKind, SectionDraft>>({
    orders: EMPTY_DRAFT,
    labs: EMPTY_DRAFT,
    meds: EMPTY_DRAFT,
  });
  const setDraft = (section: SectionKind, patch: Partial<SectionDraft>): void => {
    setDrafts((current) => ({ ...current, [section]: { ...current[section], ...patch } }));
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.sectionsTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        <div className="grid min-w-0 gap-4 lg:grid-cols-3">
          {SECTION_KINDS.map((section) => {
            const sectionLabel = text(SECTION_LABEL_KEYS[section]);
            const items = entries.filter((entry) => entry.section === section);
            const draft = drafts[section];
            return (
              <section key={section} aria-labelledby={`section-${section}-title`} className="grid min-w-0 gap-2 rounded-2xl border border-border/25 p-3">
                <h3 id={`section-${section}-title`} className="font-semibold text-ink">
                  {sectionLabel}
                </h3>
                {items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{text("clinicianCase.sectionEmpty")}</p>
                ) : (
                  <ul className="grid min-w-0 gap-2">
                    {items.map((entry) => (
                      <li key={entry.id} data-section-entry={entry.section} className="grid min-w-0 gap-1 rounded-xl border border-border/20 p-2">
                        <span className="min-w-0 break-words font-medium text-ink">{entry.label}</span>
                        <span className="text-xs text-muted-foreground">{entry.status}</span>
                        {entry.evidence !== undefined ? (
                          <p className="min-w-0 break-words text-xs text-muted-foreground">
                            {text("clinicianCase.sectionLinkedEvidence")}: <q data-evidence-quote>{entry.evidence.quote}</q>
                            {entry.evidence.ref !== undefined ? (
                              <>
                                {" "}· <span data-evidence-ref className="break-all">{entry.evidence.ref}</span>
                              </>
                            ) : null}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                <label className="grid min-w-0 gap-1 text-xs font-medium text-ink-muted">
                  {text("clinicianCase.sectionNewLabel")}
                  <input
                    className="w-full min-w-0 rounded-lg border border-border/40 bg-canvas px-2 py-1.5 text-sm font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    aria-label={`${text("clinicianCase.sectionNewLabel")} ${sectionLabel}`}
                    value={draft.label}
                    onChange={(event) => setDraft(section, { label: event.target.value })}
                  />
                </label>
                <label className="grid min-w-0 gap-1 text-xs font-medium text-ink-muted">
                  {text("clinicianCase.sectionEvidenceQuote")}
                  <input
                    className="w-full min-w-0 rounded-lg border border-border/40 bg-canvas px-2 py-1.5 text-sm font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    aria-label={`${text("clinicianCase.sectionEvidenceQuote")} ${sectionLabel}`}
                    value={draft.quote}
                    onChange={(event) => setDraft(section, { quote: event.target.value })}
                  />
                </label>
                <label className="grid min-w-0 gap-1 text-xs font-medium text-ink-muted">
                  {text("clinicianCase.sectionEvidenceRef")}
                  <input
                    className="w-full min-w-0 rounded-lg border border-border/40 bg-canvas px-2 py-1.5 text-sm font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    aria-label={`${text("clinicianCase.sectionEvidenceRef")} ${sectionLabel}`}
                    value={draft.ref}
                    onChange={(event) => setDraft(section, { ref: event.target.value })}
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  aria-label={`${text("clinicianCase.sectionAdd")}: ${sectionLabel}`}
                  disabled={draft.label.trim() === ""}
                  onClick={() => {
                    onAdd(section, draft);
                    setDrafts((current) => ({ ...current, [section]: EMPTY_DRAFT }));
                  }}
                >
                  {text("clinicianCase.sectionAdd")}
                </Button>
              </section>
            );
          })}
        </div>
        {message !== null ? (
          <p role={message.kind} className="text-sm">
            {message.text}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export interface SchedulingPanelProps {
  readonly slots: readonly ScheduleSlot[];
  readonly onBook: (slot: ScheduleSlot) => void;
  readonly message: { readonly kind: "status" | "alert"; readonly text: string } | null;
}

export function SchedulingPanel({ slots, onBook, message }: SchedulingPanelProps): React.JSX.Element {
  const { text } = useStrings();
  const [date, setDate] = useState("2026-12-20");
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("09:30");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.schedulingTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        <div className="grid min-w-0 gap-3 sm:grid-cols-3">
          <label className="grid min-w-0 gap-1 text-sm font-medium text-ink-muted">
            {text("clinicianCase.scheduleDate")}
            <input
              type="date"
              className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-sm font-medium text-ink-muted">
            {text("clinicianCase.scheduleStart")}
            <input
              type="time"
              className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-sm font-medium text-ink-muted">
            {text("clinicianCase.scheduleEnd")}
            <input
              type="time"
              className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              value={end}
              onChange={(event) => setEnd(event.target.value)}
            />
          </label>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={!validateScheduleSlot({ date, start, end }).ok}
          onClick={() => onBook({ date, start, end })}
        >
          {text("clinicianCase.scheduleBook")}
        </Button>
        {slots.length > 0 ? (
          <ul className="grid min-w-0 gap-1 text-sm">
            {slots.map((slot, index) => (
              <li key={`${slot.date}-${slot.start}-${slot.end}-${index}`} data-booked-slot>
                {text("clinicianCase.scheduleSavedSlot", { date: slot.date, start: slot.start, end: slot.end })}
              </li>
            ))}
          </ul>
        ) : null}
        {message !== null ? (
          <p role={message.kind} className="text-sm">
            {message.text}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export interface TwoStepApprovalPanelProps {
  readonly approval: TwoStepApproval;
  readonly onAction: (action: "request" | "second" | "cancel", signerId: string) => void;
  readonly clinicianId?: string;
  readonly message: { readonly kind: "status" | "alert"; readonly text: string } | null;
}

const STATUS_KEYS: Readonly<Record<TwoStepApproval["status"], string>> = {
  draft: "clinicianCase.twoStepStatusDraft",
  awaiting_second: "clinicianCase.twoStepStatusAwaiting",
  approved: "clinicianCase.twoStepStatusApproved",
  cancelled: "clinicianCase.twoStepStatusCancelled",
};

export function TwoStepApprovalPanel({
  approval,
  onAction,
  clinicianId = DEMO_CLINICIAN.clinicianId,
  message,
}: TwoStepApprovalPanelProps): React.JSX.Element {
  const { text } = useStrings();
  const [requestSigner, setRequestSigner] = useState(clinicianId);
  const [secondSigner, setSecondSigner] = useState("");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.twoStepTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        <p data-testid="two-step-status" data-status={approval.status} className="text-sm font-medium text-ink">
          {text(STATUS_KEYS[approval.status])}
        </p>
        <label className="grid min-w-0 gap-1 text-sm font-medium text-ink-muted">
          {text("clinicianCase.twoStepRequestSigner")}
          <input
            className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            value={requestSigner}
            onChange={(event) => setRequestSigner(event.target.value)}
          />
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-medium text-ink-muted">
          {text("clinicianCase.twoStepSecondSigner")}
          <input
            className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            value={secondSigner}
            onChange={(event) => setSecondSigner(event.target.value)}
          />
        </label>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => onAction("request", requestSigner)}>
            {text("clinicianCase.twoStepRequest")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => onAction("second", secondSigner)}>
            {text("clinicianCase.twoStepSecond")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => onAction("cancel", requestSigner)}>
            {text("clinicianCase.twoStepCancel")}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">{text("clinicianCase.twoStepNote")}</p>
        {message !== null ? (
          <p role={message.kind} className="text-sm">
            {message.text}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export interface ClinicianWorkflowProps {
  readonly record: CaseRecord;
  readonly onRecordChange: (record: CaseRecord) => void;
  readonly clinicianId?: string;
  readonly nowISO?: string;
  readonly newAuditId?: () => string;
  readonly initialSectionEntries?: readonly SectionEntry[];
  readonly initialSlots?: readonly ScheduleSlot[];
  readonly initialApproval?: TwoStepApproval;
}

export function ClinicianWorkflow({
  record,
  onRecordChange,
  clinicianId = DEMO_CLINICIAN.clinicianId,
  nowISO = new Date().toISOString(),
  newAuditId = defaultAuditId,
  initialSectionEntries = [],
  initialSlots = [],
  initialApproval,
}: ClinicianWorkflowProps): React.JSX.Element {
  const { text } = useStrings();
  const context: AuditContext = { caseId: record.id, actorId: clinicianId, nowISO, newAuditId };
  const [note, setNote] = useState<SoapNote>(() => createSoapNote("blank"));
  const [entries, setEntries] = useState<readonly SectionEntry[]>(initialSectionEntries);
  const [slots, setSlots] = useState<readonly ScheduleSlot[]>(initialSlots);
  const [approval, setApproval] = useState<TwoStepApproval>(() => initialApproval ?? initialTwoStepApproval(record.id));
  const [soapMessage, setSoapMessage] = useState<{ kind: "status" | "alert"; text: string } | null>(null);
  const [sectionMessage, setSectionMessage] = useState<{ kind: "status" | "alert"; text: string } | null>(null);
  const [scheduleMessage, setScheduleMessage] = useState<{ kind: "status" | "alert"; text: string } | null>(null);
  const [approvalMessage, setApprovalMessage] = useState<{ kind: "status" | "alert"; text: string } | null>(null);

  const evidence = useMemo(
    () => entries.flatMap((entry) => (entry.evidence === undefined ? [] : [entry.evidence])),
    [entries],
  );
  const handoff = useMemo(
    () =>
      buildHandoffSummary({
        caseId: record.id,
        ...(record.transcriptOriginal === undefined ? {} : { transcript: record.transcriptOriginal }),
        note,
        evidence,
      }),
    [record.id, record.transcriptOriginal, note, evidence],
  );

  const append = (event: AuditEvent): void => {
    onRecordChange(appendAudit(record, event));
  };

  const saveNote = (): void => {
    if (soapNoteIsEmpty(note)) {
      setSoapMessage({ kind: "alert", text: text("clinicianCase.soapEmpty") });
      return;
    }
    const result = saveSoapNote(record, note, context);
    onRecordChange(result.record);
    setSoapMessage({ kind: "status", text: text("clinicianCase.soapSaved") });
  };

  const addEntry = (section: SectionKind, input: { label: string; quote: string; ref: string }): void => {
    try {
      const result = addSectionEntry(
        entries,
        { section, label: input.label, quote: input.quote, ref: input.ref },
        context,
      );
      setEntries(result.entries);
      append(result.audit);
      setSectionMessage({ kind: "status", text: text("clinicianCase.sectionAdd") });
    } catch {
      setSectionMessage({ kind: "alert", text: text("clinicianCase.sectionLabelRequired") });
    }
  };

  const bookSlot = (slot: ScheduleSlot): void => {
    const result = bookScheduleSlot(slots, slot, context);
    if (!result.booked) {
      setScheduleMessage({
        kind: "alert",
        text: text(result.reason === "conflict" ? "clinicianCase.scheduleConflict" : "clinicianCase.scheduleInvalid"),
      });
      return;
    }
    setSlots((current) => [...current, result.slot]);
    append(result.audit);
    setScheduleMessage({
      kind: "status",
      text: text("clinicianCase.scheduleBooked", { date: result.slot.date, start: result.slot.start, end: result.slot.end }),
    });
  };

  const approvalAction = (action: "request" | "second" | "cancel", signerId: string): void => {
    const actionContext: AuditContext = { ...context, actorId: signerId };
    const result =
      action === "request"
        ? requestApproval(approval, actionContext)
        : action === "second"
          ? secondSignApproval(approval, actionContext)
          : cancelApproval(approval, actionContext);
    append(result.audit);
    if (result.refused !== undefined) {
      const key =
        result.refused === "unsigned"
          ? "clinicianCase.twoStepRefusedUnsigned"
          : result.refused === "same_signer"
            ? "clinicianCase.twoStepRefusedSameSigner"
            : result.refused === "already_approved"
              ? "clinicianCase.twoStepRefusedApproved"
              : "clinicianCase.twoStepRefusedNotRequested";
      setApprovalMessage({ kind: "alert", text: text(key) });
      return;
    }
    setApproval(result.state);
    setApprovalMessage({ kind: "status", text: text(STATUS_KEYS[result.state.status]) });
  };

  return (
    <section aria-labelledby="clinician-workflow-title" data-testid="clinician-workflow" className="grid min-w-0 gap-4">
      <h2 id="clinician-workflow-title" className="font-display text-xl font-semibold text-ink">
        {text("clinicianCase.workflowTitle")}
      </h2>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2 lg:items-start">
        <div className="grid min-w-0 gap-4">
          <FactReviewPanel
            record={record}
            onRecordChange={onRecordChange}
            clinicianId={clinicianId}
            nowISO={nowISO}
            newAuditId={newAuditId}
          />
          <SoapPanel note={note} onNoteChange={setNote} onSave={saveNote} message={soapMessage} />
          <SchedulingPanel slots={slots} onBook={bookSlot} message={scheduleMessage} />
        </div>
        <div className="grid min-w-0 gap-4">
          <SectionsPanel entries={entries} onAdd={addEntry} message={sectionMessage} />
          <TwoStepApprovalPanel
            approval={approval}
            onAction={approvalAction}
            clinicianId={clinicianId}
            message={approvalMessage}
          />
          <Card>
            <CardHeader>
              <CardTitle>{text("clinicianCase.handoffSummaryTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="grid min-w-0 gap-2">
              <pre data-testid="handoff-summary" className="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-border/25 bg-canvas p-3 text-xs text-ink">
                {handoff.summary}
              </pre>
              <p className="text-xs text-muted-foreground">{text("clinicianCase.handoffSummaryNote")}</p>
              <p className="text-xs text-muted-foreground">{text("clinicianCase.redactionNote")}</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </section>
  );
}

export interface RoleInboxPanelProps {
  readonly items?: readonly WorkflowQueueItem[];
  readonly initialRole?: ClinicianRole;
  readonly clinicianId?: string;
  readonly nowISO?: string;
  readonly newAuditId?: () => string;
  readonly onHandoff?: (result: { readonly item: WorkflowQueueItem; readonly audit: AuditEvent }) => void;
}

export function RoleInboxPanel({
  items,
  initialRole = "clinician",
  clinicianId = DEMO_CLINICIAN.clinicianId,
  nowISO = new Date().toISOString(),
  newAuditId = defaultAuditId,
  onHandoff,
}: RoleInboxPanelProps): React.JSX.Element {
  const { text } = useStrings();
  const [queue, setQueue] = useState<readonly WorkflowQueueItem[]>(() => items ?? buildWorkflowFixture(6));
  const [role, setRole] = useState<ClinicianRole>(initialRole);
  const [message, setMessage] = useState<string | null>(null);
  const visible = useMemo(() => roleInbox(queue, role), [queue, role]);
  const roleLabel = (value: ClinicianRole): string =>
    text(value === "supervisor" ? "clinicianCase.roleSupervisor" : "clinicianCase.roleClinician");

  const handoff = (item: WorkflowQueueItem): void => {
    const target: ClinicianRole = item.role === "clinician" ? "supervisor" : "clinician";
    const result = handoffQueueItem(item, target, clinicianId, nowISO, newAuditId);
    setQueue((current) => current.map((candidate) => (candidate.id === item.id ? result.item : candidate)));
    setMessage(text("clinicianCase.handoffDone", { role: roleLabel(target) }));
    onHandoff?.(result);
  };

  return (
    <section aria-labelledby="role-inbox-title" data-testid="role-inbox" className="grid min-w-0 gap-3">
      <h2 id="role-inbox-title" className="text-lg font-semibold text-ink">
        {text("clinicianCase.roleInboxTitle")}
      </h2>
      <div role="group" aria-label={text("clinicianCase.roleInboxFilterLabel")} className="flex min-w-0 flex-wrap gap-2">
        {CLINICIAN_ROLES.map((candidate) => (
          <Button
            key={candidate}
            type="button"
            size="sm"
            variant={role === candidate ? "default" : "outline"}
            aria-pressed={role === candidate}
            onClick={() => setRole(candidate)}
          >
            {roleLabel(candidate)}
          </Button>
        ))}
      </div>
      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">{text("clinicianCase.roleInboxEmpty")}</p>
      ) : (
        <ul className="grid min-w-0 gap-2">
          {visible.map((item) => (
            <li key={item.id} data-queue-item={item.id} className="grid min-w-0 gap-2 rounded-xl border border-border/25 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <div className="grid min-w-0 gap-0.5">
                <span className="min-w-0 break-all font-mono text-xs text-ink-muted">{item.caseId}</span>
                <span className="min-w-0 break-words text-sm text-ink">
                  {redFlagStateLabel(item.redFlagState)} · {item.status} · {item.languageTag}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`${text(item.role === "clinician" ? "clinicianCase.handoffToSupervisor" : "clinicianCase.handoffToClinician")}: ${item.caseId}`}
                onClick={() => handoff(item)}
              >
                {text(item.role === "clinician" ? "clinicianCase.handoffToSupervisor" : "clinicianCase.handoffToClinician")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {message !== null ? <p role="status" className="text-sm">{message}</p> : null}
    </section>
  );
}

export function OfflineSnapshotPanel({ snapshot }: { readonly snapshot: OfflineSnapshot }): React.JSX.Element {
  const { text } = useStrings();
  return (
    <section aria-labelledby="offline-snapshot-title" data-testid="clinician-offline" className="grid min-w-0 gap-3 rounded-2xl border border-border/30 bg-surface p-4">
      <h2 id="offline-snapshot-title" className="text-lg font-semibold text-ink">
        {text("clinicianCase.offlineTitle")}
      </h2>
      <p role="status" className="text-sm text-muted-foreground">
        {text("clinicianCase.offlineNote")}
      </p>
      {snapshot.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{text("clinicianCase.offlineEmpty")}</p>
      ) : (
        <ul className="grid min-w-0 gap-2">
          {snapshot.items.map((item) => (
            <li key={item.id} data-offline-item={item.id} className="grid min-w-0 gap-0.5 rounded-xl border border-border/20 p-2">
              <span className="min-w-0 break-all font-mono text-xs text-ink-muted">{item.caseId}</span>
              <span className="min-w-0 break-words text-sm text-ink">
                {redFlagStateLabel(item.redFlagState)} · {item.role} · {item.status} · {item.languageTag}
              </span>
              {item.summary !== "" ? <span className="min-w-0 break-words text-xs text-muted-foreground">{item.summary}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Keep type imports used by callers.
export type { EvidenceLink };
