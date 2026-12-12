import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCaseId, createConsentId, createUuidV4, type CaseRecord } from "@sancho/core";
import { generateSigningKeyPair } from "@sancho/governance";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";
import {
  issueDeletionCertificate,
  verifyDeletionCertificate,
  type DeletionCertificateCounts,
} from "../src/store/deletion-certificate.js";
import { applyTombstonesOnRestore } from "../src/store/deletion-replay.js";
import {
  JsonFileDeletionRequestStore,
  MemoryDeletionRequestStore,
  deletionCaseIdDigest,
  pseudonymisedSubjectRef,
  type DeletionRequestCasStore,
  type DeletionRequestStore,
} from "../src/store/deletion-store.js";
import { purgeDeletionRequest, type DeletionPurgeRunSummary } from "../src/store/deletion-purge-worker.js";
import {
  computeDeletionWorkerDelayMs,
  createDeletionWorkerScheduler,
  resolveDeletionWorkerIntervalMs,
  type DeletionWorkerTimers,
} from "../src/store/deletion-worker-scheduler.js";

// Every value is synthetic. No real patient data is used, and no real timer
// ever waits: the scheduler is driven by the fake queue below.
const TENANT_A = "tenant-a";
const TENANT_B = "tenant-b";
const T0 = "2026-12-12T00:00:00.000Z";
const T1 = "2026-12-12T01:00:00.000Z";
const T2 = "2026-12-12T02:00:00.000Z";
const T3 = "2026-12-12T03:00:00.000Z";
const AT = "2026-11-18T10:00:00.000Z";
const MARKER = "SYNTHETIC-CLINICAL-MARKER";
const subjectRef = pseudonymisedSubjectRef("synthetic-raw-subject-id");
const verifiedByRef = pseudonymisedSubjectRef("synthetic-verifier-id");

const ZERO_COUNTS: DeletionCertificateCounts = {
  facts: 0,
  answers: 0,
  ocrCandidates: 0,
  prescriptions: 0,
  consents: 0,
  auditEvents: 0,
  provenanceEntries: 0,
  mediaBlobs: 0,
  receiptPresent: false,
};

const EMPTY_SUMMARY: DeletionPurgeRunSummary = { outcomes: [], purgedCount: 0, skippedCount: 0 };

/** Fake timer queue: records every scheduled delay, fires only when told. */
class FakeTimers implements DeletionWorkerTimers {
  readonly delays: number[] = [];
  private readonly pending = new Map<number, () => void>();
  private nextId = 1;

  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.pending.set(id, fn);
    this.delays.push(ms);
    return id;
  };

  clearTimeout = (handle: unknown): void => {
    this.pending.delete(handle as number);
  };

  get pendingCount(): number {
    return this.pending.size;
  }

  fireNext(): void {
    const first = this.pending.entries().next().value as [number, () => void] | undefined;
    if (first === undefined) throw new Error("no pending fake timer");
    this.pending.delete(first[0]);
    first[1]();
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function seedCase(store: CaseStore, organizationId: string): Promise<{ record: CaseRecord; consentId: string }> {
  const consentId = createConsentId();
  const record: CaseRecord = {
    id: createCaseId(),
    createdAtISO: AT,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [
      {
        id: createUuidV4(),
        key: "synthetic_symptom",
        value: MARKER,
        source: "clinician",
        confirmed: false,
        language: "en",
        reviewStatus: "drafted",
      },
    ],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: AT, language: "en" }],
    answers: [],
    transcriptOriginal: MARKER,
    transcriptEnglish: MARKER,
    translationStatus: "complete",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
  await store.upsert(record, organizationId);
  return { record, consentId };
}

async function verifiedEntry(
  deletionStore: DeletionRequestStore,
  organizationId: string,
  caseId: string,
): Promise<string> {
  const created = await deletionStore.create({
    organizationId,
    caseId,
    subjectRef,
    reasonCode: "subject_request",
    requestedAtISO: T0,
  });
  await deletionStore.verify(organizationId, created.id, { atISO: T1, verifiedByRef });
  return created.id;
}

