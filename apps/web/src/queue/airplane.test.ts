import type { CaseRecord } from "@sancho/core";
import { describe, expect, it } from "vitest";
import type { LocalStore } from "../store/local";
import { resolveOfflineRequest } from "../pwa/offline-shell";
import { createQueue } from "./queue";

interface FakeUpload {
  id: string;
  kind: "case";
  state: "queued" | "retrying" | "sent" | "failed";
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
}

/** Minimal durable store: survives a simulated reload because it lives outside the queue. */
function fakeStore() {
  const records = new Map<string, CaseRecord>();
  const uploads = new Map<string, FakeUpload>();
  const store = {
    uploads,
    async saveCase(record: CaseRecord, state: "queued" | "pending") {
      records.set(record.id, record);
      const existing = uploads.get(record.id);
      uploads.set(record.id, {
        id: record.id,
        kind: "case",
        state: existing?.state === "sent" ? "sent" : state === "queued" ? "queued" : existing?.state ?? "queued",
        attempts: existing?.attempts ?? 0,
        nextAttemptAt: existing?.nextAttemptAt ?? 0,
        lastError: existing?.lastError,
      });
      return "saved" as const;
    },
    async listUploads() {
      return [...uploads.values()];
    },
    async getCase(id: string) {
      return records.get(id);
    },
    async deleteUpload(id: string) {
      uploads.delete(id);
    },
    async updateUpload(id: string, patch: Partial<FakeUpload>) {
      Object.assign(uploads.get(id)!, patch);
    },
    async setQueueState() {
      // The case row state is not what this test observes.
    },
  };
  return store as unknown as LocalStore & typeof store;
}

function fakeFetch() {
  const calls: { path: string; headers?: Record<string, string>; body: unknown }[] = [];
  let mode: "ok" | "offline" | "500" = "ok";
  return {
    calls,
    setMode: (next: "ok" | "offline" | "500") => {
      mode = next;
    },
    post: async (path: string, body: unknown, _signal: AbortSignal, headers?: Record<string, string>) => {
      if (mode === "offline") throw new TypeError("Failed to fetch");
      if (mode === "500") return new Response("{}", { status: 500 });
      calls.push({ path, headers, body });
      return new Response("{}", { status: 201 });
    },
  };
}

function record(id: string): CaseRecord {
  return { id, createdAtISO: "2026-12-19T00:00:00.000Z", auditEvents: [] } as unknown as CaseRecord;
}

/** What the service worker answers while the radio is off. */
const shell = { shell: "index.html", cached: new Set(["index.html", "assets/index-abc12345.js"]) };

describe("airplane-mode e2e (simulated offline)", () => {
  it("keeps the app shell available and queues the action without a request", async () => {
    const store = fakeStore();
    const fetch = fakeFetch();
    let online = false;
    const queue = createQueue({ store, post: fetch.post, online: () => online, now: () => 1000 });

    expect(resolveOfflineRequest("/cases", shell)).toEqual({ source: "shell", path: "index.html" });
    expect(resolveOfflineRequest("/v1/cases", shell)).toEqual({ source: "network-only", path: "/v1/cases" });

    await queue.enqueue(record("case-1"));
    expect(fetch.calls).toHaveLength(0);
    expect([...store.uploads.values()][0]!).toMatchObject({ id: "case-1", state: "queued" });
  });

  it("replays each queued action exactly once on reconnect", async () => {
    const store = fakeStore();
    const fetch = fakeFetch();
    let online = false;
    const queue = createQueue({ store, post: fetch.post, online: () => online, now: () => 1000 });

    await queue.enqueue(record("case-1"));
    await queue.enqueue(record("case-2"));
    online = true;
    await queue.runOnce();
    await queue.runOnce();

    expect(fetch.calls.map((call) => call.path)).toEqual(["/v1/cases", "/v1/cases"]);
    expect(fetch.calls.map((call) => call.headers?.["Idempotency-Key"]).sort()).toEqual(["case-1", "case-2"]);
    expect([...store.uploads.values()].map((upload) => upload.state)).toEqual(["sent", "sent"]);
  });

  it("backs off on a dropped connection and retries in the next window", async () => {
    const store = fakeStore();
    const fetch = fakeFetch();
    let now = 1000;
    let online = false;
    const queue = createQueue({ store, post: fetch.post, online: () => online, now: () => now });

    await queue.enqueue(record("case-1"));
    online = true;
    fetch.setMode("offline");
    await queue.runOnce();
    const retrying = [...store.uploads.values()][0]!;
    expect(retrying).toMatchObject({ state: "retrying", attempts: 1 });
    expect(retrying.nextAttemptAt).toBe(now + 2000);

    fetch.setMode("ok");
    await queue.runOnce(); // still inside the backoff window
    expect(fetch.calls).toHaveLength(0);
    now = retrying.nextAttemptAt;
    await queue.runOnce();
    expect(fetch.calls).toHaveLength(1);
    expect([...store.uploads.values()][0]!.state).toBe("sent");
  });

  it("survives a reload: a fresh queue over the same storage replays the pending action", async () => {
    const store = fakeStore();
    const fetch = fakeFetch();
    const before = createQueue({ store, post: fetch.post, online: () => false, now: () => 1000 });
    await before.enqueue(record("case-1"));

    const afterReload = createQueue({ store, post: fetch.post, online: () => true, now: () => 1000 });
    await afterReload.runOnce();
    expect(fetch.calls).toHaveLength(1);
    expect(fetch.calls[0]!.headers?.["Idempotency-Key"]).toBe("case-1");
  });

  it("does not drop an action when the server answers 5xx", async () => {
    const store = fakeStore();
    const fetch = fakeFetch();
    let now = 1000;
    let online = false;
    const queue = createQueue({ store, post: fetch.post, online: () => online, now: () => now });
    await queue.enqueue(record("case-1"));
    online = true;
    fetch.setMode("500");
    await queue.runOnce();
    expect([...store.uploads.values()][0]!).toMatchObject({ state: "retrying", lastError: "network" });
    fetch.setMode("ok");
    now += 10_000;
    await queue.runOnce();
    expect([...store.uploads.values()][0]!.state).toBe("sent");
  });
});
