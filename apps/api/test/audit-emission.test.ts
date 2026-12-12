import { createCaseId, createConsentId, type AuditEvent, type CaseRecord, type TenantRole } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp, platformAuditEventsFor } from "../src/app.js";
import type { PlatformAuditEvent } from "../src/audit/platform-audit.js";
import { signJwtForTests, type TestJwtOptions } from "../src/middleware/auth.js";
import { MemoryCaseStore } from "../src/store/case-store.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW_ISO = "2026-11-30T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const SUBJECT = "synthetic-patient-subject";
const TRANSCRIPT_MARKER = "SYNTHETIC-TRANSCRIPT-MARKER";
const CONSENT_TEXT_MARKER = "SYNTHETIC-CONSENT-TEXT-MARKER";

const consent = (kind: "microphone" | "camera" | "cloud_processing", granted: boolean, id = createConsentId()) => ({
  id,
  kind,
  granted,
  recordedAtISO: "2026-11-18T10:00:00.000Z",
  language: "en",
  textVersion: CONSENT_TEXT_MARKER,
});

function makeCase(consents: CaseRecord["consents"] = [consent("microphone", true), consent("cloud_processing", true)]): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: "2026-11-18T10:00:00.000Z",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents,
    answers: [],
    transcriptOriginal: TRANSCRIPT_MARKER,
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}

function token(roles: readonly TenantRole[] = ["patient"], overrides: Partial<TestJwtOptions> = {}): string {
  return signJwtForTests({
    secret: SECRET,
    organizationId: "org-a",
    subjectId: SUBJECT,
    roles,
    expiresAt: Math.floor(NOW_MS / 1000) + 300,
    ...overrides,
  });
}

function headers(roles?: readonly TenantRole[], overrides?: Partial<TestJwtOptions>): HeadersInit {
  return { "content-type": "application/json", authorization: `Bearer ${token(roles, overrides)}` };
}

/** Every emitted event must be structural only: no clinical free text, no before/after/factKey. */
function expectPhiFree(events: readonly unknown[]): void {
  const text = JSON.stringify(events);
  expect(text).not.toContain(TRANSCRIPT_MARKER);
  expect(text).not.toContain(CONSENT_TEXT_MARKER);
  for (const event of events as readonly AuditEvent[]) {
    expect(event.before).toBeUndefined();
    expect(event.after).toBeUndefined();
    expect(event.factKey).toBeUndefined();
    for (const value of Object.values(event.metadata ?? {})) {
      expect(typeof value === "number" || typeof value === "boolean").toBe(true);
    }
  }
}

function setup(sink?: (event: PlatformAuditEvent) => void) {
  const store = new MemoryCaseStore();
  const platform: PlatformAuditEvent[] = [];
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET },
    {
      store,
      now: () => NOW_MS,
      platformAudit: (event: PlatformAuditEvent) => {
        platform.push(event);
        sink?.(event);
      },
    },
  );
  return { app, store, platform };
}

const post = (body: unknown, roles?: readonly TenantRole[]): RequestInit => ({
  method: "POST",
  headers: headers(roles),
  body: JSON.stringify(body),
});

