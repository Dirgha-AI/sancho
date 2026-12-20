/**
 * Standalone DPDP notice (SA6).
 *
 * The notice is a bundled, offline value: importing this module performs no
 * network, storage or clock access. A snapshot pins the exact notice version,
 * content and language shown at one instant, and a BLAKE3 digest over the
 * canonical snapshot lets a later export prove the content was not edited.
 *
 * Honesty: the notice text is an engineering draft awaiting legal review, and
 * contact details are owner-set placeholders. This module makes no certification
 * claim. All 22 Eighth Schedule languages are offered as notice language
 * options; until a reviewed translation exists, the UI says plainly that the
 * English draft is shown.
 */

import { blake3 } from "@noble/hashes/blake3.js";
import type { DataClass } from "./retention/retentionPolicy";

export const NOTICE_VERSION = "dpdp-notice-v1" as const;
export const NOTICE_EFFECTIVE_DATE = "2026-12-19" as const;
export const NOTICE_SNAPSHOT_SCHEMA = "notice-snapshot-v1" as const;
export const NOTICE_REVIEW_STATUS = "draft_pending_legal_review" as const;
export const NOTICE_SNAPSHOT_STORAGE_KEY = "vc.notice.snapshot.v1";
export const NOTICE_LANGUAGE_STORAGE_KEY = "vc.notice.language";

export interface EighthScheduleLanguage {
  readonly code: string;
  readonly bcp47: string;
  readonly englishName: string;
  readonly nativeName: string;
}

/** The 22 languages in the Eighth Schedule to the Constitution of India. */
export const EIGHTH_SCHEDULE_LANGUAGES: readonly EighthScheduleLanguage[] = Object.freeze([
  { code: "as", bcp47: "as", englishName: "Assamese", nativeName: "অসমীয়া" },
  { code: "bn", bcp47: "bn", englishName: "Bengali", nativeName: "বাংলা" },
  { code: "brx", bcp47: "brx", englishName: "Bodo", nativeName: "बड़ो" },
  { code: "doi", bcp47: "doi", englishName: "Dogri", nativeName: "डोगरी" },
  { code: "gu", bcp47: "gu", englishName: "Gujarati", nativeName: "ગુજરાતી" },
  { code: "hi", bcp47: "hi", englishName: "Hindi", nativeName: "हिन्दी" },
  { code: "kn", bcp47: "kn", englishName: "Kannada", nativeName: "ಕನ್ನಡ" },
  { code: "ks", bcp47: "ks", englishName: "Kashmiri", nativeName: "कॉशुर" },
  { code: "kok", bcp47: "kok", englishName: "Konkani", nativeName: "कोंकणी" },
  { code: "mai", bcp47: "mai", englishName: "Maithili", nativeName: "मैथिली" },
  { code: "ml", bcp47: "ml", englishName: "Malayalam", nativeName: "മലയാളം" },
  { code: "mni", bcp47: "mni", englishName: "Manipuri", nativeName: "মৈতৈলোন্" },
  { code: "mr", bcp47: "mr", englishName: "Marathi", nativeName: "मराठी" },
  { code: "ne", bcp47: "ne", englishName: "Nepali", nativeName: "नेपाली" },
  { code: "or", bcp47: "or", englishName: "Odia", nativeName: "ଓଡ଼ିଆ" },
  { code: "pa", bcp47: "pa", englishName: "Punjabi", nativeName: "ਪੰਜਾਬੀ" },
  { code: "sa", bcp47: "sa", englishName: "Sanskrit", nativeName: "संस्कृतम्" },
  { code: "sat", bcp47: "sat", englishName: "Santali", nativeName: "ᱥᱟᱱᱛᱟᱲᱤ" },
  { code: "sd", bcp47: "sd", englishName: "Sindhi", nativeName: "سنڌي" },
  { code: "ta", bcp47: "ta", englishName: "Tamil", nativeName: "தமிழ்" },
  { code: "te", bcp47: "te", englishName: "Telugu", nativeName: "తెలుగు" },
  { code: "ur", bcp47: "ur", englishName: "Urdu", nativeName: "اردو" },
] as const);

export const NOTICE_PURPOSE_IDS = [
  "care_delivery",
  "safety_review",
  "cloud_processing",
  "appointments",
  "audit",
  "research_optional",
] as const;
export type NoticePurposeId = (typeof NOTICE_PURPOSE_IDS)[number];

export interface NoticePurpose {
  readonly id: NoticePurposeId;
  readonly title: string;
  readonly description: string;
}

