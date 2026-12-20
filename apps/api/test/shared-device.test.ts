import { scanForPhi, type CaseRecord, type TenantRole } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { auditLedgerFor, createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = ["synthetic", "jwt", "secret", "0123456789abcdef"].join("-");
const NOW_MS = Date.parse("2026-12-19T10:00:00.000Z");
const NOW_ISO = "2026-12-19T10:00:00.000Z";
const PATIENT_A = "synthetic-patient-a";
const PATIENT_B = "synthetic-patient-b";
const TRANSCRIPT_MARKER = "SYNTHETIC-SHARED-DEVICE-TRANSCRIPT-MARKER";

function headers(subjectId: string, roles: readonly TenantRole[] = ["patient"], organizationId = "org-a"): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, subjectId, roles, expiresAt: Math.floor(NOW_MS / 1000) + 3600 })}`,
  };
}

function setup() {
  const store = new MemoryCaseStore();
  const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store, now: () => NOW_MS });
  return { app, store };
}

function caseWithTranscript(): CaseRecord {
  return { ...makeSyntheticCase(), transcriptOriginal: TRANSCRIPT_MARKER };
}

async function createAs(app: ReturnType<typeof createApp>, subjectId: string, record = caseWithTranscript()) {
  const response = await app.request("/v1/cases", {
    method: "POST",
    headers: headers(subjectId),
    body: JSON.stringify(record),
  });
  expect(response.status).toBe(201);
  return record;
}

async function ledgerActions(app: ReturnType<typeof createApp>): Promise<string[]> {
  const ledger = auditLedgerFor(app);
  expect(ledger).toBeDefined();
  return (await ledger!.entriesFor("org-a")).map((entry) => entry.action);
}

describe("shared-device subject-scoped export and wipe (live mode)", () => {
  it("exports only the caller's own subject data and audits the access with no PHI", async () => {
    const { app } = setup();
    const own = await createAs(app, PATIENT_A);
    const foreign = await createAs(app, PATIENT_B);

    const response = await app.request("/v1/me/export", { headers: headers(PATIENT_A) });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { exportedAtISO: string; cases: CaseRecord[] };
    expect(body.exportedAtISO).toBe(NOW_ISO);
    expect(body.cases.map((record) => record.id)).toEqual([own.id]);
    expect(JSON.stringify(body)).not.toContain(foreign.id);

    const entries = await auditLedgerFor(app)!.entriesFor("org-a");
    const access = entries.find((entry) => entry.action === "subject_access");
    expect(access).toEqual(
      expect.objectContaining({
        actorId: PATIENT_A,
        metadata: { case_count: 1, exported: true },
      }),
    );
    expect(JSON.stringify(entries)).not.toContain(TRANSCRIPT_MARKER);
    // Machine-minted 64-hex hashes and UUIDs can contain 10-15 digit runs; scan structural content only.
    const scanTarget = entries.map(({ hash: _hash, prevHash: _prev, eventId: _eventId, caseId: _caseId, ...rest }) => rest);
    expect(scanForPhi(JSON.stringify(scanTarget)).clean).toBe(true);
    expect(await auditLedgerFor(app)!.verify("org-a")).toEqual(expect.objectContaining({ ok: true }));
  });

  it("deletes all of the caller's subject cases only and records a wipe ledger entry", async () => {
    const { app, store } = setup();
    const ownA1 = await createAs(app, PATIENT_A);
    const ownA2 = await createAs(app, PATIENT_A);
    const foreignB = await createAs(app, PATIENT_B);

    const wipe = await app.request("/v1/me/data", { method: "DELETE", headers: headers(PATIENT_A) });
    expect(wipe.status).toBe(200);
    expect(await wipe.json()).toEqual({ deletedCount: 2 });

    expect(await store.get(ownA1.id)).toBeUndefined();
    expect(await store.get(ownA2.id)).toBeUndefined();
    expect(await store.get(foreignB.id)).toBeDefined();

    const listA = await (await app.request("/v1/cases", { headers: headers(PATIENT_A) })).json();
    expect(listA.items).toEqual([]);
    const listB = await (await app.request("/v1/cases", { headers: headers(PATIENT_B) })).json();
    expect(listB.items.map((item: { id: string }) => item.id)).toEqual([foreignB.id]);

    const entries = await auditLedgerFor(app)!.entriesFor("org-a");
    expect(entries.find((entry) => entry.action === "subject_wipe")).toEqual(
      expect.objectContaining({ actorId: PATIENT_A, metadata: { case_count: 2, started: true } }),
    );
    expect(JSON.stringify(entries)).not.toContain(TRANSCRIPT_MARKER);
    expect(await auditLedgerFor(app)!.verify("org-a")).toEqual(expect.objectContaining({ ok: true }));
  });

  it("records subject_access_denied when a subject tries to read another subject's case", async () => {
    const { app } = setup();
    const own = await createAs(app, PATIENT_A);
    expect((await app.request(`/v1/cases/${own.id}`, { headers: headers(PATIENT_B) })).status).toBe(404);

    const entries = await auditLedgerFor(app)!.entriesFor("org-a");
    const denied = entries.filter((entry) => entry.action === "subject_access_denied");
    expect(denied).toHaveLength(1);
    expect(denied[0]).toEqual(
      expect.objectContaining({ actorId: PATIENT_B, metadata: { subject_bound: true } }),
    );
    expect(JSON.stringify(denied)).not.toContain(own.id);
    expect(JSON.stringify(denied)).not.toContain(PATIENT_A);
  });

  it("refuses unauthenticated export/wipe/handover and never exposes data", async () => {
    const { app } = setup();
    await createAs(app, PATIENT_A);
    for (const [method, path] of [
      ["GET", "/v1/me/export"],
      ["DELETE", "/v1/me/data"],
      ["POST", "/v1/device/lock"],
      ["POST", "/v1/device/handover"],
      ["GET", "/v1/me/proxy-consent"],
    ] as const) {
      const response = await app.request(path, { method });
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(await response.text()).not.toContain(TRANSCRIPT_MARKER);
    }
  });
});

describe("shared-device lock/handover audit and isolation", () => {
  it("locks and hands over A -> lock -> B with handover ledger entries and no A data for B", async () => {
    const { app } = setup();
    const aCase = await createAs(app, PATIENT_A);
    const bCase = await createAs(app, PATIENT_B);

    expect((await app.request("/v1/device/lock", { method: "POST", headers: headers(PATIENT_A) })).status).toBe(204);

    // Handover requires explicit lock + previous-subject-cleared flags.
    const missingFlags = await app.request("/v1/device/handover", {
      method: "POST",
      headers: headers(PATIENT_B),
      body: JSON.stringify({ locked: true }),
    });
    expect(missingFlags.status).toBe(400);

    const handover = await app.request("/v1/device/handover", {
      method: "POST",
      headers: headers(PATIENT_B),
      body: JSON.stringify({ locked: true, previousSubjectCleared: true }),
    });
    expect(handover.status).toBe(204);

    const bExport = await (await app.request("/v1/me/export", { headers: headers(PATIENT_B) })).json();
    expect(bExport.cases.map((record: CaseRecord) => record.id)).toEqual([bCase.id]);
    expect(JSON.stringify(bExport)).not.toContain(aCase.id);
    expect((await app.request(`/v1/cases/${aCase.id}`, { headers: headers(PATIENT_B) })).status).toBe(404);

    const actions = await ledgerActions(app);
    expect(actions).toEqual(
      expect.arrayContaining(["device_lock", "device_handover", "subject_access", "subject_access_denied"]),
    );
    const handoverEntry = (await auditLedgerFor(app)!.entriesFor("org-a")).find(
      (entry) => entry.action === "device_handover",
    );
    expect(handoverEntry).toEqual(
      expect.objectContaining({
        actorId: PATIENT_B,
        route: "POST /v1/device/handover",
        metadata: { locked: true, previous_subject_cleared: true },
      }),
    );
    expect(await auditLedgerFor(app)!.verify("org-a")).toEqual(expect.objectContaining({ ok: true }));
  });
});

describe("caregiver proxy and minor guardian consent flags", () => {
  it("stores caregiver proxy consent only with explicit subject-granted flags and audits it", async () => {
    const { app } = setup();
    for (const bad of [
      { kind: "caregiver_proxy", caregiverId: "synthetic-caregiver", explicitConsent: false, grantedBySubject: true },
      { kind: "caregiver_proxy", caregiverId: "synthetic-caregiver", explicitConsent: true, grantedBySubject: false },
    ]) {
      const response = await app.request("/v1/me/proxy-consent", {
        method: "POST",
        headers: headers(PATIENT_A),
        body: JSON.stringify(bad),
      });
      expect(response.status).toBe(400);
    }

    const created = await app.request("/v1/me/proxy-consent", {
      method: "POST",
      headers: headers(PATIENT_A),
      body: JSON.stringify({
        kind: "caregiver_proxy",
        caregiverId: "synthetic-caregiver",
        explicitConsent: true,
        grantedBySubject: true,
      }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { consent: { subjectId: string; explicitConsent: boolean; grantedBySubject: boolean } };
    expect(body.consent).toEqual(
      expect.objectContaining({ subjectId: PATIENT_A, explicitConsent: true, grantedBySubject: true }),
    );

    const own = await (await app.request("/v1/me/proxy-consent", { headers: headers(PATIENT_A) })).json();
    expect(own.caregiver).toHaveLength(1);
    const other = await (await app.request("/v1/me/proxy-consent", { headers: headers(PATIENT_B) })).json();
    expect(other).toEqual({ caregiver: [], minor: [] });

    const entries = await auditLedgerFor(app)!.entriesFor("org-a");
    expect(entries.find((entry) => entry.action === "caregiver_proxy_consent")).toEqual(
      expect.objectContaining({ actorId: PATIENT_A, metadata: { explicit: true, granted_by_subject: true, has_expiry: false } }),
    );
  });

  it("stores minor guardian consent only with explicit guardian consent and assent, and refuses adults", async () => {
    const { app } = setup();
    const base = {
      kind: "minor_guardian",
      subjectId: "synthetic-minor",
      dateOfBirth: "2015-06-01",
      guardianConsent: true,
      minorAssent: true,
      explicitConsent: true,
    };
    for (const [field, value] of [
      ["explicitConsent", false],
      ["guardianConsent", false],
      ["minorAssent", false],
    ] as const) {
      const response = await app.request("/v1/me/proxy-consent", {
        method: "POST",
        headers: headers(PATIENT_A),
        body: JSON.stringify({ ...base, [field]: value }),
      });
      expect(response.status, field).toBe(400);
    }
    const adult = await app.request("/v1/me/proxy-consent", {
      method: "POST",
      headers: headers(PATIENT_A),
      body: JSON.stringify({ ...base, dateOfBirth: "2000-01-01" }),
    });
    expect(adult.status).toBe(400);

    const created = await app.request("/v1/me/proxy-consent", {
      method: "POST",
      headers: headers(PATIENT_A),
      body: JSON.stringify(base),
    });
    expect(created.status).toBe(201);
    const own = await (await app.request("/v1/me/proxy-consent", { headers: headers(PATIENT_A) })).json();
    expect(own.minor).toHaveLength(1);
    expect(own.minor[0]).toEqual(expect.objectContaining({ guardianId: PATIENT_A, subjectId: "synthetic-minor" }));
    const other = await (await app.request("/v1/me/proxy-consent", { headers: headers(PATIENT_B) })).json();
    expect(other.minor).toEqual([]);

    const entries = await auditLedgerFor(app)!.entriesFor("org-a");
    expect(entries.find((entry) => entry.action === "minor_guardian_consent")).toEqual(
      expect.objectContaining({ actorId: PATIENT_A, metadata: { explicit: true, guardian_consent: true, minor_assent: true } }),
    );
  });
});
