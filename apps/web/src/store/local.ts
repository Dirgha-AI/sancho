import { CaseRecordSchema, ConsentRecordSchema, type CaseRecord, type ConsentRecord } from "@sancho/core";
import Dexie from "dexie";
import { SanchoDb, DB_NAME, type QueueState, type MediaRow, type UploadRow } from "./db";
import { browserStorage } from "../i18n/prefs";
import { activeLocalDbName } from "../shared-device/session";
import { StoreError, createDataKey, open, seal } from "./crypto";
import type { VoiceNote, VoiceNoteAuditEntry } from "../voice-notes/model";
import type { IntakeState } from "../intake/machine";
import { deleteRecordingSegmentDatabase } from "../intake/recorder";
import { SanchoAlarms } from "../native/SanchoAlarms";
import { SanchoAudio } from "../native/SanchoAudio";
import { SanchoVault } from "../native/SanchoVault";

export interface CaseSummary { readonly id: string; readonly createdAt: string; readonly queueState: QueueState }
export interface LocalStore {
  saveCase(record: CaseRecord, state: QueueState): Promise<"saved" | "pending">;
  saveActiveIntake(state: IntakeState): Promise<void>;
  getActiveIntake(): Promise<IntakeState | undefined>;
  deleteActiveIntake(): Promise<void>;
  listUploads(): Promise<readonly UploadRow[]>;
  updateUpload(id: string, patch: Partial<Pick<UploadRow, "state" | "attempts" | "nextAttemptAt" | "lastError">>): Promise<void>;
  deleteUpload(id: string): Promise<void>;
  getCase(id: string): Promise<CaseRecord | undefined>;
  listCases(): Promise<readonly CaseSummary[]>;
  setQueueState(id: string, state: QueueState): Promise<void>;
  saveConsent(record: ConsentRecord): Promise<void>;
  listConsents(): Promise<readonly ConsentRecord[]>;
  saveMedia(caseId: string, kind: "audio" | "photo", bytes: Uint8Array, mime: string): Promise<string>;
  readMedia(caseId: string): Promise<readonly MediaRow[]>;
  readMediaBytes(caseId: string): Promise<readonly { id: string; kind: "audio" | "photo"; bytes: Uint8Array }[]>;
  deleteMedia(id: string): Promise<void>;
  saveVoiceNote(note: VoiceNote, bytes: Uint8Array): Promise<VoiceNote>;
  getVoiceNote(id: string): Promise<VoiceNote | undefined>;
  listVoiceNotes(): Promise<readonly VoiceNote[]>;
  updateVoiceNote(note: VoiceNote): Promise<void>;
  deleteVoiceNote(id: string): Promise<void>;
  saveVoiceNoteAudit(entry: VoiceNoteAuditEntry): Promise<void>;
  listVoiceNoteAudits(voiceNoteId: string): Promise<readonly VoiceNoteAuditEntry[]>;
  deleteEverything(): Promise<void>;
}
function quota(error: unknown): boolean { return error instanceof DOMException && error.name === "QuotaExceededError"; }