export const NOTICE_PURPOSES: readonly NoticePurpose[] = Object.freeze([
  {
    id: "care_delivery",
    title: "Your care",
    description: "Prepare a plain-language summary of your concern for a clinician to review and act on.",
  },
  {
    id: "safety_review",
    title: "Safety checks",
    description: "Run deterministic red-flag checks and keep a link from each brief fact to the answer it came from.",
  },
  {
    id: "cloud_processing",
    title: "Clinic computer processing",
    description: "Send the case to a configured clinic provider only after you allow cloud processing.",
  },
  {
    id: "appointments",
    title: "Appointments and reminders",
    description: "Keep appointments, medicine reminders and adherence marks you choose to record.",
  },
  {
    id: "audit",
    title: "Signed records and audit",
    description: "Issue signed approval receipts and a tamper-evident audit trail for clinician decisions.",
  },
  {
    id: "research_optional",
    title: "Optional research",
    description: "Prepare a de-identified research snapshot only if you separately switch research consent on.",
  },
] as const);

export type NoticeBasis = "consent" | "care_contract" | "legal_obligation";

export interface NoticeDataItem {
  readonly id: string;
  readonly label: string;
  readonly purposes: readonly NoticePurposeId[];
  readonly basis: NoticeBasis;
  readonly retentionClass?: DataClass;
}

export const NOTICE_DATA_ITEMS: readonly NoticeDataItem[] = Object.freeze([
  {
    id: "microphone_audio",
    label: "Voice recordings, only when you allow the microphone",
    purposes: ["care_delivery", "cloud_processing"],
    basis: "consent",
    retentionClass: "audio",
  },
  {
    id: "camera_photos",
    label: "Medicine strip or slip photos, only when you allow the camera",
    purposes: ["care_delivery", "cloud_processing"],
    basis: "consent",
  },
  {
    id: "typed_chat_intake",
    label: "Typed or spoken answers, chat messages and clinician brief facts",
    purposes: ["care_delivery", "safety_review", "cloud_processing"],
    basis: "care_contract",
    retentionClass: "intake_text",
  },
  {
    id: "transcript",
    label: "Transcripts of your voice answers",
    purposes: ["care_delivery", "safety_review", "cloud_processing"],
    basis: "consent",
    retentionClass: "transcript",
  },
  {
    id: "evidence_map",
    label: "Links from each brief fact to its source audio or text",
    purposes: ["safety_review"],
    basis: "care_contract",
    retentionClass: "evidence_map",
  },
  {
    id: "appointments_reminders",
    label: "Appointments, medicine reminders and adherence marks",
    purposes: ["appointments"],
    basis: "consent",
  },
  {
    id: "receipts_audit",
    label: "Signed approval receipts and audit events",
    purposes: ["audit"],
    basis: "legal_obligation",
    retentionClass: "receipt",
  },
  {
    id: "device_preferences",
    label: "Language, text-size, sound and theme choices stored on this device",
    purposes: ["care_delivery"],
    basis: "consent",
  },
  {
    id: "research_snapshot",
    label: "Research snapshot and brief, only when separate research consent is on",
    purposes: ["research_optional"],
    basis: "consent",
  },
] as const);

export interface NoticeRight {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly where: string;
}

export const NOTICE_RIGHTS: readonly NoticeRight[] = Object.freeze([
  {
    id: "access_copy",
    title: "See and copy your information",
    description: "Download the cases, recordings and permission history kept on this device.",
    where: "Settings → Export my data",
  },
  {
    id: "correction",
    title: "Ask for a correction",
    description: "Ask a clinician to correct a fact in your brief, or edit your own saved note where the app allows it.",
    where: "Your clinician or the grievance contact below",
  },
  {
    id: "erasure",
    title: "Erase your information",
    description: "Delete all data on this device, or ask the clinic to delete a stored case under its retention and deletion process.",
    where: "Settings → Delete all data",
  },
  {
    id: "withdraw_consent",
    title: "Withdraw a permission at any time",
    description: "Turn a permission off in one tap, the same effort it took to turn it on. Withdrawal does not undo processing already done.",
    where: "Permissions (below)",
  },
  {
    id: "grievance",
    title: "Complain and get a response",
    description: "Contact the Data Protection Officer and Grievance Officer. The response target is an owner/legal item to confirm before go-live.",
    where: "Grievance contact below",
  },
  {
    id: "nominate",
    title: "Nominate someone to act for you",
    description: "You may ask the clinic to record a nominee who can exercise your rights if you die or cannot decide. The intake process for this is an owner item.",
    where: "Grievance contact below",
  },
] as const);