type CasStore = DeletionRequestStore & DeletionRequestCasStore;

describe("worker interval env resolution", () => {
  it("defaults to 300000 ms (5 min poll) when unset or blank, and parses canonical values", () => {
    expect(resolveDeletionWorkerIntervalMs({})).toBe(300_000);
    expect(resolveDeletionWorkerIntervalMs({ SANCHO_DELETION_WORKER_INTERVAL_MS: "" })).toBe(300_000);
    expect(resolveDeletionWorkerIntervalMs({ SANCHO_DELETION_WORKER_INTERVAL_MS: "  " })).toBe(300_000);
    expect(resolveDeletionWorkerIntervalMs({ SANCHO_DELETION_WORKER_INTERVAL_MS: "60000" })).toBe(60_000);
    expect(resolveDeletionWorkerIntervalMs({ SANCHO_DELETION_WORKER_INTERVAL_MS: " 1500 " })).toBe(1_500);
  });

  it("refuses non-canonical values, naming the variable", () => {
    for (const bad of ["0", "-5", "1.5", "abc", "12x", "1e5", "+100"]) {
      expect(() => resolveDeletionWorkerIntervalMs({ SANCHO_DELETION_WORKER_INTERVAL_MS: bad })).toThrow(
        /SANCHO_DELETION_WORKER_INTERVAL_MS/,
      );
    }
  });
});

describe("worker delay computation (backoff + jitter)", () => {
  const base = { intervalMs: 1000, maxBackoffMs: 2500, jitterRatio: 0.2, randomValue: 0.5 };

  it("healthy and first-failure delays are one interval; then doubling to the cap", () => {
    expect(computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 0 })).toBe(1000);
    expect(computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 1 })).toBe(1000);
    expect(computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 2 })).toBe(2000);
    expect(computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 3 })).toBe(2500);
    expect(computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 10 })).toBe(2500);
  });

  it("jitter scales symmetrically around the base and never below 1 ms", () => {
    expect(computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 0, randomValue: 0 })).toBe(800);
    const high = computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 0, randomValue: 0.999 });
    expect(high).toBeGreaterThanOrEqual(1199);
    expect(high).toBeLessThanOrEqual(1200);
    expect(computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 0, jitterRatio: 0 })).toBe(1000);
    expect(() => computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 0, jitterRatio: 2 })).toThrow();
    expect(() => computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: -1 })).toThrow();
    expect(() => computeDeletionWorkerDelayMs({ ...base, consecutiveFailures: 0, intervalMs: 0 })).toThrow();
  });
});

