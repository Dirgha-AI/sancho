import { describe, expect, it } from "vitest";
import {
  MemoryDisputeStore,
  deriveReaskItems,
  fileDispute,
  openDisputeCounts,
  projectFactWithDisputes,
  type DisputeFactLike,
} from "./disputeStore";

const FACT: DisputeFactLike = { id: "fact-1", originalText: "I stopped the tablet last week because of a cough." };
const AT = "2026-12-13T10:00:00.000Z";

function filed(reasonText?: string) {
  const store = new MemoryDisputeStore();
  const record = fileDispute(store, {
    caseId: "case-1",
    factId: "fact-1",
    byRole: "clinician",
    ...(reasonText !== undefined ? { reasonText } : {}),
    atISO: AT,
  });
  return { store, record };
}

describe("dispute store lifecycle", () => {
  it("appends an open dispute with a generated id; unsent disputes are patient-invisible", () => {
    const { store, record } = filed();
    expect(record).toMatchObject({ caseId: "case-1", factId: "fact-1", byRole: "clinician", status: "open", atISO: AT });
    expect(record.id).not.toBe("");
    expect(store.listByCase("case-1")).toHaveLength(1);
    // Not sent yet: patient-tier derivation sees nothing.
    expect(deriveReaskItems(store.listByCase("case-1"), [FACT])).toEqual([]);
  });

  it("overlay marks disputed_pending_reask without mutating the fact's original words", () => {
    const { store } = filed();
    const before = { ...FACT };
    const disputes = store.listByCase("case-1");
    const projection = projectFactWithDisputes(FACT, disputes);
    expect(projection.disputeStatus).toBe("disputed_pending_reask");
    expect(projection.originalWords).toBe("I stopped the tablet last week because of a cough.");
    expect(projection.currentWords).toBe(projection.originalWords);
    expect(projection.version).toBe(1);
    // Input fact object untouched (deep-equal to its pre-call copy).
    expect(FACT).toEqual(before);
  });

  it("sendReask transitions open -> reask_sent and only then becomes patient-visible", () => {
    const { store, record } = filed("Did you stop the tablet last Tuesday?");
    const sent = store.sendReask(record.id);
    expect(sent.status).toBe("reask_sent");
    const items = deriveReaskItems(store.listByCase("case-1"), [FACT]);
    // Stored clinician question quoted verbatim.
    expect(items).toEqual([
      { disputeId: record.id, factId: "fact-1", questionText: "Did you stop the tablet last Tuesday?", status: "reask_sent" },
    ]);
    const projection = projectFactWithDisputes(FACT, store.listByCase("case-1"));
    expect(projection.disputeStatus).toBe("reask_sent");
    expect(() => store.sendReask(record.id)).toThrow();
  });

  it("template question uses the fact's verbatim words when no reasonText was stored", () => {
    const { store, record } = filed();
    store.sendReask(record.id);
    const items = deriveReaskItems(store.listByCase("case-1"), [FACT]);
    expect(items[0]?.questionText).toBe(`Is this still correct: ${FACT.originalText}?`);
  });

  it("confirmed answer resolves, bumps version, and preserves original words in history", () => {
    const { store, record } = filed();
    store.sendReask(record.id);
    const resolved = store.recordPatientAnswer(record.id, { kind: "confirmed", atISO: "2026-12-13T11:00:00.000Z" });
    expect(resolved.status).toBe("resolved");
    expect(deriveReaskItems(store.listByCase("case-1"), [FACT])).toEqual([]);
    const projection = projectFactWithDisputes(FACT, store.listByCase("case-1"));
    expect(projection.disputeStatus).toBe("confirmed_by_patient");
    expect(projection.version).toBe(2);
    expect(projection.originalWords).toBe(FACT.originalText);
    expect(projection.currentWords).toBe(FACT.originalText);
    expect(projection.history[0]).toEqual({ version: 1, words: FACT.originalText, status: "none" });
  });

  it("corrected answer keeps original words as version 1 and corrected words as version 2", () => {
    const { store, record } = filed();
    store.sendReask(record.id);
    store.recordPatientAnswer(record.id, {
      kind: "corrected",
      words: "I stopped the tablet yesterday because of a cough.",
      atISO: "2026-12-13T11:00:00.000Z",
    });
    const projection = projectFactWithDisputes(FACT, store.listByCase("case-1"));
    expect(projection.disputeStatus).toBe("corrected");
    expect(projection.version).toBe(2);
    expect(projection.originalWords).toBe("I stopped the tablet last week because of a cough.");
    expect(projection.currentWords).toBe("I stopped the tablet yesterday because of a cough.");
    expect(projection.history).toEqual([
      { version: 1, words: "I stopped the tablet last week because of a cough.", status: "none" },
      { version: 2, words: "I stopped the tablet yesterday because of a cough.", status: "corrected" },
    ]);
    expect(FACT.originalText).toBe("I stopped the tablet last week because of a cough.");
  });

  it("guards: answering before send throws; corrected without words throws", () => {
    const { store, record } = filed();
    expect(() => store.recordPatientAnswer(record.id, { kind: "confirmed", atISO: AT })).toThrow();
    store.sendReask(record.id);
    expect(() => store.recordPatientAnswer(record.id, { kind: "corrected", atISO: AT })).toThrow();
    expect(store.get(record.id)?.status).toBe("reask_sent");
  });

  it("openDisputeCounts counts only open disputes per case", () => {
    const store = new MemoryDisputeStore();
    const a = fileDispute(store, { caseId: "case-1", factId: "f1", byRole: "clinician", atISO: AT });
    fileDispute(store, { caseId: "case-1", factId: "f2", byRole: "clinician", atISO: AT });
    fileDispute(store, { caseId: "case-2", factId: "f3", byRole: "clinician", atISO: AT });
    store.sendReask(a.id);
    expect(openDisputeCounts(store.listByCase("case-1"))).toEqual({ "case-1": 1 });
    expect(openDisputeCounts([])).toEqual({});
  });
});
