import { describe, expect, it } from "vitest";
import {
  DATA_CLASSES,
  RETENTION_POLICIES,
  RETENTION_POLICY_VERSION,
  check,
  expiresAtISO,
  isDataClass,
  policyFor,
} from "./retentionPolicy";
import {
  due,
  entryHash,
  markDeleted,
  request,
  type DeletionRegister,
  type DeletionRegisterEntry,
} from "./deletionRegister";

const DAY = 86_400_000;
const T0 = "2026-01-01T00:00:00.000Z";
const T0_MS = Date.parse(T0);
const at = (ms: number): string => new Date(ms).toISOString();
const EMPTY: DeletionRegister = [];

function requested(dataClass: string, requestedAt: string, id: string): { register: DeletionRegister; entry: DeletionRegisterEntry } {
  const outcome = request(EMPTY, { dataClass, requestedAt, id });
  if (!outcome.ok) throw new Error(`request refused: ${outcome.reason}`);
  return outcome.value;
}

describe("retention policy table", () => {
  it("covers exactly the known data classes with a complete policy each", () => {
    expect(Object.keys(RETENTION_POLICIES).sort()).toEqual([...DATA_CLASSES].sort());
    expect(RETENTION_POLICY_VERSION).not.toBe("");
    for (const dataClass of DATA_CLASSES) {
      const policy = RETENTION_POLICIES[dataClass];
      expect(policy.dataClass).toBe(dataClass);
      expect(Number.isInteger(policy.retentionDays)).toBe(true);
      expect(policy.retentionDays).toBeGreaterThan(0);
      expect(policy.purpose).not.toBe("");
      expect(policy.legalBasis).not.toBe("");
    }
  });

  it("gives every class its own window rather than one shared default", () => {
    const days = new Set(DATA_CLASSES.map((dataClass) => RETENTION_POLICIES[dataClass].retentionDays));
    expect(days.size).toBeGreaterThan(1);
    expect(RETENTION_POLICIES.audio.retentionDays).toBeLessThan(RETENTION_POLICIES.receipt.retentionDays);
  });
});

describe("retention expiry math", () => {
  it("keeps strictly before expiry and deletes from the expiry instant on", () => {
    const record = { dataClass: "audio", createdAt: T0 };
    const expires = T0_MS + 30 * DAY;
    expect(expiresAtISO("audio", T0)).toBe(at(expires));
    expect(check(at(expires - 1), record)).toEqual({
      action: "keep",
      dataClass: "audio",
      expiresAt: at(expires),
      remainingMs: 1,
    });
    expect(check(at(expires), record)).toEqual({
      action: "delete",
      dataClass: "audio",
      expiresAt: at(expires),
      overdueMs: 0,
    });
    expect(check(at(expires + 2 * DAY), record)).toEqual({
      action: "delete",
      dataClass: "audio",
      expiresAt: at(expires),
      overdueMs: 2 * DAY,
    });
  });

  it("uses each class's own policy window", () => {
    for (const dataClass of DATA_CLASSES) {
      expect(expiresAtISO(dataClass, T0)).toBe(at(T0_MS + RETENTION_POLICIES[dataClass].retentionDays * DAY));
    }
  });

  it("crosses a leap day by elapsed milliseconds, not calendar arithmetic", () => {
    // 2028 is a leap year: 30 days from Feb 28 12:00 lands on Mar 29 12:00.
    const beforeLeapDay = "2028-02-28T12:00:00.000Z";
    expect(expiresAtISO("audio", beforeLeapDay)).toBe("2028-03-29T12:00:00.000Z");
    expect(expiresAtISO("audio", beforeLeapDay)).toBe(at(Date.parse(beforeLeapDay) + 30 * DAY));
  });
});

describe("retention fail-closed", () => {
  it("refuses an unknown data class instead of keeping or deleting it", () => {
    expect(check(T0, { dataClass: "biometric_face", createdAt: T0 })).toEqual({
      action: "refuse",
      reason: "unknown_data_class",
      dataClass: "biometric_face",
    });
    expect(expiresAtISO("biometric_face", T0)).toBeUndefined();
    expect(policyFor("biometric_face")).toBeUndefined();
    expect(isDataClass("biometric_face")).toBe(false);
  });

  it("refuses unparsable timestamps", () => {
    expect(check("not-a-time", { dataClass: "audio", createdAt: T0 })).toEqual({
      action: "refuse",
      reason: "invalid_timestamp",
      dataClass: "audio",
    });
    expect(check(T0, { dataClass: "audio", createdAt: "not-a-time" })).toEqual({
      action: "refuse",
      reason: "invalid_timestamp",
      dataClass: "audio",
    });
    expect(expiresAtISO("audio", "not-a-time")).toBeUndefined();
  });
});

