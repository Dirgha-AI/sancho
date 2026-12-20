import { AuditEvent, type CaseRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { DEMO_CASE } from "../screens/ClinicianQueue";
import { DEMO_CLINICIAN_ID } from "./routes";
import {
  OFFLINE_SNAPSHOT_KEY,
  SECTION_KINDS,
  SOAP_SECTIONS,
  SOAP_TEMPLATES,
  addSectionEntry,
  appendAudit,
  bookScheduleSlot,
  buildHandoffSummary,
  buildOfflineSnapshot,
  buildWorkflowFixture,
  cancelApproval,
  createSoapNote,
  handoffQueueItem,
  initialTwoStepApproval,
  makeEvidenceLink,
  offlineSnapshotFromInboxCases,
  readOfflineSnapshot,
  redactWorkflowText,
  requestApproval,
  reviewFact,
  roleInbox,
  saveOfflineSnapshot,
  saveSoapNote,
  secondSignApproval,
  slotsOverlap,
  soapNoteIsEmpty,
  updateSoapSection,
  validateScheduleSlot,
  type AuditContext,
  type SnapshotStorage,
  type WorkflowQueueItem,
} from "./workflow";

const CASE_ID = DEMO_CASE.id;
const ACTOR_A = DEMO_CLINICIAN_ID;
const ACTOR_B = "00000000-0000-4000-8000-000000000008";
const NOW = "2026-12-19T10:00:00.000Z";

function idFactory(prefix = "60000000-0000-4000-8000-"): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}${String(counter).padStart(12, "0")}`;
  };
}

function context(overrides: Partial<AuditContext> = {}): AuditContext {
  return {
    caseId: CASE_ID,
    actorId: ACTOR_A,
    nowISO: NOW,
    newAuditId: idFactory(),
    ...overrides,
  };
}

function memoryStorage(): SnapshotStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function twoFactCase(): CaseRecord {
  const second = {
    ...DEMO_CASE.facts[0]!,
    id: "20000000-0000-4000-8000-000000000002",
    key: "duration",
    value: "Two days",
    originalText: "Two days",
    evidenceRef: {
      answerId: "30000000-0000-4000-8000-000000000002",
      sourceMessageId: "msg-synthetic-2",
      span: { start: 6, end: 14, text: "Two days" },
    },
  };
  return { ...DEMO_CASE, transcriptOriginal: "Cough Two days", facts: [...DEMO_CASE.facts, second] };
}

describe("per-fact review", () => {
  it("edits and rejects individual facts, preserves original evidence, and writes audit entries", () => {
    const record = twoFactCase();
    const firstId = record.facts[0]!.id;
    const secondId = record.facts[1]!.id;
    const edited = reviewFact(record, secondId, { kind: "edit", value: "Three days" }, { clinicianId: ACTOR_A, now: NOW }, idFactory());
    expect(edited.record.facts[0]!.reviewStatus).toBe("drafted");
    expect(edited.record.facts[1]!.reviewStatus).toBe("edited");
    expect(edited.record.facts[1]!.clinicianValue).toBe("Three days");
    expect(edited.record.facts[1]!.value).toBe("Two days");
    expect(edited.record.facts[1]!.originalText).toBe("Two days");
    expect(edited.record.facts[1]!.evidenceRef?.sourceMessageId).toBe("msg-synthetic-2");
    expect(edited.event.action).toBe("fact_edited");
    expect(() => AuditEvent.parse(edited.event)).not.toThrow();

    const rejected = reviewFact(edited.record, firstId, { kind: "reject" }, { clinicianId: ACTOR_A, now: NOW }, idFactory());
    expect(rejected.record.facts[0]!.reviewStatus).toBe("rejected");
    expect(rejected.record.facts[0]!.confirmed).toBe(false);
    expect(rejected.record.facts[1]!.reviewStatus).toBe("edited");
    expect(rejected.event.action).toBe("fact_rejected");
    expect(rejected.record.auditEvents.map((event) => event.action)).toEqual(["fact_edited", "fact_rejected"]);
  });

  it("rejects an unknown fact id without mutating the record", () => {
    expect(() =>
      reviewFact(DEMO_CASE, "20000000-0000-4000-8000-0000000000ff", { kind: "confirm" }, { clinicianId: ACTOR_A, now: NOW }, idFactory()),
    ).toThrow("fact not found");
  });
});

describe("SOAP note templates", () => {
  it("starts blank, applies each template, edits sections, and saves an audit event", () => {
    expect(soapNoteIsEmpty(createSoapNote("blank"))).toBe(true);
    expect(SOAP_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    const respiratory = createSoapNote("respiratory");
    expect(soapNoteIsEmpty(respiratory)).toBe(false);
    expect(SOAP_SECTIONS.every((section) => typeof respiratory[section] === "string")).toBe(true);
    const updated = updateSoapSection(respiratory, "plan", "Review in two days.");
    expect(updated.plan).toBe("Review in two days.");
    expect(respiratory.plan).not.toBe("Review in two days.");
    const saved = saveSoapNote(DEMO_CASE, updated, context());
    expect(saved.audit.action).toBe("soap_note_updated");
    expect(saved.audit.metadata).toEqual({ filled_sections: 4 });
    expect(() => AuditEvent.parse(saved.audit)).not.toThrow();
    expect(saved.record.auditEvents).toHaveLength(DEMO_CASE.auditEvents.length + 1);
  });

  it("falls back to the blank template for an unknown id", () => {
    expect(createSoapNote("missing-template")).toEqual(createSoapNote("blank"));
  });
});

describe("orders, labs and meds sections with linked evidence", () => {
  it("adds entries to all three sections with quote/ref evidence and audit entries", () => {
    let entries: readonly import("./workflow").SectionEntry[] = [];
    const ids = idFactory();
    const ctx = context({ newAuditId: ids });
    const added = SECTION_KINDS.map((section) => {
      const result = addSectionEntry(
        entries,
        { section, label: `Synthetic ${section} item`, quote: "Cough", ref: `msg-${section}` },
        ctx,
      );
      entries = result.entries;
      return result;
    });
    expect(entries).toHaveLength(3);
    expect(added.map((result) => result.entry.section)).toEqual(["orders", "labs", "meds"]);
    for (const result of added) {
      expect(result.entry.evidence).toEqual({ quote: "Cough", ref: `msg-${result.entry.section}` });
      expect(result.audit.action).toBe("section_item_added");
      expect(result.audit.metadata).toMatchObject({ has_evidence: true });
      expect(() => AuditEvent.parse(result.audit)).not.toThrow();
    }
    expect(added[0]!.audit.metadata).toEqual({
      section_labs: false,
      section_meds: false,
      section_orders: true,
      has_evidence: true,
    });
  });

  it("validates evidence quotes and section labels", () => {
    expect(() => makeEvidenceLink("   ")).toThrow("evidence quote required");
    expect(() => addSectionEntry([], { section: "labs", label: "  " }, context())).toThrow("section label required");
    const noEvidence = addSectionEntry([], { section: "orders", label: "Synthetic order" }, context());
    expect(noEvidence.entry.evidence).toBeUndefined();
    expect(noEvidence.audit.metadata).toMatchObject({ has_evidence: false });
  });
});

describe("scheduling simple slot", () => {
  it("validates dates, times, opening hours and ranges", () => {
    expect(validateScheduleSlot({ date: "2026-12-20", start: "09:00", end: "09:30" })).toEqual({ ok: true });
    expect(validateScheduleSlot({ date: "2026-02-30", start: "09:00", end: "09:30" })).toEqual({ ok: false, reason: "invalid_date" });
    expect(validateScheduleSlot({ date: "2026-12-20", start: "25:00", end: "09:30" })).toEqual({ ok: false, reason: "invalid_time" });
    expect(validateScheduleSlot({ date: "2026-12-20", start: "07:30", end: "08:30" })).toEqual({ ok: false, reason: "outside_hours" });
    expect(validateScheduleSlot({ date: "2026-12-20", start: "10:00", end: "10:00" })).toEqual({ ok: false, reason: "bad_range" });
  });

  it("books a free slot and refuses overlaps with an audit-safe conflict result", () => {
    const first = bookScheduleSlot([], { date: "2026-12-20", start: "09:00", end: "09:30" }, context());
    expect(first.booked).toBe(true);
    if (!first.booked) throw new Error("expected booking");
    expect(first.audit.action).toBe("schedule_booked");
    expect(first.audit.metadata).toEqual({ duration_minutes: 30 });
    expect(() => AuditEvent.parse(first.audit)).not.toThrow();
    const conflict = bookScheduleSlot([first.slot], { date: "2026-12-20", start: "09:15", end: "09:45" }, context());
    expect(conflict.booked).toBe(false);
    if (conflict.booked) throw new Error("expected conflict");
    expect(conflict.reason).toBe("conflict");
    expect(conflict.conflictWith).toEqual(first.slot);
    const adjacent = bookScheduleSlot([first.slot], { date: "2026-12-20", start: "09:30", end: "10:00" }, context());
    expect(adjacent.booked).toBe(true);
    expect(slotsOverlap({ date: "2026-12-20", start: "09:00", end: "09:30" }, { date: "2026-12-21", start: "09:00", end: "09:30" })).toBe(false);
  });
});

describe("two-step approval", () => {
  it("requires request then a second, different, signed clinician", () => {
    const start = initialTwoStepApproval(CASE_ID);
    const early = secondSignApproval(start, context({ actorId: ACTOR_B }));
    expect(early.refused).toBe("not_requested");
    expect(early.state.status).toBe("draft");
    expect(early.audit.action).toBe("approval_refused");
    expect(early.audit.metadata).toEqual({ not_requested: true });

    const requested = requestApproval(start, context({ actorId: ACTOR_A }));
    expect(requested.refused).toBeUndefined();
    expect(requested.state.status).toBe("awaiting_second");
    expect(requested.state.requestedBy).toBe(ACTOR_A);
    expect(requested.audit.action).toBe("approval_requested");
    expect(() => AuditEvent.parse(requested.audit)).not.toThrow();

    // Unsigned refused: empty/whitespace signer can never approve.
    for (const blank of ["", "   "]) {
      const unsigned = secondSignApproval(requested.state, context({ actorId: blank }));
      expect(unsigned.refused).toBe("unsigned");
      expect(unsigned.state.status).toBe("awaiting_second");
      expect(unsigned.state.secondSignedBy).toBeUndefined();
      expect(unsigned.audit.action).toBe("approval_refused");
      expect(unsigned.audit.metadata).toEqual({ unsigned: true });
      expect(() => AuditEvent.parse(unsigned.audit)).not.toThrow();
    }

    const sameSigner = secondSignApproval(requested.state, context({ actorId: ACTOR_A }));
    expect(sameSigner.refused).toBe("same_signer");
    expect(sameSigner.state.status).toBe("awaiting_second");
    expect(sameSigner.audit.metadata).toEqual({ same_signer: true });

    const approved = secondSignApproval(requested.state, context({ actorId: ACTOR_B }));
    expect(approved.refused).toBeUndefined();
    expect(approved.state.status).toBe("approved");
    expect(approved.state.secondSignedBy).toBe(ACTOR_B);
    expect(approved.audit.action).toBe("approval_second_signed");
    expect(approved.audit.metadata).toEqual({ two_step: true });
    expect(() => AuditEvent.parse(approved.audit)).not.toThrow();
  });

  it("refuses unsigned request, supports cancel, and refuses cancelling an approved approval", () => {
    const start = initialTwoStepApproval(CASE_ID);
    const unsignedRequest = requestApproval(start, context({ actorId: " " }));
    expect(unsignedRequest.refused).toBe("unsigned");
    expect(unsignedRequest.state.status).toBe("draft");

    const requested = requestApproval(start, context({ actorId: ACTOR_A }));
    const cancelled = cancelApproval(requested.state, context({ actorId: ACTOR_B }));
    expect(cancelled.refused).toBeUndefined();
    expect(cancelled.state.status).toBe("cancelled");
    expect(cancelled.state.cancelledBy).toBe(ACTOR_B);
    expect(cancelled.audit.action).toBe("approval_cancelled");
    expect(() => AuditEvent.parse(cancelled.audit)).not.toThrow();

    const approved = secondSignApproval(requested.state, context({ actorId: ACTOR_B }));
    const lateCancel = cancelApproval(approved.state, context({ actorId: ACTOR_A }));
    expect(lateCancel.refused).toBe("already_approved");
    expect(lateCancel.state.status).toBe("approved");
    expect(lateCancel.audit.metadata).toEqual({ already_approved: true });
  });

  it("appends workflow audit events to the case record", () => {
    const event = requestApproval(initialTwoStepApproval(CASE_ID), context()).audit;
    const record = appendAudit(DEMO_CASE, event);
    expect(record.auditEvents.at(-1)).toEqual(event);
  });
});

describe("queue handoff and role inbox", () => {
  const items: WorkflowQueueItem[] = [
    { id: "q-routine", caseId: "10000000-0000-4000-8000-0000000000a1", role: "clinician", status: "waiting", redFlagState: "not_screened", createdAtISO: "2026-12-19T08:00:00.000Z", languageTag: "en" },
    { id: "q-emergency", caseId: "10000000-0000-4000-8000-0000000000a2", role: "clinician", status: "waiting", redFlagState: "triggered", createdAtISO: "2026-12-19T09:30:00.000Z", languageTag: "hi" },
    { id: "q-unclear", caseId: "10000000-0000-4000-8000-0000000000a3", role: "clinician", status: "waiting", redFlagState: "unclear", createdAtISO: "2026-12-19T08:30:00.000Z", languageTag: "en" },
    { id: "q-supervisor", caseId: "10000000-0000-4000-8000-0000000000a4", role: "supervisor", status: "handed_off", redFlagState: "unclear", createdAtISO: "2026-12-19T07:00:00.000Z", languageTag: "en" },
  ];

  it("filters role inboxes and orders triage priority then oldest first", () => {
    expect(roleInbox(items, "clinician").map((item) => item.id)).toEqual(["q-emergency", "q-unclear", "q-routine"]);
    expect(roleInbox(items, "supervisor").map((item) => item.id)).toEqual(["q-supervisor"]);
    expect(roleInbox(items, "supervisor")).toHaveLength(1);
    expect(roleInbox(items, "clinician")).not.toContainEqual(items[3]);
  });

  it("hands a queue item to another role with an audit entry", () => {
    const emergency = items.find((item) => item.id === "q-emergency")!;
    const handed = handoffQueueItem(emergency, "supervisor", ACTOR_A, NOW, idFactory());
    expect(handed.item.role).toBe("supervisor");
    expect(handed.item.status).toBe("handed_off");
    expect(handed.audit.action).toBe("queue_handoff");
    expect(handed.audit.metadata).toEqual({ to_supervisor: true });
    expect(() => AuditEvent.parse(handed.audit)).not.toThrow();
    const nextQueue = items.map((item) => (item.id === handed.item.id ? handed.item : item));
    expect(roleInbox(nextQueue, "supervisor").map((item) => item.id)).toEqual(["q-emergency", "q-supervisor"]);
    expect(roleInbox(nextQueue, "clinician").map((item) => item.id)).toEqual(["q-unclear", "q-routine"]);
  });
});

describe("PHI redaction", () => {
  it("redacts structured identifiers in handoff summaries and never claims full de-identification", () => {
    const rawPhone = "+91 98765 43210";
    const rawEmail = "synthetic.patient@example.test";
    const rawAadhaar = "1234 5678 9012";
    const rawPan = "ABCDE1234F";
    const summary = buildHandoffSummary({
      caseId: CASE_ID,
      transcript: `Call ${rawPhone} or ${rawEmail}; Aadhaar ${rawAadhaar}; PAN ${rawPan}.`,
      note: updateSoapSection(createSoapNote("blank"), "subjective", "Synthetic cough for two days."),
      evidence: [makeEvidenceLink("Cough", "msg-synthetic-1")],
    });
    expect(summary.summary).toContain("[PHONE]");
    expect(summary.summary).toContain("[EMAIL]");
    expect(summary.summary).toContain("[AADHAAR]");
    expect(summary.summary).toContain("[PAN]");
    for (const raw of [rawPhone, rawEmail, rawAadhaar, rawPan]) expect(summary.summary).not.toContain(raw);
    expect(summary.findings.map((finding) => finding.rule).sort()).toEqual(["aadhaar", "email", "pan", "phone"]);
    expect(summary.packReview).toBe("machine_draft");
    expect(redactWorkflowText("phone 9876543210").text).toBe("phone [PHONE]");
  });

  it("keeps transcript out of offline snapshots and redacts free-text notes", () => {
    const snapshot = buildOfflineSnapshot(
      [
        {
          id: "q-1",
          caseId: CASE_ID,
          role: "clinician",
          status: "waiting",
          redFlagState: "unclear",
          createdAtISO: NOW,
          languageTag: "en",
          handoffNote: "Call +91 98765 43210 about synthetic cough",
        },
      ],
      NOW,
    );
    expect(snapshot.items[0]!.summary).toBe("Call [PHONE] about synthetic cough");
    expect(snapshot.items[0]!.summary).not.toContain("98765");
    expect(JSON.stringify(snapshot)).not.toContain("Cough");

    const fromCases = offlineSnapshotFromInboxCases(
      [{ id: "case-1", redFlagState: "triggered", clinicianStatus: "needs_review", createdAtISO: NOW, languageTag: "hi" }],
      NOW,
    );
    expect(fromCases.items).toEqual([
      { id: "case-1", caseId: "case-1", role: "clinician", status: "waiting", redFlagState: "triggered", createdAtISO: NOW, languageTag: "hi", summary: "" },
    ]);
    expect(JSON.stringify(fromCases)).not.toContain("transcript");
  });

  it("saves, reads and validates the offline snapshot storage round-trip", () => {
    const storage = memoryStorage();
    const fixture = buildWorkflowFixture(3, NOW);
    const saved = saveOfflineSnapshot(storage, fixture, NOW);
    expect(storage.map.has(OFFLINE_SNAPSHOT_KEY)).toBe(true);
    expect(readOfflineSnapshot(storage)).toEqual(saved);
    expect(readOfflineSnapshot(memoryStorage())).toBeNull();
    storage.setItem(OFFLINE_SNAPSHOT_KEY, "{not-json");
    expect(readOfflineSnapshot(storage)).toBeNull();
    storage.setItem(OFFLINE_SNAPSHOT_KEY, JSON.stringify({ version: 2, savedAtISO: NOW, items: [] }));
    expect(readOfflineSnapshot(storage)).toBeNull();
    storage.setItem(OFFLINE_SNAPSHOT_KEY, JSON.stringify({ version: 1, savedAtISO: NOW, items: [{ id: 1 }] }));
    expect(readOfflineSnapshot(storage)).toBeNull();
    const throwing: SnapshotStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => undefined,
    };
    expect(readOfflineSnapshot(throwing)).toBeNull();
  });
});

describe("queue fixture performance", () => {
  it("filters and sorts a large fixture inside the queue budget", () => {
    const fixture = buildWorkflowFixture(2000, NOW);
    expect(fixture).toHaveLength(2000);
    const started = performance.now();
    const clinicianInbox = roleInbox(fixture, "clinician");
    const elapsed = performance.now() - started;
    expect(clinicianInbox).toHaveLength(2000);
    expect(elapsed).toBeLessThan(500);
    expect(clinicianInbox[0]!.redFlagState).toBe("triggered");
  });
});