describe("case create / consent emission on POST /v1/cases", () => {
  it("emits case_created and consent_granted with the verified actor and no clinical text", async () => {
    const { app, store } = setup();
    const record = makeCase();

    const response = await app.request("/v1/cases", post(record));

    expect(response.status).toBe(201);
    const stored = await store.get(record.id);
    expect(stored?.clinicianStatus).toBe("needs_review");
    expect(stored?.auditEvents.map((event) => event.action)).toEqual(["case_created", "consent_granted"]);
    expect(stored?.auditEvents[0]).toEqual(
      expect.objectContaining({
        actorType: "patient",
        actorId: SUBJECT,
        action: "case_created",
        caseId: record.id,
        atISO: NOW_ISO,
        metadata: { created: true },
      }),
    );
    expect(stored?.auditEvents[1]).toEqual(
      expect.objectContaining({
        actorType: "patient",
        actorId: SUBJECT,
        action: "consent_granted",
        metadata: { microphone: true, cloud_processing: true },
      }),
    );
    expectPhiFree(stored?.auditEvents ?? []);
  });

  it("is idempotent: a re-POST emits case_updated only, never a second consent_granted", async () => {
    const { app, store } = setup();
    const record = makeCase();
    expect((await app.request("/v1/cases", post(record))).status).toBe(201);

    const second = await app.request("/v1/cases", post(record));

    expect(second.status).toBe(200);
    const actions = (await store.get(record.id))?.auditEvents.map((event) => event.action) ?? [];
    expect(actions).toEqual(["case_created", "consent_granted", "case_updated"]);
  });

  it("emits consent_withdrawn when a granted kind is withdrawn by a new record", async () => {
    const { app, store } = setup();
    const record = makeCase([consent("cloud_processing", true)]);
    await app.request("/v1/cases", post(record));

    const withdrawn = { ...record, consents: [...record.consents, consent("cloud_processing", false)] };
    expect((await app.request("/v1/cases", post(withdrawn))).status).toBe(200);

    const event = (await store.get(record.id))?.auditEvents.find((item) => item.action === "consent_withdrawn");
    expect(event).toEqual(
      expect.objectContaining({ actorId: SUBJECT, action: "consent_withdrawn", metadata: { cloud_processing: true } }),
    );
    expectPhiFree((await store.get(record.id))?.auditEvents ?? []);
  });

  it("emits consent_withdrawn when a previously granted consent record disappears", async () => {
    const { app, store } = setup();
    const record = makeCase([consent("microphone", true)]);
    await app.request("/v1/cases", post(record));

    expect((await app.request("/v1/cases", post({ ...record, consents: [] }))).status).toBe(200);

    const event = (await store.get(record.id))?.auditEvents.find((item) => item.action === "consent_withdrawn");
    expect(event?.metadata).toEqual({ microphone: true });
  });

  it("fails closed on create when the audit append throws: no 2xx", async () => {
    class ThrowingAuditStore extends MemoryCaseStore {
      async appendAudit(): Promise<void> {
        throw new Error("synthetic audit failure");
      }
    }
    const store = new ThrowingAuditStore();
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store, now: () => NOW_MS });
    const record = makeCase();

    const response = await app.request("/v1/cases", post(record));

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(TRANSCRIPT_MARKER);
  });
});

describe("FHIR export emission", () => {
  it("appends export_fhir before returning the bundle and preserves clinicianStatus", async () => {
    const { app, store } = setup();
    const record = makeCase();
    await store.upsert(record, "org-a");

    const response = await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(["clinician"]) });

    expect(response.status).toBe(200);
    expect(((await response.json()) as { resourceType: string }).resourceType).toBe("Bundle");
    const stored = await store.get(record.id);
    expect(stored?.clinicianStatus).toBe("needs_review");
    expect(stored?.auditEvents).toEqual([
      expect.objectContaining({
        actorType: "clinician",
        actorId: SUBJECT,
        action: "export_fhir",
        caseId: record.id,
        atISO: NOW_ISO,
        metadata: { export_fhir: true },
      }),
    ]);
    expectPhiFree(stored?.auditEvents ?? []);
  });

  it("fails closed: a throwing audit append returns no bundle", async () => {
    class ThrowingAuditStore extends MemoryCaseStore {
      async appendAudit(): Promise<void> {
        throw new Error("synthetic audit failure");
      }
    }
    const store = new ThrowingAuditStore();
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store, now: () => NOW_MS });
    const record = makeCase();
    await store.upsert(record, "org-a");

    const response = await app.request(`/v1/cases/${record.id}/fhir`, { headers: headers(["clinician"]) });

    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("Bundle");
    expect(text).not.toContain(TRANSCRIPT_MARKER);
  });
});

