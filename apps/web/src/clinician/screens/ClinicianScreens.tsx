import { bundledRegistry, lookupLanguage, type AuditEvent, type CaseRecord, type ReportedFact } from "@sancho/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { useStrings } from "@/i18n/useStrings";
import "../strings";
import { applyFactDecision, chipFor, factBrief, linkedEvidenceView, sourceSpanFor, transcriptSegments } from "../model/facts";
import { redFlagStateLabel } from "../model/clinicianBrief";
import { factPlaybackWindow, reachedEnd } from "../model/playback";
import { approvalErrorMessage, approveCase } from "../model/approval";
import { DEMO_CLINICIAN } from "../model/routes";
import { ageHours } from "../model/queue";
import { registerApprovedInstruction } from "../../reminders/model/create";
import { scheduleApprovedInstruction } from "../../reminders/nativeSchedule";
import { SanchoAlarms } from "../../native/SanchoAlarms";
import { downloadCaseFhir } from "../fhir";
import { approvalState, previewReminder, type DraftFieldName, type PrescriptionDraft } from "../model/prescription";
import {
  applyDictationToFact,
  applyDictationToPrescription,
  beginDictation,
  confirmDictation,
  createBrowserDictationProvider,
  receiveDictation,
  rejectDictation,
  type DictationProvider,
  type DictationSession,
  type DictationTarget,
} from "../model/dictation";
import { DictationControl } from "./DictationControl";
import type { CaseSource } from "../model/source";
import { PlaybackPanel, useCaseAudioSrc } from "./PlaybackPanel";
import { DemoExplainerEntryButton, markExplainerDemoApproved } from "../../explainer/ExplainerScreen";
import { routePath } from "@/ui/routes";
import { ClinicianLayout, DEMO_CASE, QueuePage } from "./ClinicianQueue";

export { ClinicianLayout, DEMO_CASE, QueuePage };

const now = "2026-11-19T12:00:00.000Z";

const FIELD_KEYS: Readonly<Record<DraftFieldName, string>> = {
  medicineName: "clinicianCase.fieldMedicineName",
  strength: "clinicianCase.fieldStrength",
  dose: "clinicianCase.fieldDose",
  frequency: "clinicianCase.fieldFrequency",
  duration: "clinicianCase.fieldDuration",
  instructionText: "clinicianCase.fieldInstructionText",
};
const blankFields = { medicineName: { value: "Paracetamol", source: "typed", confirmed: true }, strength: { value: "500 mg", source: "typed", confirmed: true }, dose: { value: "1 tablet", source: "typed", confirmed: true }, frequency: { value: "twice a day", source: "typed", confirmed: true }, duration: { value: "5 days", source: "typed", confirmed: true }, instructionText: { value: "Take after food with water", source: "typed", confirmed: true } } as const;

function CaseHeader({ record }: { readonly record: CaseRecord }) {
  const { text } = useStrings();
  const language = lookupLanguage(bundledRegistry, record.languageDetected ?? record.languagesSpoken[0] ?? "und");
  const isApproved = record.clinicianStatus === "approved";
  const statusText =
    record.clinicianStatus === "needs_review"
      ? text("clinicianCase.statusNeedsReview")
      : record.clinicianStatus === "approved"
        ? text("clinicianCase.statusApproved")
        : text("clinicianCase.statusDraft");
  return (
    <section aria-labelledby="case-title" className="rounded-3xl border border-border/30 bg-canvas p-5 shadow-soft">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <p className="font-mono text-xs text-ink-muted">{text("clinicianCase.syntheticCase", { id: record.id })}</p>
          <h1 id="case-title" className="font-display text-2xl font-semibold text-ink sm:text-3xl">
            {text("clinicianCase.workspaceTitle")}
          </h1>
        </div>
        <span
          className={`rounded-full border px-3.5 py-1 text-xs font-semibold ${
            isApproved
              ? "border-primary/30 bg-[var(--color-pastel-mint)] text-primary"
              : "border-warning/35 bg-[var(--color-pastel-butter)] text-warning"
          }`}
        >
          {statusText}
        </span>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">{text("clinicianCase.language")}</dt>
          <dd lang={language.bcp47} dir={language.dir} className="mt-0.5 font-semibold text-ink">
            {record.languageDetected ?? "und"} · {language.englishName}
          </dd>
        </div>
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">{text("clinicianCase.queueState")}</dt>
          <dd className="mt-0.5 font-semibold text-ink">{statusText}</dd>
        </div>
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">{text("clinicianCase.redFlagState")}</dt>
          <dd className="mt-0.5 font-semibold text-ink">{redFlagStateLabel(record.redFlagState)}</dd>
        </div>
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">{text("clinicianCase.age")}</dt>
          <dd className="mt-0.5 font-semibold text-ink">{text("clinicianCase.hours", { hours: String(ageHours(record.createdAtISO, new Date(now))) })}</dd>
        </div>
      </dl>
    </section>
  );
}

