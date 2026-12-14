import Dexie, { type Table } from "dexie";
import type { ConsentRecord, CaseRecord, Reminder, AuditEvent } from "@sancho/core";
import type { Envelope } from "./crypto";
import type { VoiceNoteAuditEntry } from "../voice-notes/model";
export const DB_NAME = "sancho";
export type QueueState = "local_only" | "queued" | "sent" | "rejected";
export interface CaseRow { id: string; createdAt: string; queueState: QueueState; env: Envelope }
export interface EnvRow { id: string; createdAt: string; env: Envelope }
export interface AdherenceRow extends EnvRow { instructionId: string }
export interface TtsRow extends EnvRow {}
export interface MediaRow extends EnvRow { caseId: string; kind: "audio" | "photo"; mime: string }
export interface VoiceNoteRow extends EnvRow { status: "recording" | "saved_locally" | "waiting_for_transcription" | "transcribing" | "ready" | "failed" }
export type UploadKind = "case" | "voice_note";
export type UploadState = "queued" | "retrying" | "failed" | "sent";
export interface UploadRow { id: string; kind: UploadKind; state: UploadState; attempts: number; nextAttemptAt: number; lastError?: string; env: Envelope }
export interface ActiveIntakeRow { id: "active"; updatedAt: number; env: Envelope }
export interface ChatThreadsRow extends EnvRow {}
export interface KeyRow { id: "dek"; key: CryptoKey }
export class SanchoDb extends Dexie {
 cases!: Table<CaseRow, string>; consents!: Table<EnvRow, string>; reminders!: Table<EnvRow, string>; adherence!: Table<AdherenceRow, string>; tts!: Table<TtsRow, string>; audit!: Table<EnvRow, string>; media!: Table<MediaRow, string>; voiceNotes!: Table<VoiceNoteRow, string>; uploads!: Table<UploadRow, string>; activeIntake!: Table<ActiveIntakeRow, string>; chatThreads!: Table<ChatThreadsRow, string>; keys!: Table<KeyRow, string>;
 constructor(name = DB_NAME) { super(name); this.version(1).stores({ cases: "id, createdAt, queueState", consents: "id, createdAt", reminders: "id, createdAt", audit: "id, createdAt", media: "id, caseId, createdAt", keys: "id" }); this.version(2).stores({ cases: "id, createdAt, queueState", consents: "id, createdAt", reminders: "id, createdAt", adherence: "id, instructionId, createdAt", tts: "id, createdAt", audit: "id, createdAt", media: "id, caseId, createdAt", keys: "id" }); this.version(3).stores({ cases: "id, createdAt, queueState", consents: "id, createdAt", reminders: "id, createdAt", adherence: "id, instructionId, createdAt", tts: "id, createdAt", audit: "id, createdAt", media: "id, caseId, createdAt", voiceNotes: "id, createdAt, status", keys: "id" }); this.version(4).stores({ cases: "id, createdAt, queueState", consents: "id, createdAt", reminders: "id, createdAt", adherence: "id, instructionId, createdAt", tts: "id, createdAt", audit: "id, createdAt", media: "id, caseId, createdAt", voiceNotes: "id, createdAt, status", uploads: "id, state, nextAttemptAt", activeIntake: "id", keys: "id" }); this.version(5).stores({ cases: "id, createdAt, queueState", consents: "id, createdAt", reminders: "id, createdAt", adherence: "id, instructionId, createdAt", tts: "id, createdAt", audit: "id, createdAt", media: "id, caseId, createdAt", voiceNotes: "id, createdAt, status", uploads: "id, state, nextAttemptAt", activeIntake: "id", chatThreads: "id, createdAt", keys: "id" }); }
}
export type StoredPayload = CaseRecord | ConsentRecord | Reminder | AuditEvent | VoiceNoteAuditEntry;
