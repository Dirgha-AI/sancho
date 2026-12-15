import { createHash } from "node:crypto";
import { generateSigningKeyPair } from "@sancho/governance";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { buildFamilyAuditEvent, type FamilyAuditEvent } from "../src/family/audit.js";
import { MemoryProjectionSource } from "../src/family/projections.js";
import { resolveOptInReceiptSigning, verifyOptInReceipt, type SignedOptInReceipt } from "../src/family/receipts.js";
import { MemoryFamilyStore, assertShareAccess } from "../src/family/store.js";
import { signJwtForTests } from "../src/middleware/auth.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW_MS = Date.parse("2026-01-01T00:00:00.000Z");
const SUBJECT_A = "synthetic-subject-a";
const SUBJECT_B = "synthetic-subject-b";
const CAREGIVER = "synthetic-caregiver";
const CONSULTANT = "synthetic-consultant";

function headers(subjectId: string): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId: "org-a", subjectId, roles: ["patient"] })}`,
  };
}

function refHash(org: string, subject: string): string {
  return createHash("sha256").update(`${org}:${subject}`).digest("hex");
}

function setup(opts: { emit?: (event: FamilyAuditEvent) => void; pinned?: boolean } = {}) {
  const events: FamilyAuditEvent[] = [];
  const familyStore = new MemoryFamilyStore();
  const keys = generateSigningKeyPair();
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET },
    {
      familyStore,
      sharedProjectionSource: new MemoryProjectionSource({
        summaries: { [SUBJECT_A]: { patientWordsSummary: "Plain summary for the family.", timelineLabels: ["Visit booked"], watchFors: ["New fever"], doctorQuestions: ["When?"] } },
        evidence: { [SUBJECT_A]: { claims: [{ text: "Claim with support", spanDigest: "abc123def4567890", grade: "strong" }] } },
      }),
      now: () => NOW_MS,
      familyAuditEmit: opts.emit ?? ((event) => { events.push(event); }),
      optInReceiptSigning: opts.pinned
        ? { keys, label: "pinned" }
        : { keys, label: "ephemeral-dev" },
    },
  );
  return { app, events, familyStore, keys };
}

async function createGrant(app: ReturnType<typeof setup>["app"], subjectId: string, granteeId: string, scope: string) {
  const response = await app.request("/v1/family/grants", {
    method: "POST",
    headers: headers(subjectId),
    body: JSON.stringify({ granteeId, scope }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { grant: { id: string } }).grant;
}

describe("audit threading (PR-5)", () => {
  it("builder refuses unknown internal action types", () => {
    expect(() =>
      buildFamilyAuditEvent({ action: "made_up_action", actorRefHash: "x", subjectRefHash: "y", outcome: true, atISO: "2026-01-01T00:00:00.000Z" }),
    ).toThrow(/unknown family audit action/);
  });

  it("member/grant/optin events are catalogue-typed and PHI-free (hashed refs only)", async () => {
    const { app, events } = setup();
    const memberRes = await app.request("/v1/family/members", {
      method: "POST",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ subjectId: "synthetic-spouse", relation: "spouse", displayName: "Synthetic Spouse" }),
    });
    expect(memberRes.status).toBe(201);
    await createGrant(app, SUBJECT_A, CAREGIVER, "caregiver");
    const optin = await app.request("/v1/me/contribute-optins", {
      method: "PUT",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ toggle: "careResearch", value: true }),
    });
    expect(optin.status).toBe(200);

    expect(events.map((e) => e.action)).toEqual(["member_added", "grant_created", "optin_changed"]);
    const grantEvent = events[1]!;
    expect(grantEvent.scope).toBe("caregiver");
    expect(grantEvent.outcome).toBe(true);
    expect(grantEvent.actorRefHash).toBe(refHash("org-a", SUBJECT_A));
    expect(grantEvent.subjectRefHash).toBe(refHash("org-a", SUBJECT_A));
    expect(events[2]?.toggle).toBe("careResearch");
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("Synthetic Spouse");
    expect(serialized).not.toContain(SUBJECT_A);
    expect(serialized).not.toContain(CAREGIVER);
  });

  it("emit failure on mutation surfaces generic 500 (fail-closed reporting)", async () => {
    const { app } = setup({ emit: () => { throw new Error("sink down with internals"); } });
    const response = await app.request("/v1/family/grants", {
      method: "POST",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ granteeId: CAREGIVER, scope: "caregiver" }),
    });
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("sink down");
  });

  it("projection_shown emit failure refuses disclosure 500 with no content", async () => {
    let failEmit = false;
    const { app } = setup({ emit: () => { if (failEmit) throw new Error("audit sink down"); } });
    const grant = await createGrant(app, SUBJECT_A, CAREGIVER, "caregiver");
    failEmit = true;
    const response = await app.request(
      `/v1/shared/summary-for/${CAREGIVER}?grantId=${grant.id}`,
      { headers: headers(CAREGIVER) },
    );
    expect(response.status).toBe(500);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain("Plain summary");
    expect(text).not.toContain("audit sink down");
  });

  it("own-list reads emit nothing and stay available when emit would fail", async () => {
    const { app } = setup({ emit: () => { throw new Error("sink down"); } });
    // Grant creation would 500 under failing emit; reads themselves never emit.
    const who = await app.request("/v1/family/who-viewed", { headers: headers(SUBJECT_A) });
    expect(who.status).toBe(200);
    const grants = await app.request("/v1/family/grants", { headers: headers(SUBJECT_A) });
    expect(grants.status).toBe(200);
  });
});

describe("signed opt-in receipts (PR-5)", () => {
  it("PUT returns signed receipt with prevValue; verify passes; tamper fails", async () => {
    const { app, keys } = setup({ pinned: true });
    const first = await app.request("/v1/me/contribute-optins", {
      method: "PUT", headers: headers(SUBJECT_A), body: JSON.stringify({ toggle: "screeningTest", value: true }),
    });
    const body1 = (await first.json()) as { signedReceipt: SignedOptInReceipt };
    expect(body1.signedReceipt).toMatchObject({
      toggle: "screeningTest", value: true, prevValue: false, atISO: "2026-01-01T00:00:00.000Z",
      algorithm: "Ed25519", keyLabel: "pinned", devEphemeral: false,
    });
    expect(body1.signedReceipt.subjectRefHash).toBe(refHash("org-a", SUBJECT_A));
    expect(verifyOptInReceipt(body1.signedReceipt, keys.publicKeyPem)).toBe(true);
    expect(verifyOptInReceipt({ ...body1.signedReceipt, value: false }, keys.publicKeyPem)).toBe(false);
    expect(verifyOptInReceipt(body1.signedReceipt, generateSigningKeyPair().publicKeyPem)).toBe(false);

    const second = await app.request("/v1/me/contribute-optins", {
      method: "PUT", headers: headers(SUBJECT_A), body: JSON.stringify({ toggle: "screeningTest", value: false }),
    });
    const body2 = (await second.json()) as { signedReceipt: SignedOptInReceipt };
    expect(body2.signedReceipt.prevValue).toBe(true);
    expect(verifyOptInReceipt(body2.signedReceipt, keys.publicKeyPem)).toBe(true);
  });

  it("default signing is labelled ephemeral-dev", async () => {
    const { app } = setup();
    const response = await app.request("/v1/me/contribute-optins", {
      method: "PUT", headers: headers(SUBJECT_A), body: JSON.stringify({ toggle: "careResearch", value: true }),
    });
    const body = (await response.json()) as { signedReceipt: SignedOptInReceipt };
    expect(body.signedReceipt.keyLabel).toBe("ephemeral-dev");
    expect(body.signedReceipt.devEphemeral).toBe(true);
  });
});

describe("revoke-all emergency action (PR-5)", () => {
  it("revokes all own active grants; already-revoked untouched; B cannot affect A", async () => {
    const { app, familyStore, events } = setup();
    const g1 = await createGrant(app, SUBJECT_A, CAREGIVER, "caregiver");
    const g2 = await createGrant(app, SUBJECT_A, CONSULTANT, "consultant");
    await createGrant(app, SUBJECT_B, CAREGIVER, "caregiver");
    // Revoke g1 individually first.
    await app.request(`/v1/family/grants/${g1.id}/revoke`, { method: "POST", headers: headers(SUBJECT_A) });

    const response = await app.request("/v1/family/grants/revoke-all", {
      method: "POST", headers: headers(SUBJECT_A),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { revokedCount: number; revokedIds: string[]; failedIds: string[] };
    expect(body.revokedCount).toBe(1);
    expect(body.revokedIds).toEqual([g2.id]);
    expect(body.failedIds).toEqual([]);

    const scopeA = { organizationId: "org-a", subjectId: SUBJECT_A };
    expect((await assertShareAccess(familyStore, scopeA, CONSULTANT, "viewEvidence", "2026-01-01T00:00:00.000Z")).allowed).toBe(false);
    // B's grant untouched by A's revoke-all.
    const scopeB = { organizationId: "org-a", subjectId: SUBJECT_B };
    expect((await assertShareAccess(familyStore, scopeB, CAREGIVER, "viewSummary", "2026-01-01T00:00:00.000Z")).allowed).toBe(true);

    const revokeAllEvents = events.filter((e) => e.action === "grant_revoke_all");
    expect(revokeAllEvents).toHaveLength(1);
    expect(revokeAllEvents[0]?.outcome).toBe(true);
  });

  it("revoke-all with nothing active is a clean no-op", async () => {
    const { app } = setup();
    const response = await app.request("/v1/family/grants/revoke-all", {
      method: "POST", headers: headers(SUBJECT_A),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ revokedCount: 0, failedIds: [] });
  });
});

describe("persistent opt-in signing resolution (F3)", () => {
  it("prefers the dedicated opt-in key, falls back to the receipt key, else stays ephemeral", () => {
    const optInKeys = generateSigningKeyPair();
    const receiptKeys = generateSigningKeyPair();
    expect(resolveOptInReceiptSigning(optInKeys, receiptKeys)).toEqual({ keys: optInKeys, label: "pinned" });
    expect(resolveOptInReceiptSigning(undefined, receiptKeys)).toEqual({
      keys: receiptKeys,
      label: "receipt-signing-key",
    });
    expect(resolveOptInReceiptSigning(undefined, undefined)).toBeUndefined();
  });
});