describe("case deletion emission (platform sink, before the case is removed)", () => {
  it("emits case_deleted to the platform sink, then deletes", async () => {
    const { app, store, platform } = setup();
    const record = makeCase();
    // P0-1: bind the case to the deleting subject (an unbound legacy case is not deletable by a patient).
    await store.upsert(record, "org-a", SUBJECT);

    const response = await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers() });

    expect(response.status).toBe(204);
    expect(platform).toEqual([
      expect.objectContaining({
        actorType: "patient",
        actorId: SUBJECT,
        action: "case_deleted",
        organizationId: "org-a",
        caseId: record.id,
        atISO: NOW_ISO,
        route: "DELETE /v1/cases/{id}",
        metadata: { case_deleted: true },
      }),
    ]);
    expect(JSON.stringify(platform)).not.toContain(TRANSCRIPT_MARKER);
    expect(JSON.stringify(platform)).not.toContain(CONSENT_TEXT_MARKER);
    expect(await store.get(record.id)).toBeUndefined();
  });

  it("fails closed: a throwing platform sink aborts the deletion", async () => {
    const store = new MemoryCaseStore();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      {
        store,
        now: () => NOW_MS,
        platformAudit: () => {
          throw new Error("synthetic sink failure");
        },
      },
    );
    const record = makeCase();
    await store.upsert(record, "org-a", SUBJECT);

    const response = await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers() });

    expect(response.status).toBe(500);
    expect(await store.get(record.id)).toBeDefined();
  });

  it("collects platform events in memory by default", async () => {
    const store = new MemoryCaseStore();
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store, now: () => NOW_MS });
    const record = makeCase();
    await store.upsert(record, "org-a", SUBJECT);

    await app.request(`/v1/cases/${record.id}`, { method: "DELETE", headers: headers() });

    expect(platformAuditEventsFor(app).map((event) => event.action)).toEqual(["case_deleted"]);
  });
});

describe("authn_failed emission at the tenant middleware", () => {
  const generic401 = {
    error: { code: "unauthenticated", message: "A verified bearer token is required for this request." },
  };

  async function expectAuthnFailed(
    request: RequestInit,
    reason: "expired" | "bad_signature" | "wrong_issuer" | "malformed",
    secretLeak?: string,
  ): Promise<void> {
    const { app, platform } = setup();
    const response = await app.request("/v1/cases", request);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(generic401);
    expect(platform).toHaveLength(1);
    const [event] = platform;
    expect(event).toEqual(
      expect.objectContaining({
        actorType: "system",
        actorId: "unauthenticated",
        action: "authn_failed",
        atISO: NOW_ISO,
        route: "GET /v1/cases",
        metadata: {
          expired: reason === "expired",
          bad_signature: reason === "bad_signature",
          wrong_issuer: reason === "wrong_issuer",
          malformed: reason === "malformed",
        },
      }),
    );
    expect(event?.organizationId).toBeUndefined();
    expect(event?.caseId).toBeUndefined();
    if (secretLeak !== undefined) {
      expect(JSON.stringify(platform)).not.toContain(secretLeak);
    }
  }

  it("records malformed for a missing Authorization header, response unchanged", async () => {
    await expectAuthnFailed({ headers: {} }, "malformed");
  });

  it("records expired for an expired token without leaking it", async () => {
    const expired = token(["patient"], { expiresAt: Math.floor(NOW_MS / 1000) - 10 });
    await expectAuthnFailed({ headers: { authorization: `Bearer ${expired}` } }, "expired", expired);
  });

  it("records bad_signature for a token signed with another secret", async () => {
    const forged = token(["patient"], { secret: "synthetic-other-secret-0123456789" });
    await expectAuthnFailed({ headers: { authorization: `Bearer ${forged}` } }, "bad_signature", forged);
  });

  it("records wrong_issuer for a token from another issuer", async () => {
    const wrongIssuer = token(["patient"], { issuer: "other-issuer" });
    await expectAuthnFailed({ headers: { authorization: `Bearer ${wrongIssuer}` } }, "wrong_issuer", wrongIssuer);
  });

  it("records malformed when verified claims cannot form a tenant context (existing 403 body unchanged)", async () => {
    const { app, platform } = setup();
    const noOrg = token(["patient"], { organizationId: "" });

    const response = await app.request("/v1/cases", { headers: { authorization: `Bearer ${noOrg}` } });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: "tenant_context_required", message: "A tenant context is required for this request.", fields: ["tenant"] },
    });
    expect(platform).toHaveLength(1);
    expect(platform[0]?.metadata).toEqual({
      expired: false,
      bad_signature: false,
      wrong_issuer: false,
      malformed: true,
    });
    expect(JSON.stringify(platform)).not.toContain(noOrg);
  });

  it("keeps the generic 401 even when the audit sink throws (fail-open for rejections)", async () => {
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      {
        now: () => NOW_MS,
        platformAudit: () => {
          throw new Error("synthetic sink failure");
        },
      },
    );

    const response = await app.request("/v1/cases");

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(generic401);
  });
});