export interface NoticeGrievanceContact {
  readonly role: string;
  readonly name: string;
  readonly email: string;
  readonly href: string;
  readonly responseTargetDays: number;
  readonly ownerSet: false;
  readonly note: string;
}

export const NOTICE_GRIEVANCE: NoticeGrievanceContact = Object.freeze({
  role: "Data Protection Officer (DPO) and Grievance Officer",
  name: "[OWNER-SET: registered DPO name]",
  email: "privacy@sancho.example",
  href: "mailto:privacy@sancho.example",
  responseTargetDays: 30,
  ownerSet: false,
  note: "Placeholder contact for the owner to replace with the registered DPO and grievance contact before go-live.",
});

export interface NoticeContent {
  readonly version: string;
  readonly effectiveDate: string;
  readonly reviewStatus: typeof NOTICE_REVIEW_STATUS;
  readonly summary: string;
  readonly purposes: readonly NoticePurpose[];
  readonly dataItems: readonly NoticeDataItem[];
  readonly rights: readonly NoticeRight[];
  readonly withdrawal: {
    readonly title: string;
    readonly description: string;
    readonly steps: readonly string[];
    readonly sameEaseStatement: string;
  };
  readonly grievance: NoticeGrievanceContact;
  readonly children: string;
  readonly breach: string;
  readonly legalReviewNote: string;
}

const NOTICE_CONTENT_RAW: NoticeContent = {
  version: NOTICE_VERSION,
  effectiveDate: NOTICE_EFFECTIVE_DATE,
  reviewStatus: NOTICE_REVIEW_STATUS,
  summary:
    "This notice explains what Sancho collects, why it is used, how long it is kept, and how you can withdraw a permission, exercise your rights or complain. Sancho is a triage assistant, not a doctor; it never diagnoses and never prescribes.",
  purposes: NOTICE_PURPOSES,
  dataItems: NOTICE_DATA_ITEMS,
  rights: NOTICE_RIGHTS,
  withdrawal: {
    title: "Withdrawing a permission",
    description:
      "Each permission is your separate choice. You can turn it off from the Permissions screen or from this notice without contacting anyone.",
    steps: [
      "Open Permissions (or the Withdraw permission section below).",
      "Tap Turn off next to the permission you no longer want.",
      "The app records the withdrawal with the time, language and notice version. Cloud processing stops for future requests.",
    ],
    sameEaseStatement: "Turning a permission off takes the same one tap as turning it on.",
  },
  grievance: NOTICE_GRIEVANCE,
  children:
    "If the patient is a child or a person who cannot decide for themselves, a parent, guardian or legally authorised person should give consent. Verifiable guardian consent and the minor-to-adult handover are subject to owner/legal review.",
  breach:
    "If a personal-data breach affects you, the clinic will tell you and the Data Protection Board as required by applicable law. The breach response steps are in the clinic runbook.",
  legalReviewNote:
    "Engineering draft for legal review. Not legal advice and not a certification. The legal-review checklist is an owner item.",
};

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

export const NOTICE_CONTENT: NoticeContent = deepFreeze(NOTICE_CONTENT_RAW);

export interface NoticeLanguageResolution {
  readonly requestedLanguage: string;
  readonly requestedLanguageName: string;
  readonly shownLanguage: "en";
  readonly copyAvailable: boolean;
  readonly translationAvailable: boolean;
  readonly copyStatus: "draft_unreviewed";
  readonly note: string;
}

/** Finds an Eighth Schedule option by code or BCP-47 tag; unknown tags fall back to English metadata. */
export function findNoticeLanguage(tag: string): EighthScheduleLanguage | undefined {
  const normalised = tag.trim().toLowerCase();
  return EIGHTH_SCHEDULE_LANGUAGES.find(
    (entry) => entry.bcp47 === normalised || entry.code === normalised || entry.bcp47 === normalised.split("-")[0],
  );
}

/**
 * Resolves the notice language. Every Eighth Schedule option is offered, but
 * only the English engineering draft exists today; other options honestly say
 * that the English draft is shown until a reviewed translation is supplied.
 */