describe("deletion worker scheduler", () => {
  it("runs the real purge worker on tick (fake timers, injected clock) and re-arms at the interval", async () => {
    const caseStore = new MemoryCaseStore();
    const seeded = await seedCase(caseStore, TENANT_A);
    const deletionStore = new MemoryDeletionRequestStore();
    const deletionId = await verifiedEntry(deletionStore, TENANT_A, seeded.record.id);
    const timers = new FakeTimers();
    const handle = createDeletionWorkerScheduler({
      deps: { caseStore, deletionStore, now: () => new Date(T2) },
      organizationIds: [TENANT_A],
      intervalMs: 1000,
      random: () => 0.5,
      timers,
    });

    handle.start();
    handle.start(); // idempotent: still exactly one pending tick
    expect(timers.pendingCount).toBe(1);
    expect(timers.delays).toEqual([1000]);
    expect(handle.stats().ticksStarted).toBe(0);
    expect(await caseStore.get(seeded.record.id)).toBeDefined();

    timers.fireNext();
    await vi.waitFor(() => expect(handle.stats().ticksCompleted).toBe(1));
    expect((await deletionStore.get(TENANT_A, deletionId))?.state).toBe("purged");
    expect(await caseStore.get(seeded.record.id)).toBeUndefined();
    // Next pass re-armed at the healthy interval after success.
    expect(timers.delays).toEqual([1000, 1000]);
    expect(handle.stats().nextDelayMs).toBe(1000);

    await handle.stop();
    expect(timers.pendingCount).toBe(0);
    expect(handle.stats().running).toBe(false);
  });

  it("single-flight: a tick during an in-flight pass is skipped_overlap, never a second pass", async () => {
    const gate = deferred<DeletionPurgeRunSummary>();
    let calls = 0;
    const timers = new FakeTimers();
    const handle = createDeletionWorkerScheduler({
      deps: { caseStore: new MemoryCaseStore(), deletionStore: new MemoryDeletionRequestStore() },
      organizationIds: [TENANT_A],
      intervalMs: 1000,
      random: () => 0.5,
      timers,
      runOnce: () => {
        calls += 1;
        return gate.promise;
      },
    });

    handle.start();
    timers.fireNext();
    expect(calls).toBe(1);
    expect(await handle.tickNow()).toEqual({ kind: "skipped_overlap" });
    expect(calls).toBe(1);
    expect(handle.stats().skippedOverlaps).toBe(1);
    expect(timers.pendingCount).toBe(0); // chained scheduling: nothing armed while running

    gate.resolve(EMPTY_SUMMARY);
    await vi.waitFor(() => expect(handle.stats().ticksCompleted).toBe(1));
    await handle.stop();
  });

  it("backs off exponentially on failures, reports them, and resets on success", async () => {
    const timers = new FakeTimers();
    const errors: unknown[] = [];
    let attempts = 0;
    const handle = createDeletionWorkerScheduler({
      deps: { caseStore: new MemoryCaseStore(), deletionStore: new MemoryDeletionRequestStore() },
      organizationIds: [TENANT_A],
      intervalMs: 1000,
      maxBackoffMs: 10_000,
      random: () => 0.5,
      timers,
      onError: (error) => errors.push(error),
      runOnce: () => {
        attempts += 1;
        if (attempts <= 2) return Promise.reject(new Error(`synthetic failure ${attempts}`));
        return Promise.resolve(EMPTY_SUMMARY);
      },
    });

    handle.start();
    expect(timers.delays).toEqual([1000]);

    timers.fireNext();
    await vi.waitFor(() => expect(handle.stats().ticksFailed).toBe(1));
    expect(handle.stats().consecutiveFailures).toBe(1);
    expect(handle.stats().lastErrorMessage).toContain("synthetic failure 1");
    expect(timers.delays).toEqual([1000, 1000]);

    timers.fireNext();
    await vi.waitFor(() => expect(handle.stats().ticksFailed).toBe(2));
    expect(timers.delays).toEqual([1000, 1000, 2000]);

    timers.fireNext();
    await vi.waitFor(() => expect(handle.stats().ticksCompleted).toBe(1));
    expect(handle.stats().consecutiveFailures).toBe(0);
    expect(handle.stats().lastErrorMessage).toBeUndefined();
    expect(timers.delays).toEqual([1000, 1000, 2000, 1000]);
    expect(errors).toHaveLength(2);

    await handle.stop();
  });

  it("graceful stop clears the pending tick, waits for the in-flight pass, and is idempotent", async () => {
    const gate = deferred<DeletionPurgeRunSummary>();
    const timers = new FakeTimers();
    const handle = createDeletionWorkerScheduler({
      deps: { caseStore: new MemoryCaseStore(), deletionStore: new MemoryDeletionRequestStore() },
      organizationIds: [TENANT_A],
      intervalMs: 1000,
      timers,
      runOnce: () => gate.promise,
    });

    handle.start();
    timers.fireNext();
    let stopped = false;
    const stopPromise = handle.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopped).toBe(false); // in-flight pass still running

    gate.resolve(EMPTY_SUMMARY);
    await stopPromise;
    expect(stopped).toBe(true);
    expect(handle.stats().ticksCompleted).toBe(1);
    expect(timers.pendingCount).toBe(0); // no re-arm after stop
    await handle.stop(); // second stop resolves immediately
  });

  it("runImmediatelyOnStart fires one pass without waiting for the interval", async () => {
    const timers = new FakeTimers();
    let calls = 0;
    const handle = createDeletionWorkerScheduler({
      deps: { caseStore: new MemoryCaseStore(), deletionStore: new MemoryDeletionRequestStore() },
      organizationIds: [TENANT_A],
      intervalMs: 60_000,
      random: () => 0.5,
      timers,
      runImmediatelyOnStart: true,
      runOnce: () => {
        calls += 1;
        return Promise.resolve(EMPTY_SUMMARY);
      },
    });

    handle.start();
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(timers.delays).toEqual([60_000]); // the following tick is armed normally
    await handle.stop();
  });
});