export function createLocalStore(db: SanchoDb, key: CryptoKey): LocalStore {
  async function saveCase(record: CaseRecord, state: QueueState) {
    try { const env = await seal(key, record); await db.cases.put({ id: record.id, createdAt: record.createdAtISO, queueState: state, env }); if (state === "queued") { const existing = await db.uploads.get(record.id); await db.uploads.put({ id: record.id, kind: "case", state: existing?.state === "sent" ? "sent" : "queued", attempts: existing?.attempts ?? 0, nextAttemptAt: existing?.nextAttemptAt ?? 0, lastError: existing?.lastError, env }); } return "saved" as const; }
    catch (error) { if (quota(error)) return "pending" as const; throw error; }
  }
  async function saveActiveIntake(state: IntakeState) { await db.activeIntake.put({ id: "active", updatedAt: Date.now(), env: await seal(key, state) }); }
  async function getActiveIntake() { const row = await db.activeIntake.get("active"); return row ? await open(key, row.env) as IntakeState : undefined; }
  async function deleteActiveIntake() { await db.activeIntake.delete("active"); }
  async function saveMedia(caseId: string, kind: "audio" | "photo", bytes: Uint8Array, mime: string) { const id = crypto.randomUUID(); if (SanchoVault.isNative()) { await SanchoVault.putSecret(id, bytes); try { await db.media.put({ id, caseId, kind, mime, createdAt: new Date().toISOString(), env: await seal(key, []) }); } catch (error) { await SanchoVault.removeSecret(id); throw error; } } else { await db.media.put({ id, caseId, kind, mime, createdAt: new Date().toISOString(), env: await seal(key, Array.from(bytes)) }); } return id; }
  return {
    saveCase,
    saveActiveIntake,
    getActiveIntake,
    deleteActiveIntake,
    async listUploads() { return db.uploads.orderBy("nextAttemptAt").toArray(); },
    async updateUpload(id, patch) { await db.uploads.update(id, patch); },
    async deleteUpload(id) { await db.uploads.delete(id); },
    async getCase(id) { const row = await db.cases.get(id); if (!row) return undefined; return CaseRecordSchema.parse(await open(key, row.env)); },
    async listCases() { return (await db.cases.orderBy("createdAt").toArray()).map((row) => ({ id: row.id, createdAt: row.createdAt, queueState: row.queueState })); },
    async setQueueState(id, state) { await db.cases.update(id, { queueState: state }); },
    async saveConsent(record) { await db.consents.put({ id: record.id, createdAt: record.recordedAtISO, env: await seal(key, record) }); },
    async listConsents() { const rows = await db.consents.orderBy("createdAt").toArray(); return Promise.all(rows.map(async (row) => ConsentRecordSchema.parse(await open(key, row.env)))); },
    async saveMedia(caseId, kind, bytes, mime) { return saveMedia(caseId, kind, bytes, mime); },
    async readMedia(caseId) { return db.media.where("caseId").equals(caseId).toArray(); },
    async readMediaBytes(caseId) { const rows = await db.media.where("caseId").equals(caseId).toArray(); return Promise.all(rows.map(async (row) => { const nativeBytes = SanchoVault.isNative() ? await SanchoVault.getSecret(row.id) : null; return { id: row.id, kind: row.kind, bytes: nativeBytes ?? new Uint8Array((await open(key, row.env)) as number[]) }; })); },
    async deleteMedia(id) { await db.media.delete(id); if (SanchoVault.isNative()) await SanchoVault.removeSecret(id); },
    async saveVoiceNote(note, bytes) {
      const audioMediaId = await saveMedia(note.id, "audio", bytes, note.mime);
      const stored = { ...note, audioMediaId };
      await db.voiceNotes.put({ id: stored.id, createdAt: stored.createdAt, status: stored.status, env: await seal(key, stored) });
      return stored;
    },
    async getVoiceNote(id) { const row = await db.voiceNotes.get(id); if (!row) return undefined; return await open(key, row.env) as VoiceNote; },
    async listVoiceNotes() { const rows = await db.voiceNotes.orderBy("createdAt").reverse().toArray(); return Promise.all(rows.map(async (row) => await open(key, row.env) as VoiceNote)); },
    async updateVoiceNote(note) { await db.voiceNotes.put({ id: note.id, createdAt: note.createdAt, status: note.status, env: await seal(key, note) }); },
    async deleteVoiceNote(id) { const media = await db.media.where("caseId").equals(id).toArray(); const audits = await db.audit.toArray(); await db.transaction("rw", db.voiceNotes, db.media, db.audit, async () => { await db.voiceNotes.delete(id); await Promise.all(media.map((row) => db.media.delete(row.id))); await Promise.all(audits.filter((row) => row.id.startsWith(`${id}:`)).map((row) => db.audit.delete(row.id))); }); if (SanchoVault.isNative()) { await Promise.all(media.map((row) => SanchoVault.removeSecret(row.id))); await SanchoVault.removeCaseMedia(id); } },
    async saveVoiceNoteAudit(entry) { await db.audit.put({ id: `${entry.voiceNoteId}:${entry.id}`, createdAt: entry.createdAt, env: await seal(key, entry) }); },
    async listVoiceNoteAudits(voiceNoteId) { const rows = await db.audit.toArray(); return Promise.all(rows.filter((row) => row.id.startsWith(`${voiceNoteId}:`)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(async (row) => await open(key, row.env) as VoiceNoteAuditEntry)); },
    async deleteEverything() { await db.transaction("rw", db.tables, async () => { await Promise.all(db.tables.map((table) => table.clear())); }); try { await Promise.all([SanchoAudio.deleteAllSessions(), SanchoAlarms.clearAllReminders(), SanchoVault.wipeVault(), deleteRecordingSegmentDatabase()]); } finally { await db.close(); await Dexie.delete(db.name); } },
  };
}
export const PENDING_RETRY_MS = 30_000;
export function createPendingWrites(store: LocalStore, retryMs = PENDING_RETRY_MS) { const pending = new Map<string, { record: CaseRecord; state: QueueState }>(); let timer: ReturnType<typeof setInterval> | undefined; const flush = async () => { let count = 0; for (const [id, item] of pending) { if ((await store.saveCase(item.record, item.state)) === "saved") { pending.delete(id); count++; } } return count; }; const onEvent = () => void flush(); window.addEventListener("visibilitychange", onEvent); window.addEventListener("online", onEvent); timer = setInterval(onEvent, retryMs); return { add(record: CaseRecord, state: QueueState) { pending.set(record.id, { record, state }); void store.saveCase(record, state).then((result) => { if (result === "saved") pending.delete(record.id); }).catch(() => undefined); }, flush, count: () => pending.size, stop() { if (timer) clearInterval(timer); window.removeEventListener("visibilitychange", onEvent); window.removeEventListener("online", onEvent); } }; }
export async function openLocalStore(db?: SanchoDb): Promise<LocalStore> {
  // Shared-device sessions open one encrypted Dexie database per subject; a
  // locked session fails closed instead of falling back to the legacy store.
  const effectiveDb = db ?? new SanchoDb(activeLocalDbName(browserStorage()) ?? DB_NAME);
  let row = await effectiveDb.keys.get("dek");
  if (!row) {
    const key = await createDataKey();
    try {
      await effectiveDb.keys.add({ id: "dek", key });
    } catch {
      // Lost the create race to another opener; the stored key wins.
    }
    row = await effectiveDb.keys.get("dek");
  }
  if (!row) throw new StoreError("unavailable");
  return createLocalStore(effectiveDb, row.key);
}
