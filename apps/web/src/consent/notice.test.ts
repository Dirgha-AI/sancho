import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EIGHTH_SCHEDULE_LANGUAGES,
  NOTICE_CONTENT,
  NOTICE_GRIEVANCE,
  NOTICE_PURPOSE_IDS,
  NOTICE_VERSION,
  createNoticeSnapshot,
  defaultNoticeLanguage,
  readStoredNoticeSnapshot,
  resolveNoticeLanguage,
  serializeNoticeSnapshot,
  storeNoticeSnapshot,
  verifyNoticeSnapshot,
  type NoticeStorage,
} from "./notice";

const NOW = new Date("2026-12-19T10:00:00.000Z");

function memoryStorage(): NoticeStorage & { readonly values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe("DPDP notice snapshot and versioning", () => {
  it("pins the version, effective date, content and a verifiable digest", () => {
    const snapshot = createNoticeSnapshot("en", NOW);
    expect(snapshot.noticeVersion).toBe(NOTICE_VERSION);
    expect(snapshot.noticeVersion).toBe(NOTICE_CONTENT.version);
    expect(snapshot.effectiveDate).toBe(NOTICE_CONTENT.effectiveDate);
    expect(snapshot.capturedAtISO).toBe(NOW.toISOString());
    expect(snapshot.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyNoticeSnapshot(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.content)).toBe(true);
  });

  it("is deterministic for the same language and instant and changes when language changes", () => {
    const first = createNoticeSnapshot("en", NOW);
    const second = createNoticeSnapshot("en", NOW);
    const hindi = createNoticeSnapshot("hi", NOW);
    expect(first.digest).toBe(second.digest);
    expect(hindi.digest).not.toBe(first.digest);
    expect(hindi.requestedLanguage).toBe("hi");
    expect(hindi.shownLanguage).toBe("en");
    expect(hindi.translationAvailable).toBe(false);
  });

  it("detects tampered content or a tampered digest", () => {
    const snapshot = createNoticeSnapshot("en", NOW);
    const editedContent = {
      ...snapshot,
      content: { ...snapshot.content, summary: "Edited after the snapshot was taken" },
    };
    expect(verifyNoticeSnapshot(editedContent)).toBe(false);
    expect(verifyNoticeSnapshot({ ...snapshot, digest: "0".repeat(64) })).toBe(false);
    expect(verifyNoticeSnapshot({ ...snapshot, noticeVersion: "dpdp-notice-v2" })).toBe(false);
  });

  it("serializes the full snapshot with version and content", () => {
    const snapshot = createNoticeSnapshot("ta", NOW);
    const parsed = JSON.parse(serializeNoticeSnapshot(snapshot)) as typeof snapshot;
    expect(parsed.noticeVersion).toBe(NOTICE_VERSION);
    expect(parsed.requestedLanguage).toBe("ta");
    expect(parsed.content.summary).toBe(NOTICE_CONTENT.summary);
    expect(verifyNoticeSnapshot(parsed)).toBe(true);
  });
});

describe("Eighth Schedule language options", () => {
  it("offers all 22 scheduled languages with unique codes and native names", () => {
    expect(EIGHTH_SCHEDULE_LANGUAGES).toHaveLength(22);
    expect(new Set(EIGHTH_SCHEDULE_LANGUAGES.map((entry) => entry.code)).size).toBe(22);
    expect(EIGHTH_SCHEDULE_LANGUAGES.map((entry) => entry.englishName)).toEqual(
      expect.arrayContaining([
        "Assamese",
        "Bengali",
        "Bodo",
        "Dogri",
        "Gujarati",
        "Hindi",
        "Kannada",
        "Kashmiri",
        "Konkani",
        "Maithili",
        "Malayalam",
        "Manipuri",
        "Marathi",
        "Nepali",
        "Odia",
        "Punjabi",
        "Sanskrit",
        "Santali",
        "Sindhi",
        "Tamil",
        "Telugu",
        "Urdu",
      ]),
    );
    for (const entry of EIGHTH_SCHEDULE_LANGUAGES) {
      expect(entry.nativeName).not.toBe("");
      expect(entry.bcp47).not.toBe("");
    }
  });

  it("honestly falls back to the English draft until a reviewed translation exists", () => {
    for (const tag of ["hi", "ta", "ar", "bn", "ur"]) {
      const resolution = resolveNoticeLanguage(tag);
      expect(resolution.shownLanguage).toBe("en");
      expect(resolution.copyStatus).toBe("draft_unreviewed");
      expect(resolution.note.toLowerCase()).toContain("english draft");
    }
    const english = resolveNoticeLanguage("en");
    expect(english.copyAvailable).toBe(true);
    expect(english.translationAvailable).toBe(true);
    expect(defaultNoticeLanguage("hi-Latn")).toBe("hi");
    expect(defaultNoticeLanguage("unknown-tag")).toBe("en");
  });
});

describe("notice content completeness", () => {
  it("itemises data categories and purposes with valid purpose ids", () => {
    expect(NOTICE_CONTENT.dataItems.length).toBeGreaterThanOrEqual(7);
    expect(new Set(NOTICE_CONTENT.dataItems.map((item) => item.id)).size).toBe(NOTICE_CONTENT.dataItems.length);
    for (const item of NOTICE_CONTENT.dataItems) {
      expect(item.purposes.length).toBeGreaterThan(0);
      for (const purpose of item.purposes) {
        expect(NOTICE_PURPOSE_IDS).toContain(purpose);
      }
    }
    expect(NOTICE_CONTENT.purposes.map((purpose) => purpose.id)).toEqual([...NOTICE_PURPOSE_IDS]);
  });

  it("lists withdrawal, rights, grievance and DPO contact details", () => {
    const rightIds = NOTICE_CONTENT.rights.map((right) => right.id);
    expect(rightIds).toEqual(
      expect.arrayContaining(["access_copy", "correction", "erasure", "withdraw_consent", "grievance", "nominate"]),
    );
    expect(NOTICE_CONTENT.withdrawal.sameEaseStatement.toLowerCase()).toContain("one tap");
    expect(NOTICE_CONTENT.withdrawal.steps.length).toBeGreaterThanOrEqual(2);
    expect(NOTICE_GRIEVANCE.role).toContain("Data Protection Officer");
    expect(NOTICE_GRIEVANCE.role).toContain("Grievance Officer");
    expect(NOTICE_GRIEVANCE.href).toBe(`mailto:${NOTICE_GRIEVANCE.email}`);
    expect(NOTICE_GRIEVANCE.email).not.toBe("");
    expect(NOTICE_GRIEVANCE.ownerSet).toBe(false);
    expect(NOTICE_GRIEVANCE.responseTargetDays).toBeGreaterThan(0);
    expect(NOTICE_CONTENT.legalReviewNote.toLowerCase()).toContain("not a certification");
  });
});

describe("offline notice", () => {
  it("stores and reads a verified snapshot offline and rejects a tampered saved copy", () => {
    const storage = memoryStorage();
    const snapshot = createNoticeSnapshot("en", NOW);
    storeNoticeSnapshot(snapshot, storage);
    expect(readStoredNoticeSnapshot(storage)).toEqual(snapshot);

    const stored = storage.values.get("vc.notice.snapshot.v1") ?? "";
    const parsed = JSON.parse(stored) as typeof snapshot;
    const tampered = { ...parsed, content: { ...parsed.content, summary: "tampered" } };
    storage.setItem("vc.notice.snapshot.v1", JSON.stringify(tampered));
    expect(readStoredNoticeSnapshot(storage)).toBeUndefined();

    storage.setItem("vc.notice.snapshot.v1", "{not json");
    expect(readStoredNoticeSnapshot(storage)).toBeUndefined();
  });

  it("bundles notice copy without network calls", () => {
    const noticeSource = readFileSync(fileURLToPath(new URL("./notice.ts", import.meta.url)), "utf8");
    const viewSource = readFileSync(fileURLToPath(new URL("./PrivacyNoticeView.tsx", import.meta.url)), "utf8");
    for (const source of [noticeSource, viewSource]) {
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toContain("XMLHttpRequest");
      expect(source).not.toContain("sendBeacon");
      expect(source).not.toContain("WebSocket");
    }
  });
});
