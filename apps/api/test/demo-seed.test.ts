import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CaseRecordSchema, DEMO_ORGANIZATION_ID, createUuidV4 } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  DEMO_CASE_ID,
  createDemoSeedCase,
  seedDemoCases,
  seedDemoCasesForConfig,
  shouldSeedDemoCases,
} from "../src/demo-seed.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { JsonFileCaseStore, MemoryCaseStore } from "../src/store/case-store.js";

const LIVE_SECRET = "synthetic-jwt-secret-0123456789abcdef";

describe("demo seed", () => {
  it("builds a schema-valid synthetic Hindi/English case with exact transcript spans", () => {
    const record = createDemoSeedCase();
    const parsed = CaseRecordSchema.safeParse(record);
    expect(parsed.success).toBe(true);
    expect(record.id).toBe(DEMO_CASE_ID);
    expect(DEMO_CASE_ID).toBe("10000000-0000-4000-8000-000000000001");
    expect(record.clinicianStatus).toBe("needs_review");
    expect(record.languagesSpoken).toEqual(["hi", "en"]);
    expect(record.transcriptOriginal).toBeDefined();
    expect(record.transcriptEnglish).toBeDefined();
    expect(record.facts.length).toBeGreaterThanOrEqual(2);

    for (const fact of record.facts) {
      const span = fact.evidenceRef?.span;
      expect(span).toBeDefined();
      if (span !== undefined) {
        expect(span.start).toBeGreaterThanOrEqual(0);
        expect(span.end).toBeGreaterThan(span.start);
        expect(record.transcriptOriginal?.slice(span.start, span.end)).toBe(span.text);
      }
    }
  });

  it("is idempotent across repeated calls and preserves clinician approvals across restarts", async () => {
    const memory = new MemoryCaseStore();
    await expect(seedDemoCases(memory)).resolves.toEqual({ seeded: true, caseId: DEMO_CASE_ID });
    await expect(seedDemoCases(memory)).resolves.toEqual({ seeded: false, caseId: DEMO_CASE_ID });
    await expect(memory.list({ limit: 20 })).resolves.toEqual({ items: [createDemoSeedCase()] });

    const dir = await mkdtemp(join(tmpdir(), "sancho-demo-seed-"));
    try {
      const file = pathToFileURL(join(dir, "cases.json"));
      const firstStore = new JsonFileCaseStore(file);
      await expect(seedDemoCases(firstStore)).resolves.toEqual({ seeded: true, caseId: DEMO_CASE_ID });

      const app = createApp({ demoMode: true }, { store: firstStore });
      const approveResponse = await app.request(`/v1/cases/${DEMO_CASE_ID}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prescription: {
            id: createUuidV4(),
            clinicianId: "synthetic-clinician",
            approvedAtISO: "2026-11-18T12:05:00.000Z",
            medicineName: "Paracetamol",
            strength: "500 mg",
            dose: "1 tablet",
            frequency: "twice a day",
            duration: "5 days",
            schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 5 },
            patientLanguage: "hi",
            instructionText: "Take after food with water.",
            instructionReview: "reviewed",
            acknowledgedUnreviewed: false,
          },
        }),
      });
      expect(approveResponse.status).toBe(200);

      const reopenedStore = new JsonFileCaseStore(file);
      await expect(seedDemoCases(reopenedStore)).resolves.toEqual({ seeded: false, caseId: DEMO_CASE_ID });
      const persisted = await reopenedStore.get(DEMO_CASE_ID);
      expect(persisted?.clinicianStatus).toBe("approved");
      expect(persisted?.prescriptions).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not resurrect a tombstoned demo case", async () => {
    const store = new MemoryCaseStore();
    await expect(seedDemoCases(store)).resolves.toEqual({ seeded: true, caseId: DEMO_CASE_ID });
    await store.tombstoneCase(DEMO_CASE_ID, { deletedAtISO: "2026-11-18T13:00:00.000Z" });
    await expect(seedDemoCases(store)).resolves.toEqual({ seeded: false, caseId: DEMO_CASE_ID });
    await expect(store.get(DEMO_CASE_ID)).resolves.toBeUndefined();
  });

  it("exposes the seeded case via GET /v1/cases and GET /v1/cases/:id in demo mode", async () => {
    const emptyApp = createApp({ demoMode: true }, { store: new MemoryCaseStore() });
    expect((await emptyApp.request("/v1/cases")).status).toBe(200);
    await expect((await emptyApp.request("/v1/cases")).json()).resolves.toEqual({ items: [] });
    expect((await emptyApp.request(`/v1/cases/${DEMO_CASE_ID}`)).status).toBe(404);

    const store = new MemoryCaseStore();
    await seedDemoCases(store);
    expect(await store.organizationFor(DEMO_CASE_ID)).toBe(DEMO_ORGANIZATION_ID);

    const app = createApp({ demoMode: true }, { store });
    const expected = createDemoSeedCase();

    const listResponse = await app.request("/v1/cases");
    expect(listResponse.status).toBe(200);
    await expect(listResponse.json()).resolves.toEqual({ items: [expected] });

    const queueResponse = await app.request("/v1/cases?status=needs_review");
    expect(queueResponse.status).toBe(200);
    await expect(queueResponse.json()).resolves.toEqual({ items: [expected] });

    const detailResponse = await app.request(`/v1/cases/${DEMO_CASE_ID}`);
    expect(detailResponse.status).toBe(200);
    await expect(detailResponse.json()).resolves.toEqual(expected);
  });

  it("keeps the seeded demo case isolated from live-mode tenants", async () => {
    const store = new MemoryCaseStore();
    await seedDemoCases(store);

    const liveApp = createApp({ demoMode: false, jwtSecret: LIVE_SECRET }, { store });
    const token = signJwtForTests({ secret: LIVE_SECRET, organizationId: "org-a", roles: ["clinician"] });

    const listResponse = await liveApp.request("/v1/cases", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listResponse.status).toBe(200);
    await expect(listResponse.json()).resolves.toEqual({ items: [] });

    const detailResponse = await liveApp.request(`/v1/cases/${DEMO_CASE_ID}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(detailResponse.status).toBe(403);
  });

  it("seeds only in demo mode on the memory store (R1 isolation matrix)", () => {
    for (const caseStore of ["memory", "json", "file", "sqlite", "postgres"]) {
      expect(shouldSeedDemoCases({ demoMode: true, caseStore })).toBe(caseStore === "memory");
      expect(shouldSeedDemoCases({ demoMode: false, caseStore })).toBe(false);
    }
  });

  it("gated seed: demo+memory seeds once, live+memory never seeds", async () => {
    const demoStore = new MemoryCaseStore();
    await expect(seedDemoCasesForConfig(demoStore, { demoMode: true, caseStore: "memory" })).resolves.toEqual({
      seeded: true,
      caseId: DEMO_CASE_ID,
    });
    await expect(seedDemoCasesForConfig(demoStore, { demoMode: true, caseStore: "memory" })).resolves.toEqual({
      seeded: false,
      caseId: DEMO_CASE_ID,
    });
    expect(await demoStore.get(DEMO_CASE_ID)).toEqual(createDemoSeedCase());

    const liveStore = new MemoryCaseStore();
    await expect(seedDemoCasesForConfig(liveStore, { demoMode: false, caseStore: "memory" })).resolves.toEqual({
      seeded: false,
      caseId: DEMO_CASE_ID,
      skippedReason: "live_mode",
    });
    expect(await liveStore.get(DEMO_CASE_ID)).toBeUndefined();
  });

  it("gated seed: demo fixtures never reach a durable (real) store path", async () => {
    for (const caseStore of ["json", "file", "sqlite", "postgres"]) {
      const store = new MemoryCaseStore();
      await expect(seedDemoCasesForConfig(store, { demoMode: true, caseStore })).resolves.toEqual({
        seeded: false,
        caseId: DEMO_CASE_ID,
        skippedReason: "durable_store",
      });
      expect(await store.get(DEMO_CASE_ID)).toBeUndefined();
    }

    const dir = await mkdtemp(join(tmpdir(), "sancho-demo-seed-isolation-"));
    try {
      const file = pathToFileURL(join(dir, "cases.json"));
      const fileStore = new JsonFileCaseStore(file);
      await expect(seedDemoCasesForConfig(fileStore, { demoMode: true, caseStore: "json" })).resolves.toEqual({
        seeded: false,
        caseId: DEMO_CASE_ID,
        skippedReason: "durable_store",
      });
      const reopened = new JsonFileCaseStore(file);
      expect(await reopened.get(DEMO_CASE_ID)).toBeUndefined();
      await expect(reopened.list({ limit: 20 })).resolves.toEqual({ items: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("boot path is gated: server.ts seeds only via seedDemoCasesForConfig", () => {
    const serverSource = readFileSync(fileURLToPath(new URL("../src/server.ts", import.meta.url)), "utf8");
    expect(serverSource).toContain("seedDemoCasesForConfig");
    expect(serverSource).not.toContain("await seedDemoCases(store)");
  });
});
