import { bundledRegistry, lookupLanguage, type AuditEvent, type CaseRecord, type ReportedFact } from "@sancho/core";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { applyFactDecision, chipFor, factBrief, linkedEvidenceView, ocrCandidateView, sourceSpanFor, transcriptSegments } from "../model/facts";
import { approveCase } from "../model/approval";
import { DEMO_CLINICIAN } from "../model/routes";
import { ageHours } from "../model/queue";
import { registerApprovedInstruction } from "../../reminders/model/create";
import { scheduleApprovedInstruction } from "../../reminders/nativeSchedule";
import { SanchoAlarms } from "../../native/SanchoAlarms";
import { downloadCaseFhir } from "../fhir";
import { approvalState, previewReminder, type DraftFieldName, type PrescriptionDraft } from "../model/prescription";
import type { CaseSource } from "../model/source";
import { PlaybackPanel } from "./PlaybackPanel";
import { DemoExplainerEntryButton, markExplainerDemoApproved } from "../../explainer/ExplainerScreen";
import { routePath } from "@/ui/routes";
import { ClinicianLayout, DEMO_CASE, QueuePage } from "./ClinicianQueue";

export { ClinicianLayout, DEMO_CASE, QueuePage };

const now = "2026-11-19T12:00:00.000Z";

const FIELD_LABELS: Readonly<Record<DraftFieldName, string>> = {
  medicineName: "Medicine",
  strength: "Strength",
  dose: "Dose",
  frequency: "Frequency",
  duration: "Duration",
  instructionText: "Instructions",
};
const blankFields = { medicineName: { value: "Paracetamol", source: "typed", confirmed: true }, strength: { value: "500 mg", source: "typed", confirmed: true }, dose: { value: "1 tablet", source: "typed", confirmed: true }, frequency: { value: "twice a day", source: "typed", confirmed: true }, duration: { value: "5 days", source: "typed", confirmed: true }, instructionText: { value: "Take after food with water", source: "typed", confirmed: true } } as const;

function labelForStatus(record: CaseRecord): string { return record.clinicianStatus === "needs_review" ? "Needs clinician review" : record.clinicianStatus === "approved" ? "Approved" : "Draft"; }
function CaseHeader({ record }: { readonly record: CaseRecord }) {
  const language = lookupLanguage(bundledRegistry, record.languageDetected ?? record.languagesSpoken[0] ?? "und");
  const isApproved = record.clinicianStatus === "approved";
  return (
    <section aria-labelledby="case-title" className="rounded-3xl border border-border/30 bg-canvas p-5 shadow-soft">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <p className="font-mono text-xs text-ink-muted">Synthetic case · {record.id}</p>
          <h1 id="case-title" className="font-display text-2xl font-semibold text-ink sm:text-3xl">
            Clinician evidence workspace
          </h1>
        </div>
        <span
          className={`rounded-full border px-3.5 py-1 text-xs font-semibold ${
            isApproved
              ? "border-primary/30 bg-[var(--color-pastel-mint)] text-primary"
              : "border-warning/35 bg-[var(--color-pastel-butter)] text-warning"
          }`}
        >
          {labelForStatus(record)}
        </span>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">Language</dt>
          <dd lang={language.bcp47} dir={language.dir} className="mt-0.5 font-semibold text-ink">
            {record.languageDetected ?? "und"} · {language.englishName}
          </dd>
        </div>
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">Queue state</dt>
          <dd className="mt-0.5 font-semibold text-ink">{labelForStatus(record)}</dd>
        </div>
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">Red-flag state</dt>
          <dd className="mt-0.5 font-semibold text-ink">{record.redFlagState}</dd>
        </div>
        <div className="rounded-2xl border border-border/15 bg-surface px-3.5 py-2.5">
          <dt className="text-xs text-ink-muted">Age</dt>
          <dd className="mt-0.5 font-semibold text-ink">{ageHours(record.createdAtISO, new Date(now))} hours</dd>
        </div>
      </dl>
    </section>
  );
}

function AudioEvidence({ record, audioSrc }: { readonly record: CaseRecord; readonly audioSrc?: string }) {
  if (record.originalAudioBlobId === undefined) return null;
  return <Card><CardHeader><CardTitle>Audio evidence</CardTitle></CardHeader><CardContent><audio className="w-full max-w-full" controls preload="metadata" src={audioSrc} data-audio-media-id={record.originalAudioBlobId} aria-label="Patient audio evidence">Audio playback is unavailable in this browser.</audio><p className="mt-2 text-sm text-muted-foreground">Original audio remains linked to this case.</p></CardContent></Card>;
}

