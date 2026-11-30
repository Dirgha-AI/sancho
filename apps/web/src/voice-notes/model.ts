import type { Provenance } from "@sancho/core";

export const VOICE_NOTE_VERSION = 1 as const;

export type VoiceNoteStatus =
  | "recording"
  | "saved_locally"
  | "waiting_for_transcription"
  | "transcribing"
  | "ready"
  | "failed";

export interface TranscriptSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface TranscriptEdit {
  readonly id: string;
  readonly editedAt: string;
  readonly before: string;
  readonly after: string;
}

export interface ClinicianBriefHandoff {
  readonly id: string;
  readonly createdAt: string;
  readonly voiceNoteId: string;
  readonly transcript: string;
  readonly status: "draft";
}

export interface VoiceNote {
  readonly version: typeof VOICE_NOTE_VERSION;
  readonly id: string;
  readonly createdAt: string;
  readonly status: VoiceNoteStatus;
  readonly mime: string;
  readonly durationMs: number;
  readonly audioMediaId: string;
  readonly title?: string;
  /** Immutable provider output. Never replace this with an edit. */
  readonly transcriptOriginal?: string;
  readonly transcriptLanguage?: string;
  readonly transcriptSegments?: readonly TranscriptSegment[];
  /** Provenance is mandatory for provider-produced local transcripts. */
  readonly transcriptProvenance?: Provenance;
  readonly transcriptEdited?: string;
  readonly transcriptEdits?: readonly TranscriptEdit[];
  readonly clinicianBriefHandoff?: ClinicianBriefHandoff;
  readonly failureReason?: string;
  /** Deliberately false: E02 creates only a draft handoff object. */
  readonly clinicianBriefCreated: false;
}

export interface VoiceNoteAuditEntry {
  readonly id: string;
  readonly voiceNoteId: string;
  readonly createdAt: string;
  readonly kind: "transcript_edited";
  readonly before: string;
  readonly after: string;
}

export const VOICE_NOTE_STATUS_LABELS: Readonly<Record<VoiceNoteStatus, string>> = {
  recording: "Recording", saved_locally: "Saved locally", waiting_for_transcription: "Waiting for transcription",
  transcribing: "Transcribing", ready: "Ready", failed: "Transcription failed",
};

const transitions: Readonly<Record<VoiceNoteStatus, readonly VoiceNoteStatus[]>> = {
  recording: ["saved_locally", "failed"], saved_locally: ["waiting_for_transcription", "failed"],
  waiting_for_transcription: ["transcribing", "failed"], transcribing: ["ready", "failed"],
  ready: ["waiting_for_transcription"], failed: ["waiting_for_transcription"],
};

export function canTransition(from: VoiceNoteStatus, to: VoiceNoteStatus): boolean { return transitions[from].includes(to); }
export function transition(note: VoiceNote, status: VoiceNoteStatus, fields: Partial<VoiceNote> = {}): VoiceNote {
  if (!canTransition(note.status, status)) throw new Error(`invalid voice note transition: ${note.status} to ${status}`);
  return { ...note, ...fields, status };
}
export function currentTranscript(note: Pick<VoiceNote, "transcriptOriginal" | "transcriptEdited">): string { return note.transcriptEdited ?? note.transcriptOriginal ?? ""; }
export function editTranscript(note: VoiceNote, after: string, editedAt = new Date().toISOString()): { note: VoiceNote; audit: VoiceNoteAuditEntry } {
  const before = currentTranscript(note);
  const audit: VoiceNoteAuditEntry = { id: crypto.randomUUID(), voiceNoteId: note.id, createdAt: editedAt, kind: "transcript_edited", before, after };
  return { note: { ...note, transcriptEdited: after, transcriptEdits: [...(note.transcriptEdits ?? []), { id: audit.id, editedAt, before, after }] }, audit };
}
export function createClinicianBriefHandoff(note: VoiceNote, createdAt = new Date().toISOString()): ClinicianBriefHandoff {
  return { id: crypto.randomUUID(), createdAt, voiceNoteId: note.id, transcript: currentTranscript(note), status: "draft" };
}
export function searchVoiceNotes(notes: readonly VoiceNote[], query: string): readonly VoiceNote[] {
  const needle = query.trim().toLowerCase();
  return notes.filter((note) => !needle || `${note.title ?? ""} ${currentTranscript(note)} ${note.createdAt}`.toLowerCase().includes(needle));
}
export function hasTimestamps(note: Pick<VoiceNote, "transcriptSegments">): boolean { return (note.transcriptSegments?.length ?? 0) > 0; }
export function exportVoiceNoteText(note: VoiceNote): string {
  return [`Voice note`, `Created: ${note.createdAt}`, `Duration: ${note.durationMs} ms`, `Status: ${note.status}`, `Transcript:`, currentTranscript(note) || "(not available)"].join("\n");
}
export function exportVoiceNoteJson(note: VoiceNote): string {
  return JSON.stringify({ version: note.version, createdAt: note.createdAt, title: note.title ?? "Voice note", status: note.status,
    mime: note.mime, durationMs: note.durationMs, transcriptOriginal: note.transcriptOriginal ?? null,
    transcript: currentTranscript(note), transcriptLanguage: note.transcriptLanguage ?? null,
    provenance: note.transcriptProvenance ?? null,
    segments: note.transcriptSegments ?? [], edits: note.transcriptEdits ?? [] }, null, 2);
}
export function demoTranscriptFixture(): Pick<VoiceNote, "transcriptOriginal" | "transcriptLanguage" | "transcriptSegments"> {
  return { transcriptOriginal: "Demo voice note saved on this device for clinician review.", transcriptLanguage: "en", transcriptSegments: [{ startMs: 0, endMs: 2400, text: "Demo voice note saved on this device for clinician review." }] };
}