describe("deletion register", () => {
  const requestedAt = "2026-03-01T09:00:00.000Z";
  const dueAt = "2026-03-04T09:00:00.000Z"; // requestedAt + 72h SLA

  it("appends one hashed entry and derives its due time from the deletion SLA", () => {
    const { register, entry } = requested("transcript", requestedAt, "req-1");
    expect(register).toHaveLength(1);
    expect(entry).toMatchObject({ id: "req-1", dataClass: "transcript", requestedAt, dueAt });
    expect(entry.completedAt).toBeUndefined();
    expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.hash).toBe(entryHash(entry));
  });

  it("normalises timestamps so the hash is stable", () => {
    const { entry } = requested("audio", "2026-03-01T09:00:00Z", "req-norm");
    expect(entry.requestedAt).toBe(requestedAt);
    expect(entry.dueAt).toBe(dueAt);
  });

  it("is append-only: a second request keeps the first entry untouched", () => {
    const first = requested("audio", requestedAt, "req-1");
    const second = request(first.register, { dataClass: "receipt", requestedAt, id: "req-2" });
    if (!second.ok) throw new Error(`request refused: ${second.reason}`);
    expect(second.value.register.map((entry) => entry.id)).toEqual(["req-1", "req-2"]);
    expect(second.value.register[0]).toEqual(first.entry);
    expect(first.register).toHaveLength(1);
  });

  it("refuses an unknown data class with a typed reason", () => {
    expect(request(EMPTY, { dataClass: "biometric_face", requestedAt, id: "req-x" })).toEqual({
      ok: false,
      reason: "unknown_data_class",
    });
  });

  it("refuses bad timestamps, empty ids and duplicate ids", () => {
    expect(request(EMPTY, { dataClass: "audio", requestedAt: "not-a-time", id: "req-x" })).toEqual({
      ok: false,
      reason: "invalid_timestamp",
    });
    expect(request(EMPTY, { dataClass: "audio", requestedAt, id: "  " })).toEqual({ ok: false, reason: "invalid_id" });
    const first = requested("audio", requestedAt, "req-1");
    expect(request(first.register, { dataClass: "audio", requestedAt, id: "req-1" })).toEqual({
      ok: false,
      reason: "duplicate_id",
    });
  });

  it("lists only open entries at or past their due time", () => {
    const first = requested("audio", requestedAt, "req-1");
    expect(due(first.register, at(Date.parse(dueAt) - 1))).toEqual({ ok: true, value: [] });
    expect(due(first.register, dueAt)).toEqual({ ok: true, value: [first.entry] });
    expect(due(first.register, "not-a-time")).toEqual({ ok: false, reason: "invalid_timestamp" });
    const corrupt: DeletionRegister = [{ ...first.entry, dueAt: "not-a-time" }];
    expect(due(corrupt, dueAt)).toEqual({ ok: false, reason: "invalid_timestamp" });
  });

  it("marks completion without dropping the entry", () => {
    const { register, entry } = requested("audio", requestedAt, "req-1");
    const completedAt = "2026-03-02T10:00:00.000Z";
    const marked = markDeleted(register, "req-1", completedAt);
    if (!marked.ok) throw new Error(`mark refused: ${marked.reason}`);
    expect(marked.value.register).toHaveLength(1);
    expect(marked.value.entry.completedAt).toBe(completedAt);
    expect(marked.value.entry.hash).toBe(entryHash(marked.value.entry));
    expect(marked.value.entry.hash).not.toBe(entry.hash);
    expect(marked.value.entry).toMatchObject({ id: "req-1", dataClass: "audio", requestedAt, dueAt });
    // The old register and entry are untouched, and the completed entry is gone from `due`, not from the register.
    expect(register[0]).toEqual(entry);
    expect(due(marked.value.register, dueAt)).toEqual({ ok: true, value: [] });
    expect(marked.value.register.find((current) => current.id === "req-1")).toBeDefined();
  });

  it("refuses a second completion and an unknown id instead of deleting silently", () => {
    const { register } = requested("audio", requestedAt, "req-1");
    const completedAt = "2026-03-02T10:00:00.000Z";
    const marked = markDeleted(register, "req-1", completedAt);
    if (!marked.ok) throw new Error(`mark refused: ${marked.reason}`);
    expect(markDeleted(marked.value.register, "req-1", completedAt)).toEqual({ ok: false, reason: "already_completed" });
    expect(markDeleted(register, "never-requested", completedAt)).toEqual({ ok: false, reason: "unknown_entry" });
    expect(markDeleted(register, "req-1", "2026-02-01T00:00:00.000Z")).toEqual({ ok: false, reason: "invalid_timestamp" });
    expect(markDeleted(register, "req-1", "not-a-time")).toEqual({ ok: false, reason: "invalid_timestamp" });
  });

  it("hashes the same fields to the same digest and a different class to a different one", () => {
    const a = requested("receipt", requestedAt, "same");
    const b = requested("receipt", requestedAt, "same");
    const other = requested("audio", requestedAt, "same");
    expect(a.entry.hash).toBe(b.entry.hash);
    expect(other.entry.hash).not.toBe(a.entry.hash);
  });
});
