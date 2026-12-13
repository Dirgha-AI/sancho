import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryFamilyStore, assertShareAccess, type FamilyScope } from "../src/family/store.js";
import { signJwtForTests } from "../src/middleware/auth.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
const NOW_MS = Date.parse("2026-01-01T00:00:00.000Z");
const NOW_ISO = "2026-01-01T00:00:00.000Z";

const SUBJECT_A = "synthetic-subject-a";
const SUBJECT_B = "synthetic-subject-b";

function headers(subjectId: string, organizationId = "org-a"): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, subjectId, roles: ["patient"] })}`,
  };
}

function setup() {
  const familyStore = new MemoryFamilyStore();
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET },
    { familyStore, now: () => NOW_MS },
  );
  return { app, familyStore };
}

async function addMember(app: ReturnType<typeof setup>["app"], subjectId: string) {
  const response = await app.request("/v1/family/members", {
    method: "POST",
    headers: headers(subjectId),
    body: JSON.stringify({ subjectId: "synthetic-spouse", relation: "spouse", displayName: "Synthetic Spouse" }),
  });
  expect(response.status).toBe(201);
  return response.json() as Promise<{ member: { id: string }; vault: { members: unknown[] } }>;
}

describe("family vault subject isolation", () => {
  it("A adds a member and reads own vault; B reads 200 null (own empty vault, A's existence never leaked)", async () => {
    const { app } = setup();
    const { member } = await addMember(app, SUBJECT_A);
    expect(member.id).toBeTruthy();

    const own = await app.request("/v1/family", { headers: headers(SUBJECT_A) });
    expect(own.status).toBe(200);
    const vault = (await own.json()) as { ownerSubjectId: string; members: { subjectId: string }[] };
    expect(vault.ownerSubjectId).toBe(SUBJECT_A);
    expect(vault.members[0]?.subjectId).toBe("synthetic-spouse");

    // No vault yet for the caller's own scope is a normal empty state, not
    // a 404 (a 404 logs a failed-resource error in the browser console).
    const other = await app.request("/v1/family", { headers: headers(SUBJECT_B) });
    expect(other.status).toBe(200);
    const otherBody = await other.text();
    expect(otherBody).toBe("null");
    expect(otherBody).not.toContain("synthetic-spouse");

    const crossOrg = await app.request("/v1/family", { headers: headers(SUBJECT_A, "org-b") });
    expect(crossOrg.status).toBe(200);
    expect(await crossOrg.json()).toBeNull();
  });

  it("refuses owner-as-member at the API boundary", async () => {
    const { app } = setup();
    const response = await app.request("/v1/family/members", {
      method: "POST",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ subjectId: SUBJECT_A, relation: "child", displayName: "Self" }),
    });
    expect(response.status).toBe(400);
  });
});

describe("share grants", () => {
  it("consultant expiry: default 7d, exactly 7d ok, 8d refused", async () => {
    const { app } = setup();
    const tooLong = await app.request("/v1/family/grants", {
      method: "POST",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ granteeId: "synthetic-consultant", scope: "consultant", expiresAtISO: "2026-01-09T00:00:00.000Z" }),
    });
    expect(tooLong.status).toBe(400);

    const exact = await app.request("/v1/family/grants", {
      method: "POST",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ granteeId: "synthetic-consultant", scope: "consultant", expiresAtISO: "2026-01-08T00:00:00.000Z" }),
    });
    expect(exact.status).toBe(201);

    const defaulted = await app.request("/v1/family/grants", {
      method: "POST",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ granteeId: "synthetic-consultant-2", scope: "consultant" }),
    });
    expect(defaulted.status).toBe(201);
    const body = (await defaulted.json()) as { grant: { expiresAtISO?: string } };
    expect(body.grant.expiresAtISO).toBe("2026-01-08T00:00:00.000Z");
  });

  it("self-grant and unknown scope are refused", async () => {
    const { app } = setup();
    for (const payload of [
      { granteeId: SUBJECT_A, scope: "caregiver" },
      { granteeId: "synthetic-x", scope: "admin" },
    ]) {
      const response = await app.request("/v1/family/grants", {
        method: "POST",
        headers: headers(SUBJECT_A),
        body: JSON.stringify(payload),
      });
      expect(response.status).toBe(400);
    }
  });

  it("revoke is immediate, idempotent, and cross-subject invisible", async () => {
    const { app, familyStore } = setup();
    const created = await app.request("/v1/family/grants", {
      method: "POST",
      headers: headers(SUBJECT_A),
      body: JSON.stringify({ granteeId: "synthetic-caregiver", scope: "caregiver" }),
    });
    expect(created.status).toBe(201);
    const { grant } = (await created.json()) as { grant: { id: string } };
    const scopeA: FamilyScope = { organizationId: "org-a", subjectId: SUBJECT_A };

    const before = await assertShareAccess(familyStore, scopeA, "synthetic-caregiver", "viewSummary", NOW_ISO);
    expect(before).toMatchObject({ allowed: true, status: "active" });

    // B cannot revoke (or even see) A's grant.
    const crossRevoke = await app.request(`/v1/family/grants/${grant.id}/revoke`, {
      method: "POST",
      headers: headers(SUBJECT_B),
    });
    expect(crossRevoke.status).toBe(404);
    expect(
      (await assertShareAccess(familyStore, scopeA, "synthetic-caregiver", "viewSummary", NOW_ISO)).allowed,
    ).toBe(true);

    const revoked = await app.request(`/v1/family/grants/${grant.id}/revoke`, {
      method: "POST",
      headers: headers(SUBJECT_A),
    });
    expect(revoked.status).toBe(200);
    const revokedBody = (await revoked.json()) as { grant: { revokedAtISO?: string } };
    expect(revokedBody.grant.revokedAtISO).toBe(NOW_ISO);

    // Immediacy: the very next access check is denied.
    const after = await assertShareAccess(familyStore, scopeA, "synthetic-caregiver", "viewSummary", NOW_ISO);
    expect(after).toMatchObject({ allowed: false, status: "revoked" });

    // Idempotent: second revoke returns the same grant, revokedAt unchanged.
    const again = await app.request(`/v1/family/grants/${grant.id}/revoke`, {
      method: "POST",
      headers: headers(SUBJECT_A),
    });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { grant: { revokedAtISO?: string } }).grant.revokedAtISO).toBe(NOW_ISO);
  });

  it("assertShareAccess: export/approve always false, evidence only for consultant", async () => {
    const { app, familyStore } = setup();
    for (const [grantee, scope] of [["synthetic-caregiver", "caregiver"], ["synthetic-consultant", "consultant"]] as const) {
      const created = await app.request("/v1/family/grants", {
        method: "POST",
        headers: headers(SUBJECT_A),
        body: JSON.stringify({ granteeId: grantee, scope }),
      });
      expect(created.status).toBe(201);
    }
    const scopeA: FamilyScope = { organizationId: "org-a", subjectId: SUBJECT_A };
    expect((await assertShareAccess(familyStore, scopeA, "synthetic-caregiver", "viewSummary", NOW_ISO)).allowed).toBe(true);
    expect((await assertShareAccess(familyStore, scopeA, "synthetic-caregiver", "viewEvidence", NOW_ISO)).allowed).toBe(false);
    expect((await assertShareAccess(familyStore, scopeA, "synthetic-consultant", "viewEvidence", NOW_ISO)).allowed).toBe(true);
    for (const grantee of ["synthetic-caregiver", "synthetic-consultant"]) {
      for (const action of ["export", "approve"] as const) {
        expect((await assertShareAccess(familyStore, scopeA, grantee, action, NOW_ISO)).allowed).toBe(false);
      }
    }
    // No grant for a stranger.
    expect((await assertShareAccess(familyStore, scopeA, "synthetic-stranger", "viewSummary", NOW_ISO)).status).toBe("no_grant");
  });
});

describe("who-viewed log", () => {
  it("returns only the caller's own entries; exact retries dedupe", async () => {
    const { app, familyStore } = setup();
    const scopeA: FamilyScope = { organizationId: "org-a", subjectId: SUBJECT_A };
    const entry = { viewerId: "synthetic-caregiver", scope: "caregiver" as const, atISO: "2026-01-01T01:00:00.000Z" };
    await familyStore.appendWhoViewed(scopeA, entry);
    await familyStore.appendWhoViewed(scopeA, entry); // exact retry: deduped

    const own = await app.request("/v1/family/who-viewed", { headers: headers(SUBJECT_A) });
    expect(own.status).toBe(200);
    expect(((await own.json()) as { entries: unknown[] }).entries).toHaveLength(1);

    const other = await app.request("/v1/family/who-viewed", { headers: headers(SUBJECT_B) });
    expect(other.status).toBe(200);
    expect(((await other.json()) as { entries: unknown[] }).entries).toEqual([]);
  });
});

describe("contribute opt-ins via API", () => {
  it("toggles are independent and receipt-shaped", async () => {
    const { app, familyStore } = setup();
    const scopeA: FamilyScope = { organizationId: "org-a", subjectId: SUBJECT_A };
    expect(await familyStore.getOptIns(scopeA)).toEqual({
      careResearch: false,
      screeningTest: false,
      familyCascadeInvite: false,
    });

    const put = (toggle: string, value: boolean) =>
      app.request("/v1/me/contribute-optins", {
        method: "PUT",
        headers: headers(SUBJECT_A),
        body: JSON.stringify({ toggle, value }),
      });

    const r1 = await put("careResearch", true);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({
      toggle: "careResearch",
      value: true,
      atISO: NOW_ISO,
      optIns: { careResearch: true, screeningTest: false, familyCascadeInvite: false },
    });

    const r2 = await put("screeningTest", true);
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { optIns: Record<string, boolean> }).optIns).toEqual({
      careResearch: true,
      screeningTest: true,
      familyCascadeInvite: false,
    });

    const r3 = await put("careResearch", false);
    expect(((await r3.json()) as { optIns: Record<string, boolean> }).optIns).toEqual({
      careResearch: false,
      screeningTest: true,
      familyCascadeInvite: false,
    });
    expect(await familyStore.getOptIns(scopeA)).toEqual({
      careResearch: false,
      screeningTest: true,
      familyCascadeInvite: false,
    });

    const bad = await put("dnaDonation", true);
    expect(bad.status).toBe(400);
    // B's opt-ins untouched by A's changes.
    expect(await familyStore.getOptIns({ organizationId: "org-a", subjectId: SUBJECT_B })).toEqual({
      careResearch: false,
      screeningTest: false,
      familyCascadeInvite: false,
    });
  });

  it("requires a verified subject outside demo mode", async () => {
    const { app } = setup();
    const response = await app.request("/v1/family", { headers: { "content-type": "application/json" } });
    expect(response.status).toBe(401);
  });
});
