import type { DeviceSession } from "@sancho/core";
import type { LocalStore } from "../store/local";
import { exportCaseFiles } from "../export/export";
import type { ZipEntry } from "../export/zip";
import { appendSharedDeviceAudit, type StorageLike } from "./audit";
import { readSharedDeviceState, requireSessionSubject, subjectRefForCode, writeSharedDeviceState } from "./session";

/**
 * Defence-in-depth subject-scoped wrapper over any LocalStore. The shipped
 * shared-device path uses a separate Dexie database per subject; this wrapper
 * guarantees the same fail-closed check for callers that pass a shared store.
 */
export function createSubjectScopedStore(
  base: LocalStore,
  session: DeviceSession,
  subjectId: string,
): LocalStore {
  const guard =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      requireSessionSubject(session, subjectId);
      return fn(...args);
    };
  return {
    saveCase: guard(base.saveCase.bind(base)),
    saveActiveIntake: guard(base.saveActiveIntake.bind(base)),
    getActiveIntake: guard(base.getActiveIntake.bind(base)),
    deleteActiveIntake: guard(base.deleteActiveIntake.bind(base)),
    listUploads: guard(base.listUploads.bind(base)),
    updateUpload: guard(base.updateUpload.bind(base)),
    deleteUpload: guard(base.deleteUpload.bind(base)),
    getCase: guard(base.getCase.bind(base)),
    listCases: guard(base.listCases.bind(base)),
    setQueueState: guard(base.setQueueState.bind(base)),
    saveConsent: guard(base.saveConsent.bind(base)),
    listConsents: guard(base.listConsents.bind(base)),
    saveMedia: guard(base.saveMedia.bind(base)),
    readMedia: guard(base.readMedia.bind(base)),
    readMediaBytes: guard(base.readMediaBytes.bind(base)),
    deleteMedia: guard(base.deleteMedia.bind(base)),
    saveVoiceNote: guard(base.saveVoiceNote.bind(base)),
    getVoiceNote: guard(base.getVoiceNote.bind(base)),
    listVoiceNotes: guard(base.listVoiceNotes.bind(base)),
    updateVoiceNote: guard(base.updateVoiceNote.bind(base)),
    deleteVoiceNote: guard(base.deleteVoiceNote.bind(base)),
    saveVoiceNoteAudit: guard(base.saveVoiceNoteAudit.bind(base)),
    listVoiceNoteAudits: guard(base.listVoiceNoteAudits.bind(base)),
    deleteEverything: guard(base.deleteEverything.bind(base)),
  };
}

/** Exports only the active subject's cases, consents and media as ZIP entries. */
export async function exportSubjectEntries(input: {
  readonly store: LocalStore;
  readonly session: DeviceSession;
  readonly subjectId: string;
  readonly storage?: StorageLike;
  readonly nowISO: string;
}): Promise<readonly ZipEntry[]> {
  requireSessionSubject(input.session, input.subjectId);
  const cases = await input.store.listCases();
  const consents = await input.store.listConsents();
  const entries: ZipEntry[] = [
    {
      name: "data.json",
      bytes: new TextEncoder().encode(
        JSON.stringify(
          {
            exportedAt: input.nowISO,
            subjectRef: subjectRefForCode(input.subjectId),
            cases,
            consents,
          },
          null,
          2,
        ),
      ),
    },
  ];
  for (const item of cases) {
    for (const entry of await exportCaseFiles(input.store, item.id)) {
      entries.push({ name: `cases/${item.id}/${entry.name}`, bytes: entry.bytes });
    }
  }
  appendSharedDeviceAudit(input.storage, {
    action: "subject_access",
    actorRef: subjectRefForCode(input.subjectId),
    atISO: input.nowISO,
    metadata: { case_count: cases.length, exported: true },
  });
  return entries;
}

/** Wipes only the active subject's local store and records the wipe event. */
export async function wipeSubjectData(input: {
  readonly store: LocalStore;
  readonly session: DeviceSession;
  readonly subjectId: string;
  readonly storage?: StorageLike;
  readonly nowISO: string;
}): Promise<{ readonly deletedCases: number }> {
  requireSessionSubject(input.session, input.subjectId);
  const cases = await input.store.listCases();
  await input.store.deleteEverything();
  const state = readSharedDeviceState(input.storage);
  if (state !== null) {
    const key = subjectRefForCode(input.subjectId);
    writeSharedDeviceState(input.storage, {
      ...state,
      subjectKeys: state.subjectKeys.filter((item) => item !== key),
    });
  }
  appendSharedDeviceAudit(input.storage, {
    action: "subject_wiped",
    actorRef: subjectRefForCode(input.subjectId),
    atISO: input.nowISO,
    metadata: { case_count: cases.length, completed: true },
  });
  return { deletedCases: cases.length };
}
