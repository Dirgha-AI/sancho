import {
  CallRecordSchema,
  VoiceCallTransitionError,
  createUuidV4,
  type CallEvent,
  type CallRecord,
} from "@sancho/core";
import { describe, expect, it } from "vitest";
import { MemoryCallStore } from "../src/store/call-store.js";

// Every value here is synthetic. No real patient data is used.
const TENANT = "synthetic-clinic-a";
const OTHER_TENANT = "synthetic-clinic-b";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 8, 10, minute)).toISOString();

function makeCall(
  options: {
    readonly minute?: number;
    readonly tenantOrganizationId?: string;
    readonly id?: string;
  } = {},
): CallRecord {
  return CallRecordSchema.parse({
    id: options.id ?? createUuidV4(),
    tenantOrganizationId: options.tenantOrganizationId ?? TENANT,
    direction: "inbound",
    state: "initiated",
    languageTag: "en-IN",
    recordingEnabled: false,
    createdAt: at(options.minute ?? 0),
    updatedAt: at(options.minute ?? 0),
    metadata: { callId: `synthetic-call-${options.id ?? "1"}`, room: "synthetic-room-1" },
  });
}

describe("MemoryCallStore", () => {
  it("creates a call, reads it back and returns copies", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();

    expect(await store.create(record)).toEqual(record);
    expect(await store.get(record.id)).toEqual(record);
    expect(await store.get(createUuidV4())).toBeUndefined();

    const fetched = await store.get(record.id);
    if (fetched !== undefined) {
      fetched.state = "closed";
      fetched.metadata.room = "tampered-room";
    }
    expect(await store.get(record.id)).toEqual(record);
  });

  it("denies a read, append or delete from another organization", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();
    await store.create(record);

    expect(await store.get(record.id, TENANT)).toEqual(record);
    await expect(store.get(record.id, OTHER_TENANT)).rejects.toMatchObject({
      code: "tenant_access_denied",
      fields: ["tenant"],
    });
    await expect(
      store.appendEvent(record.id, { type: "notice_acknowledged" }, at(1), OTHER_TENANT),
    ).rejects.toMatchObject({ code: "tenant_access_denied" });
    await expect(store.delete(record.id, OTHER_TENANT)).rejects.toMatchObject({
      code: "tenant_access_denied",
    });
    await expect(store.create({ ...record, tenantOrganizationId: OTHER_TENANT })).rejects.toMatchObject({
      code: "tenant_access_denied",
    });
    expect((await store.get(record.id))?.state).toBe("initiated");
  });

  it("treats a repeated create as idempotent and a conflicting one as a conflict", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();

    const first = await store.create(record);
    expect(await store.create({ ...record })).toEqual(first);
    expect(await store.listByOrganization(TENANT)).toHaveLength(1);

    await expect(store.create({ ...record, direction: "outbound" })).rejects.toMatchObject({ code: "conflict" });
    expect(await store.get(record.id)).toEqual(record);
  });

  it("applies a legal event path from notice through approval to closed", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();
    await store.create(record);

    const noticed = await store.appendEvent(record.id, { type: "notice_acknowledged" }, at(1));
    expect(noticed).toMatchObject({ state: "consent_pending", updatedAt: at(1) });

    const consentId = createUuidV4();
    const granted = await store.appendEvent(record.id, { type: "consent_granted", consentId }, at(2));
    expect(granted).toMatchObject({ state: "intake", consentId, updatedAt: at(2) });

    const escalated = await store.appendEvent(record.id, { type: "red_flag_detected", flagId: "en-chest-pain" }, at(3));
    expect(escalated.state).toBe("emergency_escalation");

    const transferred = await store.appendEvent(record.id, { type: "transfer_requested", target: { kind: "human" } }, at(4));
    expect(transferred.state).toBe("clinician_transfer");

    expect((await store.appendEvent(record.id, { type: "brief_ready" }, at(5))).state).toBe("brief_ready");
    expect((await store.appendEvent(record.id, { type: "approval_recorded" }, at(6))).state).toBe("approval_pending");

    const closed = await store.appendEvent(record.id, { type: "closed" }, at(7));
    expect(closed).toMatchObject({ state: "closed", createdAt: at(0), updatedAt: at(7), consentId });
    expect(await store.get(record.id)).toEqual(closed);
  });

  it("leaves the stored call unchanged when an event is illegal or moves time backwards", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();
    await store.create(record);
    const before = await store.get(record.id);

    await expect(store.appendEvent(record.id, { type: "brief_ready" }, at(3))).rejects.toBeInstanceOf(
      VoiceCallTransitionError,
    );
    await expect(store.appendEvent(record.id, { type: "notice_acknowledged" }, at(-1))).rejects.toBeInstanceOf(
      VoiceCallTransitionError,
    );
    expect(await store.get(record.id)).toEqual(before);
  });

  it("rejects every event once the call is terminal", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();
    await store.create(record);
    const closed = await store.appendEvent(record.id, { type: "closed" }, at(1));
    expect(closed.state).toBe("closed");

    const events: readonly CallEvent[] = [
      { type: "closed" },
      { type: "failed", reasonCode: "timeout" },
      { type: "notice_acknowledged" },
      { type: "consent_granted", consentId: createUuidV4() },
      { type: "transfer_requested", target: { kind: "queue" } },
    ];
    for (const event of events) {
      await expect(store.appendEvent(record.id, event, at(2))).rejects.toBeInstanceOf(VoiceCallTransitionError);
    }
    expect(await store.get(record.id)).toEqual(closed);
  });

  it("lists one organization's calls newest first and enforces the limit", async () => {
    const store = new MemoryCallStore();
    const oldest = makeCall({ minute: 1 });
    const middle = makeCall({ minute: 2 });
    const newest = makeCall({ minute: 3 });
    const otherOldest = makeCall({ minute: 1, tenantOrganizationId: OTHER_TENANT });
    const otherNewest = makeCall({ minute: 2, tenantOrganizationId: OTHER_TENANT });
    for (const record of [oldest, middle, newest, otherOldest, otherNewest]) {
      await store.create(record);
    }

    expect((await store.listByOrganization(TENANT)).map((item) => item.id)).toEqual([
      newest.id,
      middle.id,
      oldest.id,
    ]);
    expect((await store.listByOrganization(TENANT, 2)).map((item) => item.id)).toEqual([newest.id, middle.id]);
    expect((await store.listByOrganization(OTHER_TENANT)).map((item) => item.id)).toEqual([
      otherNewest.id,
      otherOldest.id,
    ]);
    expect(await store.listByOrganization("synthetic-clinic-c")).toEqual([]);
    await expect(store.listByOrganization(TENANT, 0)).rejects.toMatchObject({
      code: "invalid_request",
      fields: ["limit"],
    });

    const listed = await store.listByOrganization(TENANT, 1);
    if (listed[0] !== undefined) {
      listed[0].state = "closed";
    }
    expect((await store.listByOrganization(TENANT, 1))[0]?.state).toBe("initiated");
  });

  it("deletes a call and reports an unknown one as not found", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();
    await store.create(record);

    await store.delete(record.id);
    expect(await store.get(record.id)).toBeUndefined();
    expect(await store.listByOrganization(TENANT)).toEqual([]);
    await expect(store.delete(record.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(store.appendEvent(createUuidV4(), { type: "closed" }, at(1))).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("refuses fields the call schema does not name", async () => {
    const store = new MemoryCallStore();
    const record = makeCall();

    const withTranscript = { ...record, transcript: "synthetic transcript" } as unknown as CallRecord;
    await expect(store.create(withTranscript)).rejects.toMatchObject({
      code: "invalid_request",
      fields: ["record"],
    });

    const withPatientField = {
      ...record,
      metadata: { ...record.metadata, patientName: "Synthetic Patient" },
    } as unknown as CallRecord;
    await expect(store.create(withPatientField)).rejects.toMatchObject({ code: "invalid_request" });

    expect(await store.get(record.id)).toBeUndefined();
  });
});
