import { useEffect, useMemo, useRef, useState } from "react";
import { useStrings } from "@/i18n/useStrings";
import { Button } from "@/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card";
import { MAX_CONSULTATION_MS, requestMicrophone, startChunkedTake, type Take } from "@/intake/recorder";
import { SanchoAudio } from "@/native/SanchoAudio";
import { openLocalStore, type LocalStore } from "@/store/local";
import { routePath } from "@/ui/routes";
import { createClinicianBriefHandoff, currentTranscript, editTranscript, exportVoiceNoteJson, exportVoiceNoteText, hasTimestamps, searchVoiceNotes, transition, VOICE_NOTE_STATUS_LABELS, type VoiceNote, type VoiceNoteStatus } from "./model";

const DEMO_MODE = import.meta.env.VITE_DEMO_MODE !== "false";
function voiceNotesCopy(text: (key: string) => string) { return { title: text("voiceNotes.title"), intro: text("voiceNotes.intro"), newNote: text("voiceNotes.new"), empty: text("voiceNotes.empty"), search: text("voiceNotes.search"), consent: text("voiceNotes.consent"), stop: text("voiceNotes.stop"), start: text("voiceNotes.start"), saved: text("voiceNotes.saved"), brief: text("voiceNotes.createBrief"), briefDone: text("voiceNotes.handoffSaved"), briefNote: text("voiceNotes.briefExplicit"), delete: text("voiceNotes.delete"), confirm: text("voiceNotes.delete"), back: text("voiceNotes.back"), transcript: text("voiceNotes.transcript"), edited: text("voiceNotes.edited"), saveEdit: text("voiceNotes.saveEdit"), cancelEdit: text("voiceNotes.cancelEdit"), edit: text("voiceNotes.edit"), pending: text("intake.waiting"), failed: text("voiceNotes.retry"), retry: text("voiceNotes.retry"), created: "Created", timestamps: text("voiceNotes.timestamps"), noTimestamps: text("voiceNotes.noTimestamps"), history: text("voiceNotes.history"), exportTxt: text("voiceNotes.exportTxt"), exportJson: text("voiceNotes.exportJson"), loading: text("voiceNotes.loading") }; }
function statusText(status: VoiceNoteStatus): string { return VOICE_NOTE_STATUS_LABELS[status]; }
function formatDate(value: string): string { return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)); }
function download(name: string, content: string, type: string): void { const url = URL.createObjectURL(new Blob([content], { type })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click(); URL.revokeObjectURL(url); }

export function VoiceNotesScreen({ onNavigate }: { onNavigate: (path: string) => void }): React.JSX.Element {
  const { text } = useStrings();
  const copy = voiceNotesCopy(text);
  const [notes, setNotes] = useState<readonly VoiceNote[]>([]); const [query, setQuery] = useState(""); const [storeError, setStoreError] = useState(false);
  useEffect(() => { let alive = true; void openLocalStore().then(async (store) => { const found = await store.listVoiceNotes(); if (alive) setNotes(found); }).catch(() => { if (alive) setStoreError(true); }); return () => { alive = false; }; }, []);
  const filtered = useMemo(() => searchVoiceNotes(notes, query), [notes, query]);
  return <main className="mx-auto grid max-w-4xl gap-6 p-6"><header className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-sm font-medium text-primary">Private on-device library</p><h1>{copy.title}</h1><p className="max-w-2xl text-muted-foreground">{copy.intro}</p></div><Button type="button" onClick={() => onNavigate("/voice-notes/new")}>{copy.newNote}</Button></header><label className="grid gap-2"><span className="text-sm font-medium">{copy.search}</span><input className="h-11 rounded-lg border bg-background px-3" value={query} onChange={(event) => setQuery(event.target.value)} /></label>{storeError ? <Card><CardContent className="p-6 text-muted-foreground">Private storage is unavailable in this browser, so saved notes cannot be shown. Recording still works where the microphone is supported.</CardContent></Card> : filtered.length === 0 ? <Card><CardContent className="p-6 text-muted-foreground">{copy.empty}</CardContent></Card> : <div className="grid gap-3">{filtered.map((note) => <Card key={note.id}><CardHeader><CardTitle>{note.title || currentTranscript(note).slice(0, 80) || "Voice note"}</CardTitle><CardDescription>{statusText(note.status)} · {formatDate(note.createdAt)}</CardDescription></CardHeader><CardContent><Button type="button" variant="link" onClick={() => onNavigate(`/voice-notes/${note.id}`)}>Open note</Button></CardContent></Card>)}</div>}</main>;
}

export function VoiceNoteNew({ onNavigate }: { onNavigate: (path: string) => void }): React.JSX.Element {
  const { text, language } = useStrings();
  const copy = voiceNotesCopy(text);
  const [consent, setConsent] = useState(false); const [recording, setRecording] = useState(false); const [message, setMessage] = useState(""); const recorder = useRef<{ stop(): Promise<Take> } | null>(null); const storeRef = useRef<LocalStore | null>(null);
  useEffect(() => { void openLocalStore().then((store) => { storeRef.current = store; }).catch(() => setMessage("Private storage is unavailable in this browser, so a voice note cannot be saved here.")); return () => { const active = recorder.current; recorder.current = null; if (active) void active.stop().catch(() => undefined); }; }, []);
  const begin = async () => {
    if (!consent || !storeRef.current) return;
    try {
      if (SanchoAudio.isNative()) {
        const sessionId = crypto.randomUUID();
        await SanchoAudio.startRecording(sessionId);
        recorder.current = { stop: async () => { try { return await SanchoAudio.collectRecording(await SanchoAudio.stopRecording(sessionId)); } finally { await SanchoAudio.deleteSession(sessionId); } } };
        setMessage("Recording stays in private app storage until you stop it.");
      } else {
        const stream = await requestMicrophone((constraints) => navigator.mediaDevices.getUserMedia(constraints));
        if (!stream) { setMessage("Microphone permission was not granted. No recording started."); return; }
        recorder.current = await startChunkedTake(stream, { onLevel: () => undefined, onRemaining: () => undefined, maxDurationMs: MAX_CONSULTATION_MS });
        setMessage("Recording stays on this device until you stop it.");
      }
      setRecording(true);
    } catch {
      setMessage("Recording could not start. Check microphone permission and try again.");
    }
  };
  const finish = async () => {
    const active = recorder.current;
    if (!active || !storeRef.current) return;
    recorder.current = null;
    setRecording(false);
    try {
      const take = await active.stop();
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      let note: VoiceNote = { version: 1, id, createdAt, status: "recording", mime: take.mime, durationMs: take.durationMs, audioMediaId: "", clinicianBriefCreated: false };
      note = transition(note, "saved_locally");
      note = await storeRef.current.saveVoiceNote(note, take.bytes);
      note = transition(note, "waiting_for_transcription");
      await storeRef.current.updateVoiceNote(note);
      if (DEMO_MODE) {
        note = transition(note, "transcribing");
        await storeRef.current.updateVoiceNote(note);
        const { demoLocalProvider } = await import("../models/provider");
        const result = await demoLocalProvider.transcribe({ audio: take.bytes, languageTag: language.bcp47, consentId: crypto.randomUUID() });
        note = result.ok ? transition(note, "ready", { transcriptOriginal: result.value.transcript, transcriptLanguage: result.value.provenance.language, transcriptProvenance: result.value.provenance, transcriptSegments: [{ startMs: 0, endMs: take.durationMs, text: result.value.transcript }] }) : transition(note, "failed", { failureReason: result.reason });
        await storeRef.current.updateVoiceNote(note);
      }
      setMessage(DEMO_MODE ? "Saved and transcribed using a deterministic demo fixture." : copy.pending);
      onNavigate(`/voice-notes/${id}`);
    } catch {
      setMessage("Recording could not be saved. Check available storage and try again.");
    }
  };
  return <main className="mx-auto grid max-w-xl gap-6 p-6"><Button type="button" variant="ghost" onClick={() => onNavigate(routePath("voiceNotes"))}>{copy.back}</Button><Card><CardHeader><CardTitle>{copy.newNote}</CardTitle><CardDescription>{copy.intro}</CardDescription></CardHeader><CardContent className="grid gap-5"><label className="flex gap-3"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> <span>{copy.consent}</span></label>{recording ? <Button type="button" variant="destructive" onClick={() => void finish()}>{copy.stop}</Button> : <Button type="button" disabled={!consent} onClick={() => void begin()}>{copy.start}</Button>}<p role="status" aria-live="polite">{message}</p></CardContent></Card></main>;
}

export function VoiceNoteDetail({ id, onNavigate }: { id: string; onNavigate: (path: string) => void }): React.JSX.Element {
  const { text } = useStrings();
  const copy = voiceNotesCopy(text);
  const [note, setNote] = useState<VoiceNote | null>(null); const [audioUrl, setAudioUrl] = useState<string | null>(null); const [message, setMessage] = useState(""); const [editing, setEditing] = useState(false); const [draft, setDraft] = useState(""); const [history, setHistory] = useState<readonly { id: string; createdAt: string; before: string; after: string }[]>([]);
  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    void openLocalStore().then(async (store) => {
      const found = await store.getVoiceNote(id);
      if (!alive || !found) return;
      setNote(found);
      setDraft(currentTranscript(found));
      setHistory(await store.listVoiceNoteAudits(id));
      const media = (await store.readMediaBytes(id)).find((item) => item.id === found.audioMediaId);
      if (alive && media) {
        objectUrl = URL.createObjectURL(new Blob([media.bytes.buffer as ArrayBuffer], { type: found.mime }));
        setAudioUrl(objectUrl);
      }
    }).catch(() => { if (alive) setMessage("This note cannot be opened because private storage is unavailable in this browser."); });
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [id]);
  if (!note) return <main className="p-6"><p role="status">{copy.loading}</p></main>;
  const saveEdit = async () => { const result = editTranscript(note, draft); const store = await openLocalStore(); await store.updateVoiceNote(result.note); await store.saveVoiceNoteAudit(result.audit); setNote(result.note); setHistory([...history, result.audit]); setEditing(false); setMessage("Transcript edit saved locally; original transcript preserved."); };
  const retry = async () => { const store = await openLocalStore(); const next = transition(note, "waiting_for_transcription"); await store.updateVoiceNote(next); setNote(next); setMessage(DEMO_MODE ? "Retrying with the deterministic demo fixture." : copy.pending); if (DEMO_MODE) { const working = transition(next, "transcribing"); await store.updateVoiceNote(working); const { demoLocalProvider } = await import("../models/provider"); const result = await demoLocalProvider.transcribe({ audio: new Uint8Array(), languageTag: note.transcriptLanguage ?? "und", consentId: crypto.randomUUID() }); const ready = result.ok ? transition(working, "ready", { transcriptOriginal: result.value.transcript, transcriptLanguage: result.value.provenance.language, transcriptProvenance: result.value.provenance }) : transition(working, "failed", { failureReason: result.reason }); await store.updateVoiceNote(ready); setNote(ready); } };
  const handoff = async () => { const store = await openLocalStore(); const next = { ...note, clinicianBriefHandoff: createClinicianBriefHandoff(note) }; await store.updateVoiceNote(next); setNote(next); setMessage(copy.briefDone); };
  const remove = async () => { if (!window.confirm(copy.confirm)) return; const store = await openLocalStore(); await store.deleteVoiceNote(note.id); onNavigate(routePath("voiceNotes")); };
  return <main className="mx-auto grid max-w-2xl gap-6 p-6"><Button type="button" variant="ghost" onClick={() => onNavigate(routePath("voiceNotes"))}>{copy.back}</Button><Card><CardHeader><CardTitle>{note.title || statusText(note.status)}</CardTitle><CardDescription>{copy.created} {formatDate(note.createdAt)} · {note.durationMs} ms</CardDescription></CardHeader><CardContent className="grid gap-5">{audioUrl ? <audio className="w-full max-w-full" controls preload="metadata" src={audioUrl} aria-label="Original voice note" /> : <p role="alert">Original audio could not be loaded.</p>}<p>{note.status === "waiting_for_transcription" ? copy.pending : note.status === "failed" ? copy.failed : copy.saved}</p>{note.status === "failed" || note.status === "waiting_for_transcription" ? <Button type="button" onClick={() => void retry()}>{copy.retry}</Button> : null}{note.transcriptOriginal ? <section className="grid gap-3"><h2 className="font-semibold">{copy.transcript}</h2><p className="whitespace-pre-wrap rounded border p-3">{note.transcriptOriginal}</p><h2 className="font-semibold">{copy.edited}</h2>{editing ? <><textarea className="min-h-32 rounded border p-3" value={draft} onChange={(event) => setDraft(event.target.value)} /><div className="flex gap-2"><Button type="button" onClick={() => void saveEdit()}>{copy.saveEdit}</Button><Button type="button" variant="ghost" onClick={() => { setDraft(currentTranscript(note)); setEditing(false); }}>{copy.cancelEdit}</Button></div></> : <><p className="whitespace-pre-wrap rounded border p-3">{currentTranscript(note)}</p><Button type="button" variant="outline" onClick={() => setEditing(true)}>{copy.edit}</Button></>}</section> : null}{hasTimestamps(note) ? <section><h2 className="font-semibold">{copy.timestamps}</h2><ol className="grid gap-2">{note.transcriptSegments!.map((segment) => <li key={`${segment.startMs}-${segment.endMs}`}><span className="font-mono text-sm">{segment.startMs}–{segment.endMs} ms</span> {segment.text}</li>)}</ol></section> : <p className="text-muted-foreground">{copy.noTimestamps}</p>}<div className="flex flex-wrap gap-2"><Button type="button" onClick={() => download("voice-note.txt", exportVoiceNoteText(note), "text/plain")}>{copy.exportTxt}</Button><Button type="button" variant="outline" onClick={() => download("voice-note.json", exportVoiceNoteJson(note), "application/json")}>{copy.exportJson}</Button><Button type="button" disabled={Boolean(note.clinicianBriefHandoff)} onClick={() => void handoff()}>{copy.brief}</Button></div><p className="text-sm text-muted-foreground">{copy.briefNote}</p>{history.length > 0 ? <section><h2 className="font-semibold">{copy.history}</h2><ul>{history.map((entry) => <li key={entry.id}>{formatDate(entry.createdAt)}: {entry.before} → {entry.after}</li>)}</ul></section> : null}<Button type="button" variant="destructive" onClick={() => void remove()}>{copy.delete}</Button><p role="status" aria-live="polite">{message}</p></CardContent></Card></main>;
}