function AudioEvidence({ record, audioSrc }: { readonly record: CaseRecord; readonly audioSrc?: string }) {
  const { text } = useStrings();
  if (record.originalAudioBlobId === undefined) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.audioEvidence")}</CardTitle>
      </CardHeader>
      <CardContent>
        <audio className="w-full max-w-full" controls preload="metadata" src={audioSrc} data-audio-media-id={record.originalAudioBlobId} aria-label={text("clinicianCase.audioEvidence")}>
          {text("clinicianCase.audioUnavailable")}
        </audio>
        <p className="mt-2 text-sm text-muted-foreground">{text("clinicianCase.audioLinkedNote")}</p>
      </CardContent>
    </Card>
  );
}

function EvidenceDetails({ record, fact }: { readonly record: CaseRecord; readonly fact: ReportedFact }) {
  const { text } = useStrings();
  const [showSource, setShowSource] = useState(false);
  const span = fact.evidenceRef?.span;
  const answer = record.answers.find((item) => item.questionId === fact.evidenceRef?.answerId);
  const linked = linkedEvidenceView(fact);
  return (
    <div className="mt-2 rounded border p-2 text-sm">
      <button type="button" aria-expanded={showSource} className="cursor-pointer font-medium" onClick={() => setShowSource((shown) => !shown)}>
        {text("clinicianCase.showSourceEvidence")}
      </button>
      {showSource ? (
        <dl className="mt-2 grid gap-2">
          <div>
            <dt className="text-muted-foreground">{text("clinicianCase.source")}</dt>
            <dd>
              {chipFor(fact.source)} · {fact.source}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{text("clinicianCase.originalText")}</dt>
            <dd lang={fact.language} dir={lookupLanguage(bundledRegistry, fact.language)?.dir ?? "ltr"}>
              {fact.originalText ?? text("clinicianCase.notSupplied")}
            </dd>
          </div>
          {span ? (
            <div>
              <dt className="text-muted-foreground">{text("clinicianCase.transcriptSpan")}</dt>
              <dd>{text("clinicianCase.charactersSpan", { start: String(span.start), end: String(span.end), text: span.text })}</dd>
            </div>
          ) : null}
          {answer ? (
            <div>
              <dt className="text-muted-foreground">{text("clinicianCase.answer")}</dt>
              <dd>
                {answer.answer} · {text("clinicianCase.transcriptStatus", { status: answer.transcriptStatus })}
              </dd>
            </div>
          ) : null}
          {linked.sourceMessageId ? (
            <div>
              <dt className="text-muted-foreground">{text("clinicianCase.sourceMessage")}</dt>
              <dd className="break-all">{linked.sourceMessageId}</dd>
            </div>
          ) : null}
          {linked.segmentStartMs !== undefined ? (
            <div>
              <dt className="text-muted-foreground">{text("clinicianCase.segment")}</dt>
              <dd>
                {linked.segmentEndMs !== undefined
                  ? text("clinicianCase.segmentRange", { start: String(linked.segmentStartMs), end: String(linked.segmentEndMs) })
                  : text("clinicianCase.segmentFrom", { start: String(linked.segmentStartMs) })}
              </dd>
            </div>
          ) : null}
          {fact.evidenceRef?.audioBlobId ? (
            <div>
              <dt className="text-muted-foreground">{text("clinicianCase.audio")}</dt>
              <dd>{text("clinicianCase.linkedAudioAvailable")}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

export function BriefPanel({ record, onRecordChange }: { readonly record: CaseRecord; readonly onRecordChange?: (updated: CaseRecord) => void }) {
  const { text } = useStrings();
  const brief = factBrief(record);
  const language = lookupLanguage(bundledRegistry, record.languageDetected ?? "en");
  const [highlightedFactId, setHighlightedFactId] = useState<string | null>(null);
  useEffect(() => {
    if (highlightedFactId === null) return;
    document.querySelector(`[data-source-segment-for="${highlightedFactId}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [highlightedFactId]);
  const original = brief.evidence.transcript?.original;
  const spans = record.facts.flatMap((fact) => {
    if (!linkedEvidenceView(fact).hasLinkedSource) return [];
    const span = sourceSpanFor(record, fact);
    return span === null ? [] : [{ factId: fact.id, start: span.start, end: span.end }];
  });
  const parts = original === undefined ? [] : transcriptSegments(original, spans);
  const sourceMessageIds = new Map(record.facts.map((fact) => [fact.id, linkedEvidenceView(fact).sourceMessageId]));
  const transcriptNode =
    original === undefined
      ? text("clinicianCase.transcriptNotAvailable")
      : parts.map((part, index) =>
          part.factId === undefined ? (
            <span key={index}>{part.text}</span>
          ) : (
            <mark
              key={index}
              data-source-segment-for={part.factId}
              data-source-message-id={sourceMessageIds.get(part.factId)}
              aria-current={highlightedFactId === part.factId ? "true" : undefined}
              className={
                highlightedFactId === part.factId
                  ? "bg-[var(--color-pastel-butter)] font-semibold text-ink"
                  : "bg-transparent underline decoration-dotted"
              }
            >
              {part.text}
            </mark>
          ),
        );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.briefTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-5">
        <section aria-labelledby="facts-title">
          <h2 id="facts-title">{text("clinicianCase.sourceLinkedFacts")}</h2>
          <div className="grid gap-2">
            {brief.reportedFacts.map((fact) => (
              <FactRow
                key={fact.id}
                record={record}
                factId={fact.id}
                value={fact.value}
                source={fact.source}
                highlighted={highlightedFactId === fact.id}
                onHighlightSource={setHighlightedFactId}
                {...(onRecordChange === undefined ? {} : { onRecordChange })}
              />
            ))}
          </div>
        </section>
        <section aria-labelledby="transcript-title">
          <h2 id="transcript-title">{text("clinicianCase.transcriptEvidence")}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded border p-3">
              <p className="text-sm font-semibold">{text("clinicianCase.originalTranscript")}</p>
              <p lang={language.bcp47} dir={language.dir}>
                {transcriptNode}
              </p>
            </div>
            <div className="rounded border p-3">
              <p className="text-sm font-semibold">{text("clinicianCase.englishTranslation")}</p>
              <p lang="en" dir="ltr">
                {brief.evidence.transcript?.english?.text ?? text("clinicianCase.translationNotAvailable")}
              </p>
            </div>
          </div>
        </section>
        <section aria-labelledby="unknowns-title">
          <h2 id="unknowns-title">{text("clinicianCase.unknownFields")}</h2>
          {brief.unknowns.length ? (
            <ul className="list-disc ps-5">
              {brief.unknowns.map((unknown) => (
                <li key={unknown}>{unknown}</li>
              ))}
            </ul>
          ) : (
            <p>{text("clinicianCase.noUnknownFields")}</p>
          )}
        </section>
        <p className="text-sm">
          {text("clinicianCase.redFlagStateLine")} <strong>{redFlagStateLabel(brief.redFlags.state)}</strong>
        </p>
        <OcrCandidates record={record} />
      </CardContent>
    </Card>
  );
}
export function FactRow({ record, factId, value, source, highlighted, onHighlightSource, onRecordChange, dictationProvider }: { readonly record: CaseRecord; readonly factId: string; readonly value: string; readonly source: Parameters<typeof chipFor>[0]; readonly highlighted?: boolean; readonly onHighlightSource?: (factId: string) => void; readonly onRecordChange?: (updated: CaseRecord) => void; readonly dictationProvider?: DictationProvider }) {
  const { text } = useStrings();
  const fact = record.facts.find((item) => item.id === factId);
  const segmentWindow = fact === undefined ? null : factPlaybackWindow(fact);
  const audioSrc = useCaseAudioSrc(record.id, segmentWindow !== null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingSegment, setPlayingSegment] = useState(false);
  const [provider] = useState<DictationProvider>(() => dictationProvider ?? createBrowserDictationProvider("en-IN"));
  const [dictation, setDictation] = useState<DictationSession | null>(null);
  if (fact === undefined) return null;
  const dictateFact = async (): Promise<void> => {
    const target: DictationTarget = { kind: "fact", factId };
    let session = beginDictation(target, Date.now());
    setDictation(session);
    if (!provider.availability().available) {
      setDictation({ ...session, status: "unavailable" });
      return;
    }
    try {
      const result = await provider.transcribeOnce();
      session = receiveDictation(session, result, Date.now());
      setDictation(session);
    } catch {
      setDictation({ ...session, status: "unavailable" });
    }
  };
  const confirmFactDictation = (): void => {
    if (dictation === null) return;
    const confirmed = confirmDictation(dictation);
    setDictation(confirmed);
    const next = applyDictationToFact(
      record,
      confirmed,
      { clinicianId: DEMO_CLINICIAN.clinicianId, now: new Date().toISOString() },
      () => crypto.randomUUID(),
    );
    if (next !== record) onRecordChange?.(next);
  };
  const rejectFactDictation = (): void => {
    if (dictation === null) return;
    setDictation(rejectDictation(dictation));
  };
  const linked = linkedEvidenceView(fact);
  const toggleSegment = () => {
    const audio = audioRef.current;
    if (audio === null || segmentWindow === null) return;
    if (playingSegment) {
      audio.pause();
      setPlayingSegment(false);
      return;
    }
    audio.currentTime = segmentWindow.startSeconds;
    setPlayingSegment(true);
    void audio.play().catch(() => setPlayingSegment(false));
  };
  const onSegmentTimeUpdate = () => {
    const audio = audioRef.current;
    if (audio === null || segmentWindow === null) return;
    if (reachedEnd(audio.currentTime, segmentWindow)) {
      audio.pause();
      setPlayingSegment(false);
    }
  };
  return (
    <div className="rounded border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{value}</span>
        <span className="rounded border px-2 py-1 text-sm">{chipFor(source)}</span>
        <span className="text-sm">{fact.reviewStatus === "drafted" ? text("clinicianCase.statusNeedsReview") : fact.reviewStatus}</span>
        {linked.hasLinkedSource && onHighlightSource !== undefined ? (
          <button type="button" className="cursor-pointer rounded border px-2 py-1 text-sm font-medium" aria-pressed={highlighted ?? false} onClick={() => onHighlightSource(fact.id)}>
            {text("clinicianCase.highlightSourceSegment")}
          </button>
        ) : null}
        {segmentWindow !== null ? (
          <button
            type="button"
            className="cursor-pointer rounded border px-2 py-1 text-sm font-medium"
            aria-pressed={playingSegment}
            disabled={audioSrc === null}
            onClick={toggleSegment}
          >
            {playingSegment
              ? text("clinicianCase.stopSegment")
              : text("clinicianCase.playSegment", { start: segmentWindow.startSeconds.toFixed(1), stop: segmentWindow.stopSeconds.toFixed(1) })}
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {linked.hasLinkedSource ? (
          <>
            {text("clinicianCase.sourceMessage")} <span className="break-all">{linked.sourceMessageId}</span>
            {linked.segmentStartMs !== undefined && linked.segmentEndMs !== undefined
              ? ` · ${text("clinicianCase.segmentInlineRange", { start: String(linked.segmentStartMs), end: String(linked.segmentEndMs) })}`
              : linked.segmentStartMs !== undefined
                ? ` · ${text("clinicianCase.segmentInlineFrom", { start: String(linked.segmentStartMs) })}`
                : ""}
          </>
        ) : (
          text("clinicianCase.noLinkedSource")
        )}
      </p>
      {segmentWindow !== null && audioSrc !== null ? (
        <audio ref={audioRef} className="mt-2 w-full max-w-full" controls preload="metadata" src={audioSrc} onTimeUpdate={onSegmentTimeUpdate} aria-label={text("clinicianCase.audioEvidence")}>
          {text("clinicianCase.audioUnavailable")}
        </audio>
      ) : null}
      <DictationControl
        target={{ kind: "fact", factId }}
        {...(dictation === null ? {} : { session: dictation })}
        label={text("clinicianCase.factReview")}
        providerAvailable={provider.availability().available}
        onDictate={() => void dictateFact()}
        onConfirm={confirmFactDictation}
        onReject={rejectFactDictation}
      />
      <EvidenceDetails record={record} fact={fact} />
    </div>
  );
}
export function TranscriptPair({ record }: { readonly record: CaseRecord }) {
  return <BriefPanel record={record} />;
}
export function OcrCandidates({ record }: { readonly record: CaseRecord }) {
  const { text } = useStrings();
  return (
    <section aria-labelledby="ocr-title">
      <h2 id="ocr-title">{text("clinicianCase.photoCandidates")}</h2>
      {record.ocrCandidates.length ? (
        <div className="grid gap-2">
          {record.ocrCandidates.map((candidate) => (
            <div key={candidate.id} className="rounded border border-dashed p-3">
              <span className="font-medium">{text("clinicianCase.ocrUnconfirmed")}</span>: {candidate.text}
              <p className="text-sm text-muted-foreground">{text("clinicianCase.ocrNote")}</p>
            </div>
          ))}
        </div>
      ) : (
        <p>{text("clinicianCase.noPhotoCandidates")}</p>
      )}
    </section>
  );
}

function auditLabel(event: AuditEvent, text: (key: string, values?: Record<string, string | number>) => string): string {
  return event.action === "approve_instruction"
    ? text("clinicianCase.auditApproved")
    : event.action.startsWith("fact_")
      ? text("clinicianCase.auditFact", { action: event.action.slice(5) })
      : event.action;
}
function AuditTimeline({ events }: { readonly events: readonly AuditEvent[] }) {
  const { text } = useStrings();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.auditTimeline")}</CardTitle>
      </CardHeader>
      <CardContent>
        {events.length ? (
          <ol className="grid gap-3 border-s-2 ps-4">
            {events.map((event) => (
              <li key={event.id}>
                <p className="font-medium">{auditLabel(event, text)}</p>
                <p className="text-sm text-muted-foreground">
                  {event.atISO} · {event.actorType} · {event.actorId}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p>{text("clinicianCase.noClinicianChanges")}</p>
        )}
      </CardContent>
    </Card>
  );
}

function localDate(value: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}
function initialDraft(record: CaseRecord, startDate: string): PrescriptionDraft {
  return { caseId: record.id, languageTag: record.languageDetected ?? "en", fields: blankFields, schedule: { timesOfDay: ["08:00", "20:00"], startDate, durationDays: 7 }, instructionReview: "reviewed", acknowledgedUnreviewed: false };
}
export function PrescriptionForm({ record, source, onApproved, dictationProvider }: { readonly record: CaseRecord; readonly source: CaseSource; readonly onApproved: (updated: CaseRecord) => void; readonly dictationProvider?: DictationProvider }) {
  const { text } = useStrings();
  const [now] = useState(() => new Date().toISOString());
  const [draft, setDraft] = useState(() => initialDraft(record, localDate(new Date(now))));
  const [dialog, setDialog] = useState(false);
  const [done, setDone] = useState(false);
  const [reminderStatus, setReminderStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [provider] = useState<DictationProvider>(() => dictationProvider ?? createBrowserDictationProvider("en-IN"));
  const [dictation, setDictation] = useState<{ readonly field: DraftFieldName; readonly session: DictationSession } | null>(null);
  const dictateField = async (field: DraftFieldName): Promise<void> => {
    const target: DictationTarget = { kind: "prescription", field };
    let session = beginDictation(target, Date.now());
    setDictation({ field, session });
    if (!provider.availability().available) {
      setDictation({ field, session: { ...session, status: "unavailable" } });
      return;
    }
    try {
      const result = await provider.transcribeOnce();
      session = receiveDictation(session, result, Date.now());
      setDictation({ field, session });
    } catch {
      setDictation({ field, session: { ...session, status: "unavailable" } });
    }
  };
  const confirmFieldDictation = (field: DraftFieldName): void => {
    if (dictation === null || dictation.field !== field) return;
    const confirmed = confirmDictation(dictation.session);
    setDictation({ field, session: confirmed });
    const next = applyDictationToPrescription(draft, confirmed);
    if (next !== draft) setDraft(next);
  };
  const rejectFieldDictation = (): void => {
    if (dictation === null) return;
    setDictation({ field: dictation.field, session: rejectDictation(dictation.session) });
  };
  const state = approvalState(draft, bundledRegistry);
  const preview = useMemo(() => (state.enabled ? previewReminder({ draft, clinicianId: DEMO_CLINICIAN.clinicianId, now, registry: bundledRegistry }) : null), [draft, state.enabled, now]);
  const confirmApproval = async () => {
    if (!preview?.ok) return;
    try {
      const result = await approveCase({ caseId: record.id, draft, clinicianId: DEMO_CLINICIAN.clinicianId, now, confirmedInDialog: true, registry: bundledRegistry }, { source, approveOnGateway: null, newAuditId: () => crypto.randomUUID() });
      registerApprovedInstruction(result.instruction);
      setDialog(false);
      setDone(true);
      markExplainerDemoApproved();
      setError(null);
      onApproved(result.record);
      try {
        const permission = await SanchoAlarms.requestNotificationPermission();
        const summary = await scheduleApprovedInstruction(result.instruction);
        setReminderStatus(
          SanchoAlarms.isNative()
            ? summary.exact
              ? text(permission === "granted" ? "clinicianCase.reminderExactGranted" : "clinicianCase.reminderExactDenied", { count: String(summary.scheduled) })
              : text("clinicianCase.reminderExactRequired")
            : text(permission === "granted" ? "clinicianCase.reminderBrowserEnabled" : "clinicianCase.reminderInAppDenied"),
        );
      } catch {
        setReminderStatus(text("clinicianCase.reminderNativeFailed"));
      }
    } catch (approvalError) {
      setError(approvalErrorMessage(approvalError, text));
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{text("clinicianCase.structuredPrescription")}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid gap-3 sm:grid-cols-2">
          {(Object.entries(draft.fields) as [keyof typeof draft.fields, (typeof draft.fields)[keyof typeof draft.fields]][]).map(([name, field]) => (
            <div key={name} className={`grid min-w-0 gap-1 ${name === "instructionText" ? "sm:col-span-2" : ""}`}>
              <label htmlFor={`prescription-${name}`} className="grid min-w-0 gap-1 break-words text-sm font-medium text-ink-muted">
                {text(FIELD_KEYS[name])}
                <input
                  id={`prescription-${name}`}
                  className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  value={field.value}
                  onChange={(event) => setDraft({ ...draft, fields: { ...draft.fields, [name]: { ...field, value: event.target.value, source: "typed", confirmed: true } } })}
                />
              </label>
              <DictationControl
                target={{ kind: "prescription", field: name }}
                {...(dictation !== null && dictation.field === name ? { session: dictation.session } : {})}
                label={text(FIELD_KEYS[name])}
                providerAvailable={provider.availability().available}
                onDictate={() => void dictateField(name)}
                onConfirm={() => confirmFieldDictation(name)}
                onReject={rejectFieldDictation}
              />
            </div>
          ))}
        </div>
        <Button type="button" className="mt-4 min-h-12 w-full sm:w-auto" disabled={!state.enabled} onClick={() => setDialog(true)}>
          {text("clinicianCase.approveAndCreateReminder")}
        </Button>
        {done ? <p role="status">{text("clinicianCase.approvedReminderCreated")}</p> : null}
        {done ? <DemoExplainerEntryButton href={routePath("explainer")} label={text("clinicianCase.hearReportExplained")} /> : null}
        {reminderStatus ? <p role="status">{reminderStatus}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <Dialog open={dialog} onOpenChange={setDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{text("clinicianCase.confirmReminder")}</DialogTitle>
              <DialogDescription>{preview?.ok ? preview.reminder.text : text("clinicianCase.completeEveryField")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>{text("clinicianCase.cancel")}</DialogClose>
              <Button type="button" disabled={!preview?.ok} onClick={() => void confirmApproval()}>
                {text("clinicianCase.confirmApproval")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
export function ApproveDialog() {
  return null;
}
export function CasePage({ record, onBack }: { readonly record: CaseRecord; readonly onBack: () => void }) {
  const { text } = useStrings();
  const [, setVersion] = useState(0);
  const [current, setCurrent] = useState(record);
  const firstFact = current.facts[0];
  const source: CaseSource = {
    listNeedsReview: async () => [current],
    get: async (id) => (id === current.id ? current : undefined),
    save: async (updated) => {
      setCurrent(updated);
    },
  };
  const decide = (kind: "confirm" | "reject" | "edit") => {
    if (firstFact === undefined) return;
    const result = applyFactDecision(current, firstFact.id, kind === "edit" ? { kind, value: "Cough (confirmed)" } : { kind }, { clinicianId: DEMO_CLINICIAN.clinicianId, now }, () => "60000000-0000-4000-8000-000000000001");
    setCurrent(result.record);
    setVersion((value) => value + 1);
  };
  return (
    <section className="grid gap-4">
      <Button type="button" variant="outline" onClick={onBack}>
        {text("clinicianCase.backToQueue")}
      </Button>
      <CaseHeader record={current} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)] lg:items-start">
        <div className="grid gap-4">
          <AudioEvidence record={current} />
          <PlaybackPanel record={current} />
          <BriefPanel record={current} onRecordChange={setCurrent} />
        </div>
        <aside className="grid gap-4 lg:sticky lg:top-4">
          <Card>
            <CardHeader>
              <CardTitle>{text("clinicianCase.factReview")}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={firstFact === undefined} onClick={() => decide("confirm")}>
                  {text("clinicianCase.confirmFact")}
                </Button>
                <Button type="button" disabled={firstFact === undefined} onClick={() => decide("edit")}>
                  {text("clinicianCase.editFact")}
                </Button>
                <Button type="button" variant="outline" disabled={firstFact === undefined} onClick={() => decide("reject")}>
                  {text("clinicianCase.rejectFact")}
                </Button>
              </div>
              <p className="mt-3 text-sm text-muted-foreground">{text("clinicianCase.factActionsNote")}</p>
            </CardContent>
          </Card>
          <PrescriptionForm record={current} source={source} onApproved={setCurrent} />
          <Card>
            <CardHeader>
              <CardTitle>{text("clinicianCase.interoperability")}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              <Button type="button" variant="outline" onClick={() => downloadCaseFhir(current)}>
                {text("clinicianCase.exportFhir")}
              </Button>
              <p className="text-sm text-muted-foreground">{text("clinicianCase.exportFhirNote")}</p>
            </CardContent>
          </Card>
          <AuditTimeline events={current.auditEvents} />
        </aside>
      </div>
    </section>
  );
}