export function resolveNoticeLanguage(tag: string): NoticeLanguageResolution {
  const entry = findNoticeLanguage(tag);
  const requestedLanguage = entry?.bcp47 ?? "en";
  const requestedLanguageName = entry?.englishName ?? "English";
  const copyAvailable = requestedLanguage === "en";
  return {
    requestedLanguage,
    requestedLanguageName,
    shownLanguage: "en",
    copyAvailable,
    translationAvailable: copyAvailable,
    copyStatus: "draft_unreviewed",
    note: copyAvailable
      ? "English draft for legal review. Legal and native-language review are owner items."
      : `A reviewed ${requestedLanguageName} translation is not available yet, so the English draft is shown. Translation review is an owner item.`,
  };
}

export interface NoticeSnapshot {
  readonly schemaVersion: typeof NOTICE_SNAPSHOT_SCHEMA;
  readonly noticeVersion: string;
  readonly effectiveDate: string;
  readonly capturedAtISO: string;
  readonly requestedLanguage: string;
  readonly requestedLanguageName: string;
  readonly shownLanguage: "en";
  readonly translationAvailable: boolean;
  readonly copyStatus: "draft_unreviewed";
  readonly content: NoticeContent;
  readonly digest: string;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJson(entryValue)}`).join(",")}}`;
}

function snapshotDigest(snapshot: Omit<NoticeSnapshot, "digest">): string {
  const bytes = new TextEncoder().encode(canonicalJson(snapshot));
  return Array.from(blake3(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Builds an immutable snapshot of the exact notice version, content and
 * language shown at `now`. The snapshot is pure and needs no network.
 */
export function createNoticeSnapshot(requestedLanguage: string, now: Date = new Date()): NoticeSnapshot {
  const resolution = resolveNoticeLanguage(requestedLanguage);
  const body: Omit<NoticeSnapshot, "digest"> = {
    schemaVersion: NOTICE_SNAPSHOT_SCHEMA,
    noticeVersion: NOTICE_CONTENT.version,
    effectiveDate: NOTICE_CONTENT.effectiveDate,
    capturedAtISO: now.toISOString(),
    requestedLanguage: resolution.requestedLanguage,
    requestedLanguageName: resolution.requestedLanguageName,
    shownLanguage: resolution.shownLanguage,
    translationAvailable: resolution.translationAvailable,
    copyStatus: resolution.copyStatus,
    content: NOTICE_CONTENT,
  };
  return deepFreeze({ ...body, digest: snapshotDigest(body) });
}

/** Recomputes the canonical digest and checks it against the stored value. */
export function verifyNoticeSnapshot(snapshot: NoticeSnapshot): boolean {
  if (snapshot === null || typeof snapshot !== "object") return false;
  if (typeof snapshot.digest !== "string" || snapshot.digest.length !== 64) return false;
  if (snapshot.schemaVersion !== NOTICE_SNAPSHOT_SCHEMA) return false;
  if (snapshot.noticeVersion !== snapshot.content?.version) return false;
  const { digest, ...body } = snapshot;
  return snapshotDigest(body) === digest;
}

export function serializeNoticeSnapshot(snapshot: NoticeSnapshot): string {
  return JSON.stringify(snapshot, null, 2);
}

function isStoredSnapshot(value: unknown): value is NoticeSnapshot {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<NoticeSnapshot>;
  return (
    candidate.schemaVersion === NOTICE_SNAPSHOT_SCHEMA &&
    typeof candidate.noticeVersion === "string" &&
    typeof candidate.capturedAtISO === "string" &&
    typeof candidate.digest === "string" &&
    candidate.content !== undefined &&
    typeof candidate.content === "object"
  );
}

export interface NoticeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Saves the latest snapshot on this device; storage errors are ignored. */
export function storeNoticeSnapshot(snapshot: NoticeSnapshot, storage?: NoticeStorage): void {
  if (storage === undefined) return;
  try {
    storage.setItem(NOTICE_SNAPSHOT_STORAGE_KEY, serializeNoticeSnapshot(snapshot));
  } catch {
    // Private browsing or full storage must not block reading the bundled notice.
  }
}

/** Reads a saved snapshot only when its digest still verifies; otherwise undefined. */
export function readStoredNoticeSnapshot(storage?: NoticeStorage): NoticeSnapshot | undefined {
  if (storage === undefined) return undefined;
  try {
    const raw = storage.getItem(NOTICE_SNAPSHOT_STORAGE_KEY);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!isStoredSnapshot(parsed)) return undefined;
    return verifyNoticeSnapshot(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function defaultNoticeLanguage(activeLanguage: string): string {
  return findNoticeLanguage(activeLanguage)?.bcp47 ?? "en";
}