describe("deletion register CAS seam: signer rotation acceptance", () => {
  const OLD_KEYS = generateSigningKeyPair();
  const NEW_KEYS = generateSigningKeyPair();

  it("worker issues with the rotated signer; old certs verify under [old,new], not under either alone", async () => {
    const caseStore = new MemoryCaseStore();
    const deletionStore = new MemoryDeletionRequestStore();
    const a = await seedCase(caseStore, TENANT_A);
    const idA = await verifiedEntry(deletionStore, TENANT_A, a.record.id);
    const b = await seedCase(caseStore, TENANT_A);
    const idB = await verifiedEntry(deletionStore, TENANT_A, b.record.id);

    const oldOutcome = await purgeDeletionRequest(
      { caseStore, deletionStore, certificateSigner: { keys: OLD_KEYS, keyLabel: "test-pinned-old" } },
      { organizationId: TENANT_A, deletionId: idA, atISO: T2 },
    );
    const newOutcome = await purgeDeletionRequest(
      { caseStore, deletionStore, certificateSigner: { keys: NEW_KEYS, keyLabel: "test-pinned-new" } },
      { organizationId: TENANT_A, deletionId: idB, atISO: T2 },
    );
    if (oldOutcome.kind !== "purged" || oldOutcome.certificate === undefined) throw new Error("old purge failed");
    if (newOutcome.kind !== "purged" || newOutcome.certificate === undefined) throw new Error("new purge failed");
    const certOld = oldOutcome.certificate;
    const certNew = newOutcome.certificate;
    expect(certOld.keyLabel).toBe("test-pinned-old");
    expect(certOld.publicKey).toBe(OLD_KEYS.publicKeyPem);
    expect(certNew.keyLabel).toBe("test-pinned-new");
    expect(certNew.publicKey).toBe(NEW_KEYS.publicKeyPem);

    const both = [OLD_KEYS.publicKeyPem, NEW_KEYS.publicKeyPem];
    // Rotation window: a verifier trusting both keys accepts retired and current.
    expect(verifyDeletionCertificate(certOld, both)).toBe(true);
    expect(verifyDeletionCertificate(certNew, both)).toBe(true);
    // Either single-key trust set rejects the other generation.
    expect(verifyDeletionCertificate(certOld, [NEW_KEYS.publicKeyPem])).toBe(false);
    expect(verifyDeletionCertificate(certNew, [OLD_KEYS.publicKeyPem])).toBe(false);
    // Embedded-key self-verification (the PR3 default) still holds for both.
    expect(verifyDeletionCertificate(certOld)).toBe(true);
    expect(verifyDeletionCertificate(certNew)).toBe(true);
    // The register still serves the retired-key certificate after rotation.
    expect(await deletionStore.getCertificate(TENANT_A, idA)).toEqual(certOld);
  });

  it("replay under a rotated trust set applies new certs and ignores retired-key certs", async () => {
    async function restoredWithCerts(): Promise<{ store: MemoryCaseStore; certs: ReturnType<typeof issueDeletionCertificate>[]; seededIds: string[] }> {
      const store = new MemoryCaseStore();
      const first = await seedCase(store, TENANT_A);
      const second = await seedCase(store, TENANT_A);
      const cert = (seededId: string, keys: typeof OLD_KEYS, label: string) =>
        issueDeletionCertificate(
          {
            requestId: createUuidV4(),
            caseRefHash: deletionCaseIdDigest(TENANT_A, seededId),
            orgId: TENANT_A,
            purgedAt: T2,
            tombstoneDigest: "b".repeat(64),
            counts: ZERO_COUNTS,
          },
          keys,
          label,
        );
      return {
        store,
        certs: [cert(first.record.id, OLD_KEYS, "test-pinned-old"), cert(second.record.id, NEW_KEYS, "test-pinned-new")],
        seededIds: [first.record.id, second.record.id],
      };
    }

    // Trust window holding both keys: both generations replay.
    const both = await restoredWithCerts();
    const replayBoth = await applyTombstonesOnRestore(both.store, both.certs, {
      trustedPublicKeys: [OLD_KEYS.publicKeyPem, NEW_KEYS.publicKeyPem],
    });
    expect(replayBoth.replayedCount).toBe(2);
    for (const id of both.seededIds) {
      expect(await both.store.get(id)).toBeUndefined();
    }

    // Trust window holding only the new key: the retired-key cert is ignored
    // (case stays live with its marker), the new-key cert replays.
    const rotated = await restoredWithCerts();
    const replayNewOnly = await applyTombstonesOnRestore(rotated.store, rotated.certs, {
      trustedPublicKeys: [NEW_KEYS.publicKeyPem],
    });
    expect(replayNewOnly.replayedCount).toBe(1);
    expect(rotated.certs[0]).toBeDefined();
    expect(replayNewOnly.outcomes[0]).toMatchObject({ kind: "ignored", reason: "invalid_certificate" });
    expect(replayNewOnly.outcomes[1]).toMatchObject({ kind: "replayed" });
    expect((await rotated.store.get(rotated.seededIds[0]!))?.transcriptOriginal).toBe(MARKER);
    expect(await rotated.store.get(rotated.seededIds[1]!)).toBeUndefined();
  });
});

