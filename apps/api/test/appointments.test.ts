import {
  createUuidV4,
  toFhirAppointment,
  type AppointmentRecordV1,
  type TenantRole,
} from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryAppointmentStore } from "../src/appointments/store.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { signJwtForTests } from "../src/middleware/auth.js";

// Every value here is synthetic. No real patient data is used.
const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const START = "2026-12-20T10:00:00.000Z";
const END = "2026-12-20T10:30:00.000Z";

function token(organizationId: string, roles: readonly TenantRole[], subjectId: string): string {
  return signJwtForTests({ secret: SECRET, organizationId, roles, subjectId });
}

function headers(organizationId: string, roles: readonly TenantRole[], subjectId: string): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${token(organizationId, roles, subjectId)}`,
  };
}

const patientA = (org = "org-a"): HeadersInit => headers(org, ["patient"], "patient-a");
const patientB = (): HeadersInit => headers("org-a", ["patient"], "patient-b");
const clinician1 = (): HeadersInit => headers("org-a", ["clinician"], "clinician-1");
const clinician2 = (): HeadersInit => headers("org-a", ["clinician"], "clinician-2");
const admin = (): HeadersInit => headers("org-a", ["org_admin"], "admin-1");
const support = (): HeadersInit => headers("org-a", ["support_readonly"], "support-1");

function setup(appointments = new MemoryAppointmentStore()) {
  return {
    appointments,
    app: createApp({ demoMode: false, jwtSecret: SECRET }, { store: new MemoryCaseStore(), appointments }),
  };
}

function bookBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { patientSubjectId: "patient-a", startsAt: START, endsAt: END, ...overrides };
}

function postJson(body: unknown, hdrs: HeadersInit): RequestInit {
  return { method: "POST", headers: hdrs, body: JSON.stringify(body) };
}

function makeRecord(overrides: Partial<AppointmentRecordV1> = {}): AppointmentRecordV1 {
  return {
    id: createUuidV4(),
    tenantId: "org-a",
    patientSubjectId: "patient-a",
    clinicianSubjectId: "clinician-1",
    startsAt: START,
    endsAt: END,
    status: "scheduled",
    source: "api",
    createdBy: "patient-a",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    ...overrides,
  };
}

describe("MemoryAppointmentStore", () => {
  it("scopes reads by tenant and answers tenantFor for the 404-vs-403 distinction", async () => {
    const store = new MemoryAppointmentStore();
    const record = makeRecord({ notes: "Synthetic private note" });
    await store.create(record);

    await expect(store.get(record.id, "org-a")).resolves.toEqual(record);
    await expect(store.get(record.id, "org-b")).resolves.toBeUndefined();
    await expect(store.get(createUuidV4(), "org-a")).resolves.toBeUndefined();
    await expect(store.tenantFor(record.id)).resolves.toBe("org-a");
    await expect(store.tenantFor(createUuidV4())).resolves.toBeUndefined();
    await expect(store.list({ tenantId: "org-b" })).resolves.toEqual([]);
  });

  it("rejects a duplicate id with conflict and returns defensive copies", async () => {
    const store = new MemoryAppointmentStore();
    const record = makeRecord();
    const created = await store.create(record);
    await expect(store.create(record)).rejects.toMatchObject({ code: "conflict", fields: ["id"] });

    created.patientSubjectId = "patient-b";
    await expect(store.get(record.id, "org-a")).resolves.toMatchObject({ patientSubjectId: "patient-a" });
  });

  it("lists by overlapping window and status, ordered by startsAt then id", async () => {
    const store = new MemoryAppointmentStore();
    const later = makeRecord({
      startsAt: "2026-12-20T11:00:00.000Z",
      endsAt: "2026-12-20T11:30:00.000Z",
    });
    const earlier = makeRecord({ patientSubjectId: "patient-b", clinicianSubjectId: "clinician-2" });
    const cancelled = makeRecord({
      patientSubjectId: "patient-c",
      clinicianSubjectId: undefined,
      status: "cancelled",
      startsAt: "2026-12-21T09:00:00.000Z",
      endsAt: "2026-12-21T09:30:00.000Z",
    });
    for (const record of [later, earlier, cancelled]) await store.create(record);

    await expect(store.list({ tenantId: "org-a" })).resolves.toEqual([earlier, later, cancelled]);
    await expect(
      store.list({ tenantId: "org-a", from: "2026-12-20T10:15:00.000Z", to: "2026-12-20T11:15:00.000Z" }),
    ).resolves.toEqual([earlier, later]);
    // Half-open window edge: a record ending exactly at `from` is outside the window.
    await expect(store.list({ tenantId: "org-a", from: END })).resolves.toEqual([later, cancelled]);
    await expect(store.list({ tenantId: "org-a", status: "cancelled" })).resolves.toEqual([cancelled]);
  });

  it("update throws not_found for unknown ids and tenant_access_denied on tenant mismatch", async () => {
    const store = new MemoryAppointmentStore();
    const record = makeRecord();
    await store.create(record);

    await expect(store.update(makeRecord({ id: createUuidV4() }))).rejects.toMatchObject({ code: "not_found" });
    await expect(store.update({ ...record, tenantId: "org-b" })).rejects.toMatchObject({
      code: "tenant_access_denied",
    });
    await expect(store.get(record.id, "org-a")).resolves.toEqual(record);
  });

  it("honest slots: overlapping active bookings for the same patient conflict and store nothing", async () => {
    const store = new MemoryAppointmentStore();
    const first = makeRecord();
    await store.create(first);

    // Overlapping the same patient's active appointment is refused, never snapped elsewhere.
    await expect(
      store.create(
        makeRecord({
          clinicianSubjectId: "clinician-2",
          startsAt: "2026-12-20T10:15:00.000Z",
          endsAt: "2026-12-20T10:45:00.000Z",
        }),
      ),
    ).rejects.toMatchObject({ code: "conflict", fields: ["startsAt", "endsAt"] });
    await expect(store.list({ tenantId: "org-a" })).resolves.toEqual([first]);
  });

  it("honest slots: the same assigned clinician cannot double-book across patients", async () => {
    const store = new MemoryAppointmentStore();
    await store.create(makeRecord());
    await expect(
      store.create(
        makeRecord({
          patientSubjectId: "patient-b",
          startsAt: "2026-12-20T10:15:00.000Z",
          endsAt: "2026-12-20T10:45:00.000Z",
        }),
      ),
    ).rejects.toMatchObject({ code: "conflict", fields: ["startsAt", "endsAt"] });
  });

  it("honest slots: back-to-back, other clinician+patient, and unassigned overlaps are allowed", async () => {
    const store = new MemoryAppointmentStore();
    await store.create(makeRecord());

    // Adjacent (ends exactly when the other starts) is not an overlap.
    await store.create(
      makeRecord({
        startsAt: END,
        endsAt: "2026-12-20T11:00:00.000Z",
      }),
    );
    // Different patient and different clinician at the same time: allowed.
    await store.create(
      makeRecord({ patientSubjectId: "patient-b", clinicianSubjectId: "clinician-2" }),
    );
    // Different patient, unassigned clinician: the pool blocks nobody.
    await store.create(makeRecord({ patientSubjectId: "patient-c", clinicianSubjectId: undefined }));

    await expect(store.list({ tenantId: "org-a" })).resolves.toHaveLength(4);
  });

  it("honest slots: terminal records never block, and cancelling frees the slot", async () => {
    const store = new MemoryAppointmentStore();
    const first = makeRecord();
    await store.create(first);

    // A historical cancelled record may sit on the same slot without blocking new bookings.
    await store.create(makeRecord({ status: "cancelled" }));

    await store.update({ ...first, status: "cancelled", updatedAt: "2026-12-02T09:00:00.000Z" });
    const rebooked = makeRecord({ startsAt: "2026-12-20T10:15:00.000Z", endsAt: "2026-12-20T10:45:00.000Z" });
    await expect(store.create(rebooked)).resolves.toMatchObject({ id: rebooked.id });
  });

  it("honest slots: update onto a taken slot conflicts and leaves the stored record unchanged", async () => {
    const store = new MemoryAppointmentStore();
    const first = makeRecord();
    const second = makeRecord({
      startsAt: "2026-12-20T11:00:00.000Z",
      endsAt: "2026-12-20T11:30:00.000Z",
    });
    await store.create(first);
    await store.create(second);

    await expect(
      store.update({ ...second, startsAt: "2026-12-20T10:15:00.000Z", endsAt: "2026-12-20T10:45:00.000Z" }),
    ).rejects.toMatchObject({ code: "conflict", fields: ["startsAt", "endsAt"] });
    await expect(store.get(second.id, "org-a")).resolves.toEqual(second);
  });
});

describe("POST /v1/appointments", () => {
  it("rejects unauthenticated requests and raw tenant-header spoofing with 401", async () => {
    const { app } = setup();
    for (const hdrs of [
      undefined,
      { "X-Organization-Id": "org-a", "X-Tenant-Roles": "org_admin" } as HeadersInit,
      { authorization: "Bearer not-a-jwt" } as HeadersInit,
    ]) {
      const response = await app.request("/v1/appointments", {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify(bookBody()),
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "unauthenticated" }) }),
      );
    }
  });

  it("books for the patient themselves, defaulting source and server-owned fields", async () => {
    const { app } = setup();
    const response = await app.request("/v1/appointments", postJson(bookBody(), patientA()));
    expect(response.status).toBe(201);
    const record = (await response.json()) as AppointmentRecordV1;
    expect(record).toMatchObject({
      tenantId: "org-a",
      patientSubjectId: "patient-a",
      status: "scheduled",
      source: "api",
      createdBy: "patient-a",
      startsAt: START,
      endsAt: END,
    });
    expect(record.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(record.createdAt).toBe(record.updatedAt);
  });

  it("preserves an explicit voice source and clinician books for any patient, auto-assigning itself", async () => {
    const { app } = setup();
    const voice = await app.request(
      "/v1/appointments",
      postJson(bookBody({ source: "voice", clinicianSubjectId: "clinician-1" }), clinician1()),
    );
    expect(voice.status).toBe(201);
    expect(await voice.json()).toMatchObject({ source: "voice", clinicianSubjectId: "clinician-1" });

    // A second, non-overlapping booking auto-assigns the booking clinician.
    const autoAssigned = await app.request(
      "/v1/appointments",
      postJson(bookBody({ startsAt: "2026-12-20T11:00:00.000Z", endsAt: "2026-12-20T11:30:00.000Z" }), clinician1()),
    );
    expect(autoAssigned.status).toBe(201);
    expect(await autoAssigned.json()).toMatchObject({ clinicianSubjectId: "clinician-1" });
  });

  it("denies a patient booking for someone else and support_readonly booking at all", async () => {
    const { app } = setup();
    const other = await app.request("/v1/appointments", postJson(bookBody({ patientSubjectId: "patient-b" }), patientA()));
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "tenant_access_denied", fields: ["patientSubjectId"] }),
      }),
    );

    const supportBook = await app.request("/v1/appointments", postJson(bookBody(), support()));
    expect(supportBook.status).toBe(403);
    expect(await supportBook.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
    );
  });

  it("rejects server-owned fields, an invalid window and malformed JSON with 400", async () => {
    const { app, appointments } = setup();
    for (const body of [
      bookBody({ status: "confirmed" }),
      bookBody({ id: createUuidV4() }),
      bookBody({ tenantId: "org-a" }),
      bookBody({ endsAt: START }),
      bookBody({ patientSubjectId: "" }),
    ]) {
      const response = await app.request("/v1/appointments", postJson(body, patientA()));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "invalid_request" }) }),
      );
    }
    const malformed = await app.request("/v1/appointments", {
      method: "POST",
      headers: patientA(),
      body: "{not json",
    });
    expect(malformed.status).toBe(400);
    await expect(appointments.list({ tenantId: "org-a" })).resolves.toEqual([]);
  });

  it("returns 409 for an honestly taken slot and stores nothing (no silent snap)", async () => {
    const { app, appointments } = setup();
    const first = await app.request(
      "/v1/appointments",
      postJson(bookBody({ clinicianSubjectId: "clinician-1" }), patientA()),
    );
    expect(first.status).toBe(201);
    const firstRecord = (await first.json()) as AppointmentRecordV1;

    const overlapping = await app.request(
      "/v1/appointments",
      postJson(
        bookBody({ startsAt: "2026-12-20T10:15:00.000Z", endsAt: "2026-12-20T10:45:00.000Z" }),
        patientA(),
      ),
    );
    expect(overlapping.status).toBe(409);
    expect(await overlapping.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "conflict", fields: ["startsAt", "endsAt"] }),
      }),
    );

    // Nothing was booked at a snapped/alternative time: only the original record exists.
    const stored = await appointments.list({ tenantId: "org-a" });
    expect(stored).toEqual([firstRecord]);

    // The clinician's calendar is held too, across patients.
    const clinicianClash = await app.request(
      "/v1/appointments",
      postJson(
        bookBody({
          patientSubjectId: "patient-b",
          clinicianSubjectId: "clinician-1",
          startsAt: "2026-12-20T10:15:00.000Z",
          endsAt: "2026-12-20T10:45:00.000Z",
        }),
        clinician1(),
      ),
    );
    expect(clinicianClash.status).toBe(409);
    await expect(appointments.list({ tenantId: "org-a" })).resolves.toEqual([firstRecord]);
  });
});

describe("GET /v1/appointments", () => {
  async function seeded() {
    const { app, appointments } = setup();
    const mine = makeRecord({ patientSubjectId: "patient-a", clinicianSubjectId: "clinician-1" });
    const pool = makeRecord({
      patientSubjectId: "patient-a",
      clinicianSubjectId: undefined,
      startsAt: "2026-12-20T11:00:00.000Z",
      endsAt: "2026-12-20T11:30:00.000Z",
    });
    const theirs = makeRecord({
      patientSubjectId: "patient-b",
      clinicianSubjectId: "clinician-2",
      startsAt: "2026-12-21T09:00:00.000Z",
      endsAt: "2026-12-21T09:30:00.000Z",
    });
    for (const record of [mine, pool, theirs]) await appointments.create(record);
    return { app, appointments, mine, pool, theirs };
  }

  it("binds lists per subject: patient own, clinician assigned plus pool, support/admin any in tenant", async () => {
    const { app, mine, pool, theirs } = await seeded();

    const patientList = (await (await app.request("/v1/appointments", { headers: patientA() })).json()).items as AppointmentRecordV1[];
    expect(patientList.map((r) => r.id)).toEqual([mine.id, pool.id]);

    const clinicianList = (await (await app.request("/v1/appointments", { headers: clinician1() })).json()).items as AppointmentRecordV1[];
    expect(clinicianList.map((r) => r.id)).toEqual([mine.id, pool.id]);

    const supportList = (await (await app.request("/v1/appointments", { headers: support() })).json()).items as AppointmentRecordV1[];
    expect(supportList.map((r) => r.id)).toEqual([mine.id, pool.id, theirs.id]);

    const adminList = (await (await app.request("/v1/appointments", { headers: admin() })).json()).items as AppointmentRecordV1[];
    expect(adminList).toHaveLength(3);

    const crossTenant = await app.request("/v1/appointments", { headers: patientA("org-b") });
    expect(crossTenant.status).toBe(200);
    expect(await crossTenant.json()).toEqual({ items: [] });
  });

  it("filters by overlapping window and status, and rejects bad query input", async () => {
    const { app, appointments, mine } = await seeded();
    await appointments.create(
      makeRecord({
        patientSubjectId: "patient-a",
        status: "cancelled",
        startsAt: "2026-12-22T10:00:00.000Z",
        endsAt: "2026-12-22T10:30:00.000Z",
      }),
    );

    const overlap = (await (
      await app.request("/v1/appointments?from=2026-12-20T10:15:00.000Z&to=2026-12-20T11:15:00.000Z", {
        headers: patientA(),
      })
    ).json()).items as AppointmentRecordV1[];
    expect(overlap.map((r) => r.id)).toContain(mine.id);
    expect(overlap).toHaveLength(2);

    const afterFirst = (await (
      await app.request("/v1/appointments?from=2026-12-20T10:30:00.000Z", { headers: patientA() })
    ).json()).items as AppointmentRecordV1[];
    expect(afterFirst.map((r) => r.id)).not.toContain(mine.id);

    const cancelledOnly = (await (
      await app.request("/v1/appointments?status=cancelled", { headers: patientA() })
    ).json()).items as AppointmentRecordV1[];
    expect(cancelledOnly).toHaveLength(1);
    expect(cancelledOnly[0]?.status).toBe("cancelled");

    for (const path of [
      "/v1/appointments?status=pending",
      "/v1/appointments?from=not-a-date",
      "/v1/appointments?from=2026-12-21T00:00:00.000Z&to=2026-12-20T00:00:00.000Z",
      "/v1/appointments?owner=someone",
      "/v1/appointments?limit=0",
      "/v1/appointments?limit=201",
    ]) {
      expect((await app.request(path, { headers: patientA() })).status).toBe(400);
    }
  });
});

describe("GET /v1/appointments/:id", () => {
  it("returns the record to bound subjects, 404 for unknown ids and cross-subject callers, 403 across tenants", async () => {
    const { app, appointments } = setup();
    const record = makeRecord();
    await appointments.create(record);

    expect((await app.request(`/v1/appointments/${record.id}`, { headers: patientA() })).status).toBe(200);
    expect(await (await app.request(`/v1/appointments/${record.id}`, { headers: clinician1() })).json()).toEqual(record);
    expect((await app.request(`/v1/appointments/${record.id}`, { headers: support() })).status).toBe(200);
    expect((await app.request(`/v1/appointments/${record.id}`, { headers: admin() })).status).toBe(200);

    const unknown = await app.request(`/v1/appointments/${createUuidV4()}`, { headers: patientA() });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "not_found" }) }),
    );

    const crossTenant = await app.request(`/v1/appointments/${record.id}`, { headers: patientA("org-b") });
    expect(crossTenant.status).toBe(403);
    expect(await crossTenant.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
    );

    // P0-1 integration: cross-subject is indistinguishable from an unknown id (404).
    expect((await app.request(`/v1/appointments/${record.id}`, { headers: patientB() })).status).toBe(404);
    expect((await app.request(`/v1/appointments/${record.id}`, { headers: clinician2() })).status).toBe(404);
    expect((await app.request("/v1/appointments/not-a-uuid", { headers: patientA() })).status).toBe(400);
  });

  it("lets any clinician read an unassigned pool appointment (documented department-pool rule)", async () => {
    const { app, appointments } = setup();
    const pool = makeRecord({ clinicianSubjectId: undefined });
    await appointments.create(pool);
    expect((await app.request(`/v1/appointments/${pool.id}`, { headers: clinician2() })).status).toBe(200);
    expect((await app.request(`/v1/appointments/${pool.id}`, { headers: patientB() })).status).toBe(404);
  });
});

describe("POST /v1/appointments/:id/reschedule", () => {
  const NEW_START = "2026-12-27T10:00:00.000Z";
  const NEW_END = "2026-12-27T10:30:00.000Z";

  it("reschedules for the patient and the assigned clinician", async () => {
    const { app, appointments } = setup();
    const record = makeRecord();
    await appointments.create(record);

    const byPatient = await app.request(
      `/v1/appointments/${record.id}/reschedule`,
      postJson({ startsAt: NEW_START, endsAt: NEW_END }, patientA()),
    );
    expect(byPatient.status).toBe(200);
    expect(await byPatient.json()).toMatchObject({ startsAt: NEW_START, endsAt: NEW_END });

    const byClinician = await app.request(
      `/v1/appointments/${record.id}/reschedule`,
      postJson({ startsAt: START, endsAt: END }, clinician1()),
    );
    expect(byClinician.status).toBe(200);
  });

  it("denies other patients, cross-tenant callers and invalid windows; 404 for unknown ids", async () => {
    const { app, appointments } = setup();
    const record = makeRecord();
    await appointments.create(record);
    const body = { startsAt: NEW_START, endsAt: NEW_END };

    expect((await app.request(`/v1/appointments/${record.id}/reschedule`, postJson(body, patientB()))).status).toBe(404);
    expect((await app.request(`/v1/appointments/${record.id}/reschedule`, postJson(body, patientA("org-b")))).status).toBe(403);
    expect((await app.request(`/v1/appointments/${record.id}/reschedule`, postJson(body, support()))).status).toBe(403);
    expect(
      (await app.request(`/v1/appointments/${record.id}/reschedule`, postJson({ startsAt: NEW_END, endsAt: NEW_START }, patientA()))).status,
    ).toBe(400);
    expect((await app.request(`/v1/appointments/${createUuidV4()}/reschedule`, postJson(body, patientA()))).status).toBe(404);
    await expect(appointments.get(record.id, "org-a")).resolves.toMatchObject({ startsAt: START });
  });

  it("claims a pool appointment for the rescheduling clinician and 409s terminal appointments", async () => {
    const { app, appointments } = setup();
    const pool = makeRecord({ clinicianSubjectId: undefined });
    await appointments.create(pool);
    const claimed = await app.request(
      `/v1/appointments/${pool.id}/reschedule`,
      postJson({ startsAt: NEW_START, endsAt: NEW_END }, clinician2()),
    );
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({ clinicianSubjectId: "clinician-2" });

    const cancelled = makeRecord({ status: "cancelled" });
    await appointments.create(cancelled);
    const conflict = await app.request(
      `/v1/appointments/${cancelled.id}/reschedule`,
      postJson({ startsAt: NEW_START, endsAt: NEW_END }, patientA()),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "conflict", fields: ["status"] }) }),
    );
  });

  it("returns 409 when rescheduling onto a taken slot and keeps the original time (no snap)", async () => {
    const { app, appointments } = setup();
    const first = makeRecord();
    const second = makeRecord({
      startsAt: "2026-12-20T11:00:00.000Z",
      endsAt: "2026-12-20T11:30:00.000Z",
    });
    await appointments.create(first);
    await appointments.create(second);

    const clash = await app.request(
      `/v1/appointments/${second.id}/reschedule`,
      postJson({ startsAt: "2026-12-20T10:15:00.000Z", endsAt: "2026-12-20T10:45:00.000Z" }, patientA()),
    );
    expect(clash.status).toBe(409);
    expect(await clash.json()).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "conflict", fields: ["startsAt", "endsAt"] }),
      }),
    );
    await expect(appointments.get(second.id, "org-a")).resolves.toMatchObject({
      startsAt: "2026-12-20T11:00:00.000Z",
      endsAt: "2026-12-20T11:30:00.000Z",
    });

    // Back-to-back against the first appointment is honest and allowed.
    const adjacent = await app.request(
      `/v1/appointments/${second.id}/reschedule`,
      postJson({ startsAt: END, endsAt: "2026-12-20T11:00:00.000Z" }, patientA()),
    );
    expect(adjacent.status).toBe(200);
  });
});

describe("POST /v1/appointments/:id/cancel", () => {
  it("cancels for the patient, accepts and discards a reason, and 409s a second cancel", async () => {
    const { app, appointments } = setup();
    const record = makeRecord();
    await appointments.create(record);

    const cancelled = await app.request(
      `/v1/appointments/${record.id}/cancel`,
      postJson({ reason: "Synthetic reason, never stored" }, patientA()),
    );
    expect(cancelled.status).toBe(200);
    const body = (await cancelled.json()) as AppointmentRecordV1;
    expect(body.status).toBe("cancelled");
    expect(body).not.toHaveProperty("reason");

    const again = await app.request(`/v1/appointments/${record.id}/cancel`, postJson({}, patientA()));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "conflict", fields: ["status"] }) }),
    );

    // Terminal state machine: a cancelled appointment cannot be rescheduled either.
    const reschedule = await app.request(
      `/v1/appointments/${record.id}/reschedule`,
      postJson({ startsAt: "2026-12-27T10:00:00.000Z", endsAt: "2026-12-27T10:30:00.000Z" }, patientA()),
    );
    expect(reschedule.status).toBe(409);
  });

  it("409s cancel and reschedule for completed and no_show appointments", async () => {
    const { app, appointments } = setup();
    for (const status of ["completed", "no_show"] as const) {
      const record = makeRecord({ status });
      await appointments.create(record);
      const cancel = await app.request(`/v1/appointments/${record.id}/cancel`, postJson({}, patientA()));
      expect(cancel.status).toBe(409);
      expect(await cancel.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "conflict", fields: ["status"] }) }),
      );
      const reschedule = await app.request(
        `/v1/appointments/${record.id}/reschedule`,
        postJson({ startsAt: "2026-12-27T10:00:00.000Z", endsAt: "2026-12-27T10:30:00.000Z" }, patientA()),
      );
      expect(reschedule.status).toBe(409);
      await expect(appointments.get(record.id, "org-a")).resolves.toMatchObject({ status });
    }
  });

  it("frees the slot: the same time can be booked again after cancellation", async () => {
    const { app } = setup();
    const created = (await (
      await app.request("/v1/appointments", postJson(bookBody(), patientA()))
    ).json()) as AppointmentRecordV1;
    expect(
      (await app.request(`/v1/appointments/${created.id}/cancel`, postJson({}, patientA()))).status,
    ).toBe(200);

    const rebooked = await app.request("/v1/appointments", postJson(bookBody(), patientA()));
    expect(rebooked.status).toBe(201);
    expect(await rebooked.json()).toMatchObject({ startsAt: START, endsAt: END, status: "scheduled" });
  });

  it("accepts a cancel with no body at all, and claims the pool for a cancelling clinician", async () => {
    const { app, appointments } = setup();
    const pool = makeRecord({ clinicianSubjectId: undefined });
    await appointments.create(pool);

    const cancelled = await app.request(`/v1/appointments/${pool.id}/cancel`, {
      method: "POST",
      headers: clinician2(),
    });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ status: "cancelled", clinicianSubjectId: "clinician-2" });
  });

  it("denies support_readonly writes, other patients and cross-tenant callers", async () => {
    const { app, appointments } = setup();
    const record = makeRecord();
    await appointments.create(record);

    expect((await app.request(`/v1/appointments/${record.id}/cancel`, postJson({}, support()))).status).toBe(403);
    expect((await app.request(`/v1/appointments/${record.id}/cancel`, postJson({}, patientB()))).status).toBe(404);
    expect((await app.request(`/v1/appointments/${record.id}/cancel`, postJson({}, patientA("org-b")))).status).toBe(403);
    expect((await app.request(`/v1/appointments/${createUuidV4()}/cancel`, postJson({}, patientA()))).status).toBe(404);
    await expect(appointments.get(record.id, "org-a")).resolves.toMatchObject({ status: "scheduled" });
  });
});

describe("demo mode", () => {
  it("books, lists and cancels against the synthetic demo tenant without a token", async () => {
    const app = createApp(
      { demoMode: true },
      { store: new MemoryCaseStore(), appointments: new MemoryAppointmentStore() },
    );
    const created = await app.request("/v1/appointments", postJson(bookBody({ patientSubjectId: "synthetic-patient" }), {}));
    expect(created.status).toBe(201);
    const record = (await created.json()) as AppointmentRecordV1;
    expect(record.tenantId).toBe("demo-synthetic-tenant");

    const list = (await (await app.request("/v1/appointments")).json()).items as AppointmentRecordV1[];
    expect(list.map((r) => r.id)).toEqual([record.id]);

    const cancelled = await app.request(`/v1/appointments/${record.id}/cancel`, postJson({}, {}));
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ status: "cancelled" });
  });

  it("works through createApp's default in-memory appointment store when none is supplied", async () => {
    const app = createApp({ demoMode: false, jwtSecret: SECRET }, { store: new MemoryCaseStore() });
    const created = await app.request("/v1/appointments", postJson(bookBody(), patientA()));
    expect(created.status).toBe(201);
    const record = (await created.json()) as AppointmentRecordV1;
    const fetched = await app.request(`/v1/appointments/${record.id}`, { headers: patientA() });
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toEqual(record);
  });
});

describe("FHIR mapping of an API-created record", () => {
  it("produces a proposed R4 Appointment with actor references and no tenant leak", async () => {
    const { app } = setup();
    const created = (await (
      await app.request(
        "/v1/appointments",
        postJson(
          bookBody({ clinicianSubjectId: "clinician-1", serviceType: "Follow-up visit", notes: "Synthetic note" }),
          patientA(),
        ),
      )
    ).json()) as AppointmentRecordV1;

    const fhir = toFhirAppointment(created);
    expect(fhir).toMatchObject({
      resourceType: "Appointment",
      status: "proposed",
      start: START,
      end: END,
      serviceType: [{ text: "Follow-up visit" }],
      description: "Synthetic note",
    });
    expect(fhir.participant).toEqual([
      expect.objectContaining({ actor: { reference: "Patient/patient-a" } }),
      expect.objectContaining({ actor: { reference: "Practitioner/clinician-1" } }),
    ]);
    expect(JSON.stringify(fhir)).not.toContain("org-a");
  });
});
