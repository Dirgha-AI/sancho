import { describe, expect, it } from "vitest";
import type { CaseRecord } from "@sancho/core";
import { backoffDelayMs, classifyResponse, createQueue, type UploadOutcome } from "./queue";

const AT = 1_700_000_000_000;

function caseRecord(id: string, auditEvents: CaseRecord["auditEvents"] = []): CaseRecord {
  return {
    id,
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents,
  };
}

function fakeStore(records: Record<string, CaseRecord>) {
  const uploads = Object.keys(records).map((id) => ({ id, kind: "case", state: "queued", attempts: 0, nextAttemptAt: 0 }));
  const queueStates: Record<string, string> = {};
  const deleted: string[] = [];
  const patches: Record<string, unknown>[] = [];
  return {
    uploads,
    queueStates,
    deleted,
    patches,
    listUploads: async () => uploads,
    getCase: async (id: string) => records[id],
    deleteUpload: async (id: string) => { deleted.push(id); },
    setQueueState: async (id: string, state: string) => { queueStates[id] = state; },
    updateUpload: async (_id: string, patch: Record<string, unknown>) => { patches.push(patch); },
  };
}

describe("classifyResponse", () => {
  it("treats 2xx as sent, 5xx and network as retry, other 4xx as rejected", () => {
    expect(classifyResponse(201)).toBe("sent");
    expect(classifyResponse(429)).toBe("retry");
    expect(classifyResponse(503)).toBe("retry");
    expect(classifyResponse("network")).toBe("retry");
    expect(classifyResponse(400)).toBe("rejected");
    expect(classifyResponse(422)).toBe("rejected");
  });
});

describe("backoffDelayMs", () => {
  it("doubles from two seconds and caps at five minutes", () => {
    expect(backoffDelayMs(1)).toBe(2000);
    expect(backoffDelayMs(2)).toBe(4000);
    expect(backoffDelayMs(99)).toBe(300000);
  });
});

describe("createQueue.runOnce", () => {
  it("posts a queued case without audit events and marks it sent", async () => {
    const storescope = fakeStore({ c1: caseRecord("c1", [{ id: "a1", atISO: "2026-11-18T10:00:00.000Z", actorType: "patient", actorId: "device", action: "intake_started", caseId: "c1" }]) });
    let posted: unknown;
    const queue = createQueue({
      store: storescope as never,
      post: async (_path, body) => { posted = body; return new Response("{}", { status: 201 }); },
      online: () => true,
      now: () => AT,
    });
    await queue.runOnce();
    expect((posted as CaseRecord).auditEvents).toEqual([]);
    expect(storescope.queueStates["c1"]).toBe("sent");
  });

  it("marks a rejected case failed and stops retrying", async () => {
    const storescope = fakeStore({ c1: caseRecord("c1") });
    const states: [string, UploadOutcome][] = [];
    const queue = createQueue({
      store: storescope as never,
      post: async () => new Response("{}", { status: 400 }),
      online: () => true,
      now: () => AT,
      onState: (id, state) => states.push([id, state]),
    });
    await queue.runOnce();
    expect(states).toEqual([["c1", "rejected"]]);
    expect(storescope.patches[0]).toMatchObject({ state: "failed", attempts: 1, nextAttemptAt: Number.MAX_SAFE_INTEGER });
  });

  it("schedules a retry with backoff on a network failure", async () => {
    const storescope = fakeStore({ c1: caseRecord("c1") });
    const queue = createQueue({
      store: storescope as never,
      post: async () => { throw new Error("down"); },
      online: () => true,
      now: () => AT,
    });
    await queue.runOnce();
    expect(storescope.patches[0]).toMatchObject({ state: "retrying", attempts: 1, nextAttemptAt: AT + 2000 });
  });

  it("does nothing while offline", async () => {
    const storescope = fakeStore({ c1: caseRecord("c1") });
    let called = false;
    const queue = createQueue({
      store: storescope as never,
      post: async () => { called = true; return new Response("{}", { status: 201 }); },
      online: () => false,
      now: () => AT,
    });
    await queue.runOnce();
    expect(called).toBe(false);
    expect(storescope.queueStates).toEqual({});
  });

  it("forced runOnce (online event) flushes a retrying upload despite future nextAttemptAt", async () => {
    const storescope = fakeStore({ c1: caseRecord("c1") });
    Object.assign(storescope.uploads[0]!, { state: "retrying", attempts: 3, nextAttemptAt: AT + 300_000 });
    let posted = false;
    const queue = createQueue({
      store: storescope as never,
      post: async () => { posted = true; return new Response("{}", { status: 201 }); },
      online: () => true,
      now: () => AT,
    });
    await queue.runOnce();
    expect(posted).toBe(false);
    await queue.runOnce(true);
    expect(posted).toBe(true);
    expect(storescope.queueStates["c1"]).toBe("sent");
  });

  it("resends after a network failure with the same Idempotency-Key (lost-response proof, X7)", async () => {
    const storescope = fakeStore({ c1: caseRecord("c1") });
    const keys: string[] = [];
    let calls = 0;
    const queue = createQueue({
      store: storescope as never,
      post: async (_path, _body, _signal, headers) => {
        keys.push(headers?.["Idempotency-Key"] ?? "");
        calls += 1;
        if (calls === 1) throw new Error("response lost");
        return new Response("{}", { status: 201 });
      },
      online: () => true,
      now: () => AT,
    });
    await queue.runOnce();
    expect(storescope.queueStates).toEqual({});
    await queue.runOnce(true);
    expect(keys).toEqual(["c1", "c1"]);
    expect(storescope.queueStates["c1"]).toBe("sent");
  });

  it("drops an upload whose case is gone", async () => {
    const storescope = fakeStore({});
    storescope.uploads.push({ id: "gone", kind: "case", state: "queued", attempts: 0, nextAttemptAt: 0 });
    const queue = createQueue({
      store: storescope as never,
      post: async () => new Response("{}", { status: 201 }),
      online: () => true,
      now: () => AT,
    });
    await queue.runOnce();
    expect(storescope.deleted).toEqual(["gone"]);
  });
});