describe("deletion register CAS conformance (memory + JSON reference semantics)", () => {
  let folder = "";
  let jsonCounter = 0;
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "vc-api-cas-"));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  const factories: ReadonlyArray<{
    readonly name: string;
    readonly make: () => CasStore;
  }> = [
    { name: "memory", make: () => new MemoryDeletionRequestStore() },
    {
      name: "json",
      make: () => new JsonFileDeletionRequestStore(pathToFileURL(join(folder, `cas-${jsonCounter++}.json`))),
    },
  ];

  function createInput(caseId: string, organizationId: string = TENANT_A) {
    return { organizationId, caseId, subjectRef, reasonCode: "subject_request" as const, requestedAtISO: T0 };
  }

  for (const { name, make } of factories) {
    describe(name, () => {
      it("createIdempotent reports insertion once and returns the winner afterwards", async () => {
        const store = make();
        const caseId = createCaseId();
        const first = await store.createIdempotent(createInput(caseId));
        expect(first.created).toBe(true);
        expect(first.record.state).toBe("requested");
        const duplicate = await store.createIdempotent(createInput(caseId));
        expect(duplicate.created).toBe(false);
        expect(duplicate.record.id).toBe(first.record.id);
      });

      it("verifyCas applies only from the expected state; conflicts and cross-tenant are values", async () => {
        const store = make();
        const { record } = await store.createIdempotent(createInput(createCaseId()));

        const wrongExpectation = await store.verifyCas(TENANT_A, record.id, {
          expectedStates: ["verified"],
          atISO: T1,
          verifiedByRef,
        });
        expect(wrongExpectation).toEqual({ applied: false, reason: "conflict", currentState: "requested" });

        const applied = await store.verifyCas(TENANT_A, record.id, {
          expectedStates: ["requested"],
          atISO: T1,
          verifiedByRef,
        });
        expect(applied.applied).toBe(true);
        if (!applied.applied) throw new Error("unreachable");
        expect(applied.record.state).toBe("verified");

        const repeat = await store.verifyCas(TENANT_A, record.id, {
          expectedStates: ["requested"],
          atISO: T1,
          verifiedByRef,
        });
        expect(repeat).toEqual({ applied: false, reason: "conflict", currentState: "verified" });

        // Cross-tenant and unknown are indistinguishable and leak no state.
        const crossTenant = await store.verifyCas(TENANT_B, record.id, {
          expectedStates: ["requested"],
          atISO: T1,
          verifiedByRef,
        });
        expect(crossTenant).toEqual({ applied: false, reason: "not_found" });
        const unknown = await store.verifyCas(TENANT_A, createUuidV4(), {
          expectedStates: ["requested"],
          atISO: T1,
          verifiedByRef,
        });
        expect(unknown).toEqual({ applied: false, reason: "not_found" });
      });

      it("beginPurgingCas/completePurgeCas chain applies once, then conflicts at purged", async () => {
        const store = make();
        const { record } = await store.createIdempotent(createInput(createCaseId()));
        await store.verify(TENANT_A, record.id, { atISO: T1, verifiedByRef });

        const begun = await store.beginPurgingCas(TENANT_A, record.id, {
          expectedStates: ["verified"],
          atISO: T2,
        });
        expect(begun.applied).toBe(true);

        const completed = await store.completePurgeCas(TENANT_A, record.id, {
          expectedStates: ["purging"],
          atISO: T3,
          manifestDigest: "b".repeat(64),
        });
        expect(completed.applied).toBe(true);
        if (!completed.applied) throw new Error("unreachable");
        expect(completed.record.state).toBe("purged");

        const repeatComplete = await store.completePurgeCas(TENANT_A, record.id, {
          expectedStates: ["purging"],
          atISO: T3,
          manifestDigest: "b".repeat(64),
        });
        expect(repeatComplete).toEqual({ applied: false, reason: "conflict", currentState: "purged" });
        const repeatBegin = await store.beginPurgingCas(TENANT_A, record.id, {
          expectedStates: ["verified"],
          atISO: T3,
        });
        expect(repeatBegin).toEqual({ applied: false, reason: "conflict", currentState: "purged" });
      });

      it("completePurgeCas stores a bound certificate atomically and refuses a tampered one", async () => {
        const store = make();
        const pinned = generateSigningKeyPair();
        const caseId = createCaseId();
        const { record } = await store.createIdempotent(createInput(caseId));
        await store.verify(TENANT_A, record.id, { atISO: T1, verifiedByRef });
        await store.beginPurging(TENANT_A, record.id, { atISO: T2 });
        const payload = {
          requestId: record.id,
          caseRefHash: deletionCaseIdDigest(TENANT_A, caseId),
          orgId: TENANT_A,
          purgedAt: T3,
          tombstoneDigest: "b".repeat(64),
          counts: ZERO_COUNTS,
        };
        const certificate = issueDeletionCertificate(payload, pinned, "test-cas-pinned");

        const tampered = { ...certificate, counts: { ...ZERO_COUNTS, facts: 9 } };
        await expect(
          store.completePurgeCas(TENANT_A, record.id, { expectedStates: ["purging"], atISO: T3, certificate: tampered }),
        ).rejects.toMatchObject({ code: "invalid_request" });
        expect((await store.get(TENANT_A, record.id))?.state).toBe("purging");
        expect(await store.getCertificate(TENANT_A, record.id)).toBeUndefined();

        const applied = await store.completePurgeCas(TENANT_A, record.id, {
          expectedStates: ["purging"],
          atISO: T3,
          certificate,
        });
        expect(applied.applied).toBe(true);
        expect(await store.getCertificate(TENANT_A, record.id)).toEqual(certificate);
      });

      it("legal-hold CAS pins the pre-hold state on release", async () => {
        const store = make();
        const { record } = await store.createIdempotent(createInput(createCaseId()));
        await store.verify(TENANT_A, record.id, { atISO: T1, verifiedByRef });

        const held = await store.placeLegalHoldCas(TENANT_A, record.id, {
          expectedStates: ["verified"],
          atISO: T2,
          reasonCode: "litigation",
        });
        expect(held.applied).toBe(true);

        const wrongResume = await store.releaseLegalHoldCas(TENANT_A, record.id, {
          expectedStates: ["legal_hold_paused"],
          expectedPreHoldState: "requested",
          atISO: T3,
        });
        expect(wrongResume).toEqual({ applied: false, reason: "conflict", currentState: "legal_hold_paused" });

        const released = await store.releaseLegalHoldCas(TENANT_A, record.id, {
          expectedStates: ["legal_hold_paused"],
          expectedPreHoldState: "verified",
          atISO: T3,
        });
        expect(released.applied).toBe(true);
        if (!released.applied) throw new Error("unreachable");
        expect(released.record.state).toBe("verified");
      });

      it("rejectCas is terminal: later verifyCas conflicts at rejected", async () => {
        const store = make();
        const { record } = await store.createIdempotent(createInput(createCaseId()));
        const rejected = await store.rejectCas(TENANT_A, record.id, { expectedStates: ["requested"], atISO: T1 });
        expect(rejected.applied).toBe(true);
        const verify = await store.verifyCas(TENANT_A, record.id, {
          expectedStates: ["requested"],
          atISO: T1,
          verifiedByRef,
        });
        expect(verify).toEqual({ applied: false, reason: "conflict", currentState: "rejected" });
      });

      it("claimDueForPurge returns due rows across tenants oldest-first, capped, without mutating", async () => {
        const store = make();
        const mk = async (organizationId: string, verifyIt: boolean, beginIt: boolean) => {
          const { record } = await store.createIdempotent(createInput(createCaseId(), organizationId));
          if (verifyIt) {
            await store.verify(organizationId, record.id, { atISO: T1, verifiedByRef });
          }
          if (beginIt) {
            await store.beginPurging(organizationId, record.id, { atISO: T2 });
          }
          return record.id;
        };
        const verifiedA = await mk(TENANT_A, true, false);
        const purgingA = await mk(TENANT_A, true, true);
        const requestedA = await mk(TENANT_A, false, false);
        const verifiedB = await mk(TENANT_B, true, false);

        const due = await store.claimDueForPurge([TENANT_A, TENANT_B]);
        expect(new Set(due.map((r) => r.id))).toEqual(new Set([verifiedA, purgingA, verifiedB]));
        expect(due.map((r) => r.id)).not.toContain(requestedA);
        expect((await store.claimDueForPurge([TENANT_A, TENANT_B], { limit: 2 })).length).toBe(2);
        expect((await store.claimDueForPurge([TENANT_A], { states: ["requested"] })).map((r) => r.id)).toEqual([
          requestedA,
        ]);
        // Claiming changes nothing; beginPurgingCas is the transition.
        expect((await store.get(TENANT_A, verifiedA))?.state).toBe("verified");
        expect((await store.get(TENANT_A, purgingA))?.state).toBe("purging");
        await expect(store.claimDueForPurge([TENANT_A], { limit: 0 })).rejects.toMatchObject({
          code: "invalid_request",
        });
      });
    });
  }
});