function EvidenceDetails({ record, fact }: { readonly record: CaseRecord; readonly fact: ReportedFact }) {
  const [showSource, setShowSource] = useState(false);
  const span = fact.evidenceRef?.span;
  const answer = record.answers.find((item) => item.questionId === fact.evidenceRef?.answerId);
  const linked = linkedEvidenceView(fact);
  return <div className="mt-2 rounded border p-2 text-sm"><button type="button" aria-expanded={showSource} className="cursor-pointer font-medium" onClick={() => setShowSource((shown) => !shown)}>Show source evidence</button>{showSource ? <dl className="mt-2 grid gap-2"><div><dt className="text-muted-foreground">Source</dt><dd>{chipFor(fact.source)} · {fact.source}</dd></div><div><dt className="text-muted-foreground">Original text</dt><dd lang={fact.language} dir={lookupLanguage(bundledRegistry, fact.language)?.dir ?? "ltr"}>{fact.originalText ?? "Not supplied"}</dd></div>{span ? <div><dt className="text-muted-foreground">Transcript span</dt><dd>Characters {span.start}–{span.end}: “{span.text}”</dd></div> : null}{answer ? <div><dt className="text-muted-foreground">Answer</dt><dd>{answer.answer} · transcript {answer.transcriptStatus}</dd></div> : null}{linked.sourceMessageId ? <div><dt className="text-muted-foreground">Source message</dt><dd className="break-all">{linked.sourceMessageId}</dd></div> : null}{linked.segmentStartMs !== undefined ? <div><dt className="text-muted-foreground">Segment</dt><dd>{linked.segmentEndMs !== undefined ? `${linked.segmentStartMs}–${linked.segmentEndMs} ms` : `${linked.segmentStartMs} ms`}</dd></div> : null}{fact.evidenceRef?.audioBlobId ? <div><dt className="text-muted-foreground">Audio</dt><dd>Linked audio evidence available</dd></div> : null}</dl> : null}</div>;
}

export function BriefPanel({ record }: { readonly record: CaseRecord }) {
  const brief = factBrief(record); const language = lookupLanguage(bundledRegistry, record.languageDetected ?? "en");
  const [highlightedFactId, setHighlightedFactId] = useState<string | null>(null);
  useEffect(() => { if (highlightedFactId === null) return; document.querySelector(`[data-source-segment-for="${highlightedFactId}"]`)?.scrollIntoView?.({ block: "nearest" }); }, [highlightedFactId]);
  const original = brief.evidence.transcript?.original;
  const spans = record.facts.flatMap((fact) => { if (!linkedEvidenceView(fact).hasLinkedSource) return []; const span = sourceSpanFor(record, fact); return span === null ? [] : [{ factId: fact.id, start: span.start, end: span.end }]; });
  const parts = original === undefined ? [] : transcriptSegments(original, spans);
  const sourceMessageIds = new Map(record.facts.map((fact) => [fact.id, linkedEvidenceView(fact).sourceMessageId]));
  const transcriptNode = original === undefined ? "Not available" : parts.map((part, index) => part.factId === undefined ? <span key={index}>{part.text}</span> : <mark key={index} data-source-segment-for={part.factId} data-source-message-id={sourceMessageIds.get(part.factId)} aria-current={highlightedFactId === part.factId ? "true" : undefined} className={highlightedFactId === part.factId ? "bg-[var(--color-pastel-butter)] font-semibold text-ink" : "bg-transparent underline decoration-dotted"}>{part.text}</mark>);
  return <Card><CardHeader><CardTitle>AI-drafted intake brief</CardTitle></CardHeader><CardContent className="grid gap-5"><section aria-labelledby="facts-title"><h2 id="facts-title">Source-linked facts</h2><div className="grid gap-2">{brief.reportedFacts.map((fact) => <FactRow key={fact.id} record={record} factId={fact.id} value={fact.value} source={fact.source} highlighted={highlightedFactId === fact.id} onHighlightSource={setHighlightedFactId} />)}</div></section><section aria-labelledby="transcript-title"><h2 id="transcript-title">Transcript evidence</h2><div className="grid gap-4 sm:grid-cols-2"><div className="rounded border p-3"><p className="text-sm font-semibold">Original transcript</p><p lang={language.bcp47} dir={language.dir}>{transcriptNode}</p></div><div className="rounded border p-3"><p className="text-sm font-semibold">English translation</p><p lang="en" dir="ltr">{brief.evidence.transcript?.english?.text ?? "Translation not available"}</p></div></div></section><section aria-labelledby="unknowns-title"><h2 id="unknowns-title">Unknown fields</h2>{brief.unknowns.length ? <ul className="list-disc ps-5">{brief.unknowns.map((unknown) => <li key={unknown}>{unknown}</li>)}</ul> : <p>No unknown fields recorded.</p>}</section><p className="text-sm">Red-flag state: <strong>{brief.redFlags.state}</strong></p><OcrCandidates record={record} /></CardContent></Card>;
}
export function FactRow({ record, factId, value, source, highlighted, onHighlightSource }: { readonly record: CaseRecord; readonly factId: string; readonly value: string; readonly source: Parameters<typeof chipFor>[0]; readonly highlighted?: boolean; readonly onHighlightSource?: (factId: string) => void }) {
  const fact = record.facts.find((item) => item.id === factId); if (fact === undefined) return null;
  const linked = linkedEvidenceView(fact);
  return <div className="rounded border p-3"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{value}</span><span className="rounded border px-2 py-1 text-sm">{chipFor(source)}</span><span className="text-sm">{fact.reviewStatus === "drafted" ? "Needs clinician review" : fact.reviewStatus}</span>{linked.hasLinkedSource && onHighlightSource !== undefined ? <button type="button" className="cursor-pointer rounded border px-2 py-1 text-sm font-medium" aria-pressed={highlighted ?? false} onClick={() => onHighlightSource(fact.id)}>Highlight source segment</button> : null}</div><p className="mt-1 text-sm text-muted-foreground">{linked.hasLinkedSource ? <>Source message <span className="break-all">{linked.sourceMessageId}</span>{linked.segmentStartMs !== undefined && linked.segmentEndMs !== undefined ? ` · segment ${linked.segmentStartMs}–${linked.segmentEndMs} ms` : linked.segmentStartMs !== undefined ? ` · segment from ${linked.segmentStartMs} ms` : ""}</> : "No linked source segment."}</p><EvidenceDetails record={record} fact={fact} /></div>;
}
export function TranscriptPair({ record }: { readonly record: CaseRecord }) { return <BriefPanel record={record} />; }
export function OcrCandidates({ record }: { readonly record: CaseRecord }) { return <section aria-labelledby="ocr-title"><h2 id="ocr-title">Photo candidates</h2>{record.ocrCandidates.length ? <div className="grid gap-2">{record.ocrCandidates.map((candidate) => <div key={candidate.id} className="rounded border border-dashed p-3"><span className="font-medium">{ocrCandidateView(candidate).label}</span>: {candidate.text}<p className="text-sm text-muted-foreground">Requires explicit clinician approval. Not used to create a reminder.</p></div>)}</div> : <p>No photo candidates.</p>}</section>; }

