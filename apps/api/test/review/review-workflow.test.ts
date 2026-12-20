import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  BUNDLED_RED_FLAG_PACK_ID,
  bundledRedFlagPack,
  createCaseId,
  redFlagPackDigest,
  type ClinicianReviewRecord,
} from "@sancho/core";
import { generateSigningKeyPair, signClinicianReview } from "@sancho/governance";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { signJwtForTests } from "../../src/middleware/auth.js";
import { JsonFileReviewStore, MemoryReviewStore } from "../../src/review/review-store.js";
import { makeSyntheticCase } from "../helpers/synthetic-case.js";

const KEYS = generateSigningKeyPair();
const OTHER_KEYS = generateSigningKeyPair();
const AUTH_SHARED_VALUE = ["synthetic", "jwt", "signing", "0123456789abcdef"].join("-");
const PACK_HASH = redFlagPackDigest(bundledRedFlagPack);
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function draft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "review-en-synthetic-1",
    packId: BUNDLED_RED_FLAG_PACK_ID,
    packKind: "red_flags",
    locale: "en",
    packHash: PACK_HASH,
    reviewer: { id: "clinician-synthetic-1", role: "native_speaker_clinician" },
    reviewedOn: "2026-12-19",
    decision: "approved",
    ...overrides,
  };
}

function signed(overrides: Record<string, unknown> = {}, keys = KEYS): ClinicianReviewRecord {
  return signClinicianReview(draft(overrides), keys, "synthetic-review-key-1") as unknown as ClinicianReviewRecord;
}

function spokenCase(transcript: string) {
  return {
    ...makeSyntheticCase(createCaseId()),
    languageDetected: "en",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    transcriptOriginal: transcript,
    answers: [],
  };
}

describe("persisted review-state store", () => {
  it("persists records to a JSON file across store instances and is idempotent/append-only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sancho-review-"));
    tempDirs.push(dir);
    const file = pathToFileURL(join(dir, "reviews.json"));
    const first = new JsonFileReviewStore(file);
    const record = signed();
    expect(await first.append(record)).toEqual({ created: true });
    expect(await first.append(record)).toEqual({ created: false });
    await expect(first.append({ ...record, decision: "rejected" })).rejects.toThrow();
    expect(await first.list()).toEqual([record]);

    const reloaded = new JsonFileReviewStore(file);
    expect(await reloaded.list({ packKind: "red_flags", packId: BUNDLED_RED_FLAG_PACK_ID, locale: "en" })).toEqual([record]);
    expect(await reloaded.list({ locale: "hi" })).toEqual([]);
    expect(readFileSync(new URL(file), "utf8")).toContain("review-en-synthetic-1");
  });

  it("rejects a malformed persisted review file fail-closed", () => {
    const dir = mkdtempSync(join(tmpdir(), "sancho-review-"));
    tempDirs.push(dir);
    const path = join(dir, "reviews.json");
    const file = pathToFileURL(path);
    writeFileSync(path, JSON.stringify({ version: 1, records: [{ id: "broken" }] }));
    expect(() => new JsonFileReviewStore(file)).toThrow("review store file is invalid");
    writeFileSync(path, "not json");
    expect(() => new JsonFileReviewStore(file)).toThrow("review store file is invalid");
  });
});

