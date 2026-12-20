import {
  createCaseId,
  createConsentId,
  scanForPhi,
  type CaseRecord,
  type ConsentRecord,
} from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import type { LocalStore } from "../store/local";
import { createQueue } from "../queue/queue";
import {
  appendSharedDeviceAudit,
  readSharedDeviceAudit,
  verifySharedDeviceAudit,
} from "./audit";
import {
  SHARED_DEVICE_STORAGE_KEY,
  activeLocalDbName,
  handoverSharedDevice,
  lockSharedDevice,
  readSharedDeviceState,
  sessionAllowsSubject,
  startSharedDevice,
  subjectDbName,
  subjectRefForCode,
  type StorageLike,
} from "./session";
import { createSubjectScopedStore, exportSubjectEntries, wipeSubjectData } from "./subjectData";

const NOW = "2026-12-19T10:00:00.000Z";
const LATER = "2026-12-19T10:05:00.000Z";
const TRANSCRIPT_MARKER = "SYNTHETIC-SHARED-DEVICE-TRANSCRIPT-MARKER";

class MemoryStorage implements StorageLike {
  readonly #map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#map.set(key, value);
  }
  removeItem(key: string): void {
    this.#map.delete(key);
  }
  dump(): string {
    return JSON.stringify([...this.#map.entries()]);
  }
}

class MemoryLocalStore implements LocalStore {
  cases = new Map<string, CaseRecord>();
  consents = new Map<string, ConsentRecord>();
  uploads = new Map<string, Awaited<ReturnType<LocalStore["listUploads"]>>[number]>();
  wiped = 0;

  async saveCase(record: CaseRecord, state: "local_only" | "queued" | "sent" | "rejected"): Promise<"saved" | "pending"> {
    this.cases.set(record.id, record);
    if (state === "queued") {
      this.uploads.set(record.id, {
        id: record.id,
        kind: "case",
        state: "queued",
        attempts: 0,
        nextAttemptAt: 0,
        env: { v: 1, iv: new Uint8Array(), ct: new ArrayBuffer(0) },
      });
    }
    return "saved";
  }
  async saveActiveIntake(): Promise<void> {}
  async getActiveIntake(): Promise<undefined> {
    return undefined;
  }
  async deleteActiveIntake(): Promise<void> {}
  async listUploads() {
    return [...this.uploads.values()];
  }
  async updateUpload(id: string, patch: Partial<{ state: "queued" | "retrying" | "failed" | "sent"; attempts: number; nextAttemptAt: number; lastError: string }>): Promise<void> {
    const existing = this.uploads.get(id);
    if (existing) this.uploads.set(id, { ...existing, ...patch });
  }
  async deleteUpload(id: string): Promise<void> {
    this.uploads.delete(id);
  }
  async getCase(id: string): Promise<CaseRecord | undefined> {
    return this.cases.get(id);
  }
  async listCases() {
    return [...this.cases.values()].map((record) => ({
      id: record.id,
      createdAt: record.createdAtISO,
      queueState: "local_only" as const,
    }));
  }
  async setQueueState(): Promise<void> {}
  async saveConsent(record: ConsentRecord): Promise<void> {
    this.consents.set(record.id, record);
  }
  async listConsents(): Promise<readonly ConsentRecord[]> {
    return [...this.consents.values()];
  }
  async saveMedia(): Promise<string> {
    return "media-id";
  }
  async readMedia(): Promise<[]> {
    return [];
  }
  async readMediaBytes(): Promise<[]> {
    return [];
  }
  async deleteMedia(): Promise<void> {}
  async saveVoiceNote(): Promise<never> {
    throw new Error("not used");
  }
  async getVoiceNote(): Promise<undefined> {
    return undefined;
  }
  async listVoiceNotes(): Promise<[]> {
    return [];
  }
  async updateVoiceNote(): Promise<void> {}
  async deleteVoiceNote(): Promise<void> {}
  async saveVoiceNoteAudit(): Promise<void> {}
  async listVoiceNoteAudits(): Promise<[]> {
    return [];
  }
  async deleteEverything(): Promise<void> {
    this.wiped += 1;
    this.cases.clear();
    this.consents.clear();
    this.uploads.clear();
  }
}

function makeCase(id = createCaseId(), transcript = TRANSCRIPT_MARKER): CaseRecord {
  return {
    id,
    createdAtISO: NOW,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [
      {
        id: createConsentId(),
        kind: "cloud_processing",
        granted: true,
        recordedAtISO: NOW,
        language: "en",
      },
    ],
    answers: [],
    transcriptOriginal: transcript,
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}

function setupDevice(storage = new MemoryStorage()) {
  const subjectA = subjectRefForCode("synthetic-patient-a");
  const subjectB = subjectRefForCode("synthetic-patient-b");
  const stores = new Map<string, MemoryLocalStore>();
  const storeFor = (subjectId: string) => {
    const name = subjectDbName(subjectId);
    const existing = stores.get(name);
    if (existing) return existing;
    const created = new MemoryLocalStore();
    stores.set(name, created);
    return created;
  };
  const started = startSharedDevice({
    storage,
    label: "Synthetic shared phone",
    subjectId: subjectA,
    nowISO: NOW,
  });
  return { storage, subjectA, subjectB, stores, storeFor, started };
}

describe("shared-device session and handover", () => {
  it("creates a device profile/session without storing raw patient codes or names", () => {
    const { storage, subjectA, started } = setupDevice();
    expect(started.profile.shared).toBe(true);
    expect(started.session.activeSubjectId).toBe(subjectA);
    expect(started.session.locked).toBe(false);
    const raw = storage.getItem(SHARED_DEVICE_STORAGE_KEY) ?? "";
    expect(raw).not.toContain("synthetic-patient-a");
    expect(raw).not.toContain("Synthetic shared phone".toLowerCase());
    expect(raw).toContain(started.profile.deviceId);
    expect(subjectDbName(subjectA)).not.toBe(subjectDbName(subjectRefForCode("synthetic-patient-b")));
    expect(subjectDbName(subjectA)).not.toContain("synthetic-patient");
  });

  it("handover A -> lock -> B: B sees no A cases, uploads or active store, and locked sessions fail closed", async () => {
    const { storage, subjectA, subjectB, storeFor } = setupDevice();
    const storeA = storeFor(subjectA);
    const caseA = makeCase();
    await storeA.saveCase(caseA, "queued");

    // Handover before lock is refused.
    expect(handoverSharedDevice({ storage, nextSubjectId: subjectB, nowISO: LATER })).toEqual({
      ok: false,
      reason: "session_not_locked",
    });

    const locked = lockSharedDevice({ storage, nowISO: LATER });
    expect(locked?.session.locked).toBe(true);
    expect(locked?.session.activeSubjectId).toBeNull();
    expect(() => activeLocalDbName(storage)).toThrow();
    expect(locked !== null && sessionAllowsSubject(locked.session, subjectA)).toBe(false);

    const handover = handoverSharedDevice({ storage, nextSubjectId: subjectB, nowISO: LATER });
    expect(handover.ok).toBe(true);
    if (!handover.ok) return;
    const stateB = handover.state;
    expect(stateB.session.activeSubjectId).toBe(subjectB);
    expect(stateB.session.sessionId).not.toBe(locked?.session.sessionId);
    expect(activeLocalDbName(storage)).toBe(subjectDbName(subjectB));

    const storeB = storeFor(subjectB);
    expect(await storeB.listCases()).toEqual([]);
    expect(await storeB.listUploads()).toEqual([]);
    expect(await storeB.getCase(caseA.id)).toBeUndefined();
    expect(await storeA.listCases()).toHaveLength(1);

    // A wrapper scoped to B rejects A's subject and A's store.
    const scopedToB = createSubjectScopedStore(storeB, stateB.session, subjectB);
    await expect(scopedToB.listCases()).resolves.toEqual([]);
    const scopedAWithBSession = createSubjectScopedStore(storeA, stateB.session, subjectA);
    await expect(scopedAWithBSession.listCases()).rejects.toThrow();

    // Offline capture for A remains queued in A's partition only; B's queue never sends it.
    const post = vi.fn(async () => new Response("{}"));
    const queueB = createQueue({
      store: storeB,
      post,
      online: () => false,
      now: () => Date.parse(LATER),
    });
    await queueB.runOnce(true);
    expect(post).not.toHaveBeenCalled();
    expect(await storeB.listUploads()).toHaveLength(0);
    expect((await storeA.listUploads())[0]?.state).toBe("queued");
  });

  it("records a verifiable PHI-free local audit chain for lock/handover/access", () => {
    const { storage, subjectA, subjectB } = setupDevice();
    appendSharedDeviceAudit(storage, {
      action: "session_locked",
      actorRef: subjectA,
      atISO: LATER,
      metadata: { locked: true, epoch: 2 },
    });
    appendSharedDeviceAudit(storage, {
      action: "handover_completed",
      actorRef: subjectB,
      atISO: LATER,
      metadata: { previous_subject_cleared: true, locked: true, epoch: 3 },
    });
    const entries = readSharedDeviceAudit(storage);
    expect(entries.map((entry) => entry.event.action)).toEqual(["session_locked", "handover_completed"]);
    expect(entries.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(verifySharedDeviceAudit(entries)).toEqual({ ok: true });

    const structural = entries.map((entry) => ({ action: entry.event.action, metadata: entry.event.metadata }));
    expect(JSON.stringify(structural)).not.toContain(TRANSCRIPT_MARKER);
    expect(JSON.stringify(entries)).not.toContain("synthetic-patient-a");
    expect(scanForPhi(JSON.stringify(structural)).clean).toBe(true);

    const tampered = entries.map((entry) => ({ ...entry }));
    (tampered[1] as { hash: string }).hash = "f".repeat(64);
    expect(verifySharedDeviceAudit(tampered)).toEqual({ ok: false, reason: "hash" });
    expect(storage.dump()).not.toContain("synthetic-patient-a");
  });
});

describe("subject-scoped export and delete-all", () => {
  it("exports only the active subject's cases and wipes only that subject's store", async () => {
    const { storage, subjectA, subjectB, storeFor } = setupDevice();
    const storeA = storeFor(subjectA);
    const storeB = storeFor(subjectB);
    const caseA = makeCase();
    const caseB = makeCase();
    await storeA.saveCase(caseA, "local_only");
    await storeB.saveCase(caseB, "local_only");

    const locked = lockSharedDevice({ storage, nowISO: LATER });
    expect(locked).not.toBeNull();
    const handover = handoverSharedDevice({ storage, nextSubjectId: subjectB, nowISO: LATER });
    expect(handover.ok).toBe(true);
    if (!handover.ok) return;
    const stateB = handover.state;
    const sessionA = readSharedDeviceState(storage)!.session;
    // Use an explicit A session for A's export/wipe checks.
    const aSession = { ...sessionA, activeSubjectId: subjectA, locked: false };

    const entriesA = await exportSubjectEntries({
      store: storeA,
      session: aSession,
      subjectId: subjectA,
      storage,
      nowISO: LATER,
    });
    expect(entriesA.some((entry) => entry.name.includes(caseA.id))).toBe(true);
    expect(entriesA.some((entry) => entry.name.includes(caseB.id))).toBe(false);
    expect(JSON.stringify(entriesA.map((entry) => entry.name))).not.toContain(caseB.id);

    const entriesB = await exportSubjectEntries({
      store: storeB,
      session: stateB.session,
      subjectId: subjectB,
      storage,
      nowISO: LATER,
    });
    expect(entriesB.some((entry) => entry.name.includes(caseB.id))).toBe(true);
    expect(entriesB.some((entry) => entry.name.includes(caseA.id))).toBe(false);

    await expect(
      exportSubjectEntries({ store: storeA, session: stateB.session, subjectId: subjectA, storage, nowISO: LATER }),
    ).rejects.toThrow();

    const wiped = await wipeSubjectData({
      store: storeA,
      session: aSession,
      subjectId: subjectA,
      storage,
      nowISO: LATER,
    });
    expect(wiped).toEqual({ deletedCases: 1 });
    expect(await storeA.listCases()).toEqual([]);
    expect(await storeB.listCases()).toHaveLength(1);
    expect(storeA.wiped).toBe(1);
    expect(storeB.wiped).toBe(0);

    const actions = readSharedDeviceAudit(storage).map((entry) => entry.event.action);
    expect(actions).toEqual(
      expect.arrayContaining(["subject_access", "subject_wiped"]),
    );
    expect(verifySharedDeviceAudit(readSharedDeviceAudit(storage))).toEqual({ ok: true });
    expect(storage.dump()).not.toContain(TRANSCRIPT_MARKER);
  });
});