function auditLabel(event: AuditEvent): string { return event.action === "approve_instruction" ? "Prescription approved and reminder created" : event.action.startsWith("fact_") ? `Fact ${event.action.slice(5)}` : event.action; }
function AuditTimeline({ events }: { readonly events: readonly AuditEvent[] }) { return <Card><CardHeader><CardTitle>Audit timeline</CardTitle></CardHeader><CardContent>{events.length ? <ol className="grid gap-3 border-s-2 ps-4">{events.map((event) => <li key={event.id}><p className="font-medium">{auditLabel(event)}</p><p className="text-sm text-muted-foreground">{event.atISO} · {event.actorType} · {event.actorId}</p></li>)}</ol> : <p>No clinician changes recorded yet.</p>}</CardContent></Card>; }

function localDate(value: Date): string { const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value); const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ""; return `${read("year")}-${read("month")}-${read("day")}`; }
function initialDraft(record: CaseRecord, startDate: string): PrescriptionDraft { return { caseId: record.id, languageTag: record.languageDetected ?? "en", fields: blankFields, schedule: { timesOfDay: ["08:00", "20:00"], startDate, durationDays: 7 }, instructionReview: "reviewed", acknowledgedUnreviewed: false }; }
export function PrescriptionForm({ record, source, onApproved }: { readonly record: CaseRecord; readonly source: CaseSource; readonly onApproved: (updated: CaseRecord) => void }) {
  const [now] = useState(() => new Date().toISOString()); const [draft, setDraft] = useState(() => initialDraft(record, localDate(new Date(now)))); const [dialog, setDialog] = useState(false); const [done, setDone] = useState(false); const [reminderStatus, setReminderStatus] = useState(""); const [error, setError] = useState<string | null>(null); const state = approvalState(draft, bundledRegistry); const preview = useMemo(() => state.enabled ? previewReminder({ draft, clinicianId: DEMO_CLINICIAN.clinicianId, now, registry: bundledRegistry }) : null, [draft, state.enabled, now]);
  const confirmApproval = async () => { if (!preview?.ok) return; try { const result = await approveCase({ caseId: record.id, draft, clinicianId: DEMO_CLINICIAN.clinicianId, now, confirmedInDialog: true, registry: bundledRegistry }, { source, approveOnGateway: null, newAuditId: () => crypto.randomUUID() }); registerApprovedInstruction(result.instruction); setDialog(false); setDone(true); markExplainerDemoApproved(); setError(null); onApproved(result.record); try { const permission = await SanchoAlarms.requestNotificationPermission(); const summary = await scheduleApprovedInstruction(result.instruction); setReminderStatus(SanchoAlarms.isNative() ? summary.exact ? `Approved. ${summary.scheduled} exact reminders scheduled${permission === "granted" ? "." : "; notification permission is denied."}` : "Approved. Exact alarm permission is required; reminders remain available inside Sancho." : permission === "granted" ? "Approved. In-app and browser background reminders are enabled while Sancho is running." : "Approved. In-app reminders are active while Sancho is open; notification permission is unavailable."); } catch { setReminderStatus("Approved. Native reminder scheduling failed; reminders remain available inside Sancho."); } } catch (approvalError) { setError(approvalError instanceof Error ? approvalError.message : "Approval failed"); } };
  return <Card><CardHeader><CardTitle>Structured prescription</CardTitle></CardHeader><CardContent><div className="grid gap-3 sm:grid-cols-2">{(Object.entries(draft.fields) as [keyof typeof draft.fields, (typeof draft.fields)[keyof typeof draft.fields]][]).map(([name, field]) => <label key={name} className={`grid min-w-0 gap-1 break-words text-sm font-medium text-ink-muted ${name === "instructionText" ? "sm:col-span-2" : ""}`}>{FIELD_LABELS[name]}<input className="w-full min-w-0 rounded-xl border border-border/40 bg-canvas px-3 py-2 text-base font-normal text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" value={field.value} onChange={(event) => setDraft({ ...draft, fields: { ...draft.fields, [name]: { ...field, value: event.target.value, source: "typed", confirmed: true } } })} /></label>)}</div><Button type="button" className="mt-4 min-h-12 w-full sm:w-auto" disabled={!state.enabled} onClick={() => setDialog(true)}>Approve and create reminder</Button>{done ? <p role="status">Approved. Reminder created from the clinician-approved instruction.</p> : null}{done ? <DemoExplainerEntryButton href={routePath("explainer")} label="Hear your report explained" /> : null}{reminderStatus ? <p role="status">{reminderStatus}</p> : null}{error ? <p role="alert">{error}</p> : null}<Dialog open={dialog} onOpenChange={setDialog}><DialogContent><DialogHeader><DialogTitle>Confirm reminder</DialogTitle><DialogDescription>{preview?.ok ? preview.reminder.text : "Complete every field before approving."}</DialogDescription></DialogHeader><DialogFooter><DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose><Button type="button" disabled={!preview?.ok} onClick={() => void confirmApproval()}>Confirm approval</Button></DialogFooter></DialogContent></Dialog></CardContent></Card>;
}
export function ApproveDialog() { return null; }
export function CasePage({ record, onBack }: { readonly record: CaseRecord; readonly onBack: () => void }) {
  const [, setVersion] = useState(0); const [current, setCurrent] = useState(record); const firstFact = current.facts[0]; const source: CaseSource = { listNeedsReview: async () => [current], get: async (id) => id === current.id ? current : undefined, save: async (updated) => { setCurrent(updated); } };
  const decide = (kind: "confirm" | "reject" | "edit") => { if (firstFact === undefined) return; const result = applyFactDecision(current, firstFact.id, kind === "edit" ? { kind, value: "Cough (confirmed)" } : { kind }, { clinicianId: DEMO_CLINICIAN.clinicianId, now }, () => "60000000-0000-4000-8000-000000000001"); setCurrent(result.record); setVersion((value) => value + 1); };
  return <section className="grid gap-4"><Button type="button" variant="outline" onClick={onBack}>Back to Clinician queue</Button><CaseHeader record={current} /><div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)] lg:items-start"><div className="grid gap-4"><AudioEvidence record={current} /><PlaybackPanel record={current} /><BriefPanel record={current} /></div><aside className="grid gap-4 lg:sticky lg:top-4"><Card><CardHeader><CardTitle>Fact review</CardTitle></CardHeader><CardContent><div className="flex flex-wrap gap-2"><Button type="button" disabled={firstFact === undefined} onClick={() => decide("confirm")}>Confirm fact</Button><Button type="button" disabled={firstFact === undefined} onClick={() => decide("edit")}>Edit fact</Button><Button type="button" variant="outline" disabled={firstFact === undefined} onClick={() => decide("reject")}>Reject fact</Button></div><p className="mt-3 text-sm text-muted-foreground">These actions preserve the original evidence and write an audit event.</p></CardContent></Card><PrescriptionForm record={current} source={source} onApproved={setCurrent} /><Card><CardHeader><CardTitle>Interoperability</CardTitle></CardHeader><CardContent className="grid gap-3"><Button type="button" variant="outline" onClick={() => downloadCaseFhir(current)}>Export FHIR R4</Button><p className="text-sm text-muted-foreground">Exports a local document bundle. MedicationRequest resources appear only for matching clinician-approved instructions.</p></CardContent></Card><AuditTimeline events={current.auditEvents} /></aside></div></section>;
}