describe("POST/GET /v1/reviews clinician sign-off route", () => {
  it("accepts a signed record from a trusted reviewer key and lists it", async () => {
    const reviewStore = new MemoryReviewStore();
    const app = createApp({ demoMode: true, trustedReviewerKeys: [KEYS.publicKeyPem] }, { reviewStore });
    const record = signed();
    const created = await app.request("/v1/reviews", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(record),
    });
    expect(created.status).toBe(201);
    expect((await created.json()).created).toBe(true);
    const listed = await app.request("/v1/reviews?packKind=red_flags&locale=en");
    expect(listed.status).toBe(200);
    expect((await listed.json()).records).toEqual([record]);
  });

  it("refuses tampered, untrusted-key and wrong-pack-hash records", async () => {
    const reviewStore = new MemoryReviewStore();
    const app = createApp({ demoMode: true, trustedReviewerKeys: [KEYS.publicKeyPem] }, { reviewStore });
    const post = (body: unknown) =>
      app.request("/v1/reviews", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const tampered = { ...signed(), decision: "rejected" };
    expect((await post(tampered)).status).toBe(400);
    expect((await post(signed({}, OTHER_KEYS))).status).toBe(400);
    expect((await post(signed({ packHash: "0".repeat(64) }))).status).toBe(400);
    expect((await post({ ...draft() })).status).toBe(400);
    expect(await reviewStore.list()).toEqual([]);
  });

  it("live mode requires a clinician role and binds reviewer id to the verified caller", async () => {
    const reviewStore = new MemoryReviewStore();
    const app = createApp(
      { demoMode: false, jwtSecret: AUTH_SHARED_VALUE, trustedReviewerKeys: [KEYS.publicKeyPem] },
      { reviewStore },
    );
    const clinician = signJwtForTests({
      secret: AUTH_SHARED_VALUE,
      organizationId: "org-a",
      subjectId: "clinician-synthetic-1",
      roles: ["clinician"],
    });
    const patient = signJwtForTests({
      secret: AUTH_SHARED_VALUE,
      organizationId: "org-a",
      subjectId: "patient-synthetic-1",
      roles: ["patient"],
    });
    const post = (body: unknown, token: string) =>
      app.request("/v1/reviews", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    const record = signed();
    expect((await post(record, patient)).status).toBe(403);
    expect((await post(signed({ reviewer: { id: "someone-else", role: "clinician" } }), clinician)).status).toBe(403);
    expect((await post(record, clinician)).status).toBe(201);
  });

  it("live mode fails closed when no trusted reviewer key is pinned", async () => {
    const reviewStore = new MemoryReviewStore();
    const app = createApp({ demoMode: false, jwtSecret: AUTH_SHARED_VALUE }, { reviewStore });
    const clinician = signJwtForTests({
      secret: AUTH_SHARED_VALUE,
      organizationId: "org-a",
      subjectId: "clinician-synthetic-1",
      roles: ["clinician"],
    });
    const response = await app.request("/v1/reviews", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${clinician}` },
      body: JSON.stringify(signed()),
    });
    expect(response.status).toBe(400);
    expect(await reviewStore.list()).toEqual([]);
  });
});

describe("server red-flag recompute after sign-off", () => {
  async function submitCase(app: ReturnType<typeof createApp>, transcript: string) {
    const response = await app.request("/v1/cases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(spokenCase(transcript)),
    });
    expect(response.status).toBe(201);
    return response.json();
  }

  it("machine_draft stays unclear until an approved signed record matches the exact pack hash", async () => {
    const reviewStore = new MemoryReviewStore();
    const app = createApp({ demoMode: true, trustedReviewerKeys: [KEYS.publicKeyPem] }, { reviewStore });

    const before = await submitCase(app, "I have chest pain right now");
    expect(before.redFlagState).toBe("unclear");
    expect(before.redFlagEvidence).toEqual([]);

    // Rejected decision never enables matching.
    await reviewStore.append(signed({ id: "review-rejected", decision: "rejected" }));
    const afterRejected = await submitCase(app, "I have chest pain right now");
    expect(afterRejected.redFlagState).toBe("unclear");

    // Stale hash (different content) never enables matching.
    await reviewStore.append(signed({ id: "review-stale", packHash: "0".repeat(64) }));
    const afterStale = await submitCase(app, "I have chest pain right now");
    expect(afterStale.redFlagState).toBe("unclear");

    // Approved signed record for the exact pack content enables phrase matching.
    await reviewStore.append(signed({ id: "review-approved", reviewedOn: "2026-12-20" }));
    const afterApproved = await submitCase(app, "I have chest pain right now");
    expect(afterApproved.redFlagState).toBe("triggered");
    expect(afterApproved.redFlagEvidence).toEqual([
      expect.objectContaining({ kind: "phrase", matchedText: "chest pain" }),
    ]);

    // Another locale stays fail-closed.
    const hiCase = {
      ...spokenCase("मुझे सीने में दर्द है"),
      languageDetected: "hi",
      languagesSpoken: ["hi"],
      scriptsObserved: ["Deva"],
    };
    const hiResponse = await app.request("/v1/cases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(hiCase),
    });
    expect((await hiResponse.json()).redFlagState).toBe("unclear");
  });

  it("an unsigned/tampered record in the store is ignored by the gate", async () => {
    const reviewStore = new MemoryReviewStore();
    const app = createApp({ demoMode: true, trustedReviewerKeys: [KEYS.publicKeyPem] }, { reviewStore });
    const base = signed();
    const tampered: ClinicianReviewRecord = { ...base, notes: "tampered-after-signing" };
    await reviewStore.append(tampered);
    const result = await submitCase(app, "I have chest pain right now");
    expect(result.redFlagState).toBe("unclear");
  });
});
