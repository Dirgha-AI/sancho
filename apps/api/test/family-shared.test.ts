import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryProjectionSource, type SharedProjectionSource } from "../src/family/projections.js";
import { MemoryFamilyStore } from "../src/family/store.js";
import { signJwtForTests } from "../src/middleware/auth.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";
let nowMs = Date.parse("2026-01-01T00:00:00.000Z");

const SUBJECT_A = "synthetic-subject-a";
const CAREGIVER = "synthetic-caregiver";
const FRIEND = "synthetic-friend";
const CONSULTANT = "synthetic-consultant";

function headers(subjectId: string, organizationId = "org-a"): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signJwtForTests({ secret: SECRET, organizationId, subjectId, roles: ["patient"] })}`,
  };
}

const SUMMARY = {
  patientWordsSummary: "Plain summary for the family.",
  timelineLabels: ["Visit booked", "Test done"],
  watchFors: ["New fever"],
  doctorQuestions: ["When should we return?"],
};

const EVIDENCE = {
  claims: [{ text: "Claim with support", spanDigest: "abc123def4567890", grade: "strong" }],
};

function setup(opts: { store?: MemoryFamilyStore } = {}) {
  nowMs = Date.parse("2026-01-01T00:00:00.000Z");
  const familyStore = opts.store ?? new MemoryFamilyStore();
  const source: SharedProjectionSource = new MemoryProjectionSource({
    summaries: { [SUBJECT_A]: SUMMARY },
    evidence: { [SUBJECT_A]: EVIDENCE },
  });
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET },
    { familyStore, sharedProjectionSource: source, now: () => nowMs },
  );
  return { app, familyStore };
}

async function createGrant(app: ReturnType<typeof setup>["app"], granteeId: string, scope: string) {
  const response = await app.request("/v1/family/grants", {
    method: "POST",
    headers: headers(SUBJECT_A),
    body: JSON.stringify({ granteeId, scope }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { grant: { id: string; expiresAtISO?: string } }).grant;
}

function allKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      allKeys(child, into);
    }
  }
  return into;
}

describe("scoped projections (PR-4)", () => {
  it("caregiver gets summary projection with NO evidence/internal fields", async () => {
    const { app } = setup();
    const grant = await createGrant(app, CAREGIVER, "caregiver");
    const response = await app.request(
      `/v1/shared/summary-for/${CAREGIVER}?grantId=${grant.id}`,
      { headers: headers(CAREGIVER) },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ kind: "summary", scope: "caregiver", patientWordsSummary: SUMMARY.patientWordsSummary });
    const keys = allKeys(body);
    for (const banned of ["claims", "spanDigest", "grade", "evidence", "facts", "transcript"]) {
      expect(keys.has(banned), banned).toBe(false);
    }
  });

  it("friend gets summary (released explainer) and NO evidence fields", async () => {
    const { app } = setup();
    const grant = await createGrant(app, FRIEND, "friend");
    const response = await app.request(
      `/v1/shared/summary-for/${FRIEND}?grantId=${grant.id}`,
      { headers: headers(FRIEND) },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["kind"]).toBe("summary");
    const keys = allKeys(body);
    expect(keys.has("claims")).toBe(false);
    expect(keys.has("spanDigest")).toBe(false);
  });

  it("consultant gets evidence projection with NO summary/medical or export fields", async () => {
    const { app } = setup();
    const grant = await createGrant(app, CONSULTANT, "consultant");
    const response = await app.request(
      `/v1/shared/summary-for/${CONSULTANT}?grantId=${grant.id}`,
      { headers: headers(CONSULTANT) },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ kind: "evidence", scope: "consultant", expiresAtISO: "2026-01-08T00:00:00.000Z" });
    const keys = allKeys(body);
    for (const banned of ["patientWordsSummary", "timelineLabels", "watchFors", "export", "download", "downloadUrl"]) {
      expect(keys.has(banned), banned).toBe(false);
    }
    expect(JSON.stringify(body)).not.toContain("Plain summary");
  });

  it("who-viewed appended exactly once per successful fetch", async () => {
    const { app, familyStore } = setup();
    const grant = await createGrant(app, CAREGIVER, "caregiver");
    const scopeA = { organizationId: "org-a", subjectId: SUBJECT_A };
    for (const at of ["2026-01-01T01:00:00.000Z", "2026-01-01T02:00:00.000Z"]) {
      nowMs = Date.parse(at);
      const response = await app.request(
        `/v1/shared/summary-for/${CAREGIVER}?grantId=${grant.id}`,
        { headers: headers(CAREGIVER) },
      );
      expect(response.status).toBe(200);
    }
    const viewed = await familyStore.listWhoViewed(scopeA);
    expect(viewed).toHaveLength(2);
    expect(viewed.map((entry) => entry.atISO)).toEqual(["2026-01-01T01:00:00.000Z", "2026-01-01T02:00:00.000Z"]);
    expect(viewed.every((entry) => entry.viewerId === CAREGIVER && entry.scope === "caregiver")).toBe(true);
  });

  it("who-viewed write failure refuses the projection with generic 500", async () => {
    class FailingStore extends MemoryFamilyStore {
      override async appendWhoViewed(): Promise<never> {
        throw new Error("synthetic storage failure with internals");
      }
    }
    const { app } = setup({ store: new FailingStore() });
    const grant = await createGrant(app, CAREGIVER, "caregiver");
    const response = await app.request(
      `/v1/shared/summary-for/${CAREGIVER}?grantId=${grant.id}`,
      { headers: headers(CAREGIVER) },
    );
    expect(response.status).toBe(500);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain("synthetic storage failure");
    expect(text).not.toContain("Plain summary");
  });

  it("revoke between list and fetch: next fetch is generic 404", async () => {
    const { app } = setup();
    const grant = await createGrant(app, CAREGIVER, "caregiver");
    const listed = await app.request("/v1/family/grants", { headers: headers(SUBJECT_A) });
    expect(listed.status).toBe(200);
    const revoked = await app.request(`/v1/family/grants/${grant.id}/revoke`, {
      method: "POST",
      headers: headers(SUBJECT_A),
    });
    expect(revoked.status).toBe(200);
    const fetched = await app.request(
      `/v1/shared/summary-for/${CAREGIVER}?grantId=${grant.id}`,
      { headers: headers(CAREGIVER) },
    );
    expect(fetched.status).toBe(404);
  });

  it("expired consultant grant fetches generic 404 (no reason leaked)", async () => {
    const { app } = setup();
    const grant = await createGrant(app, CONSULTANT, "consultant");
    nowMs = Date.parse("2026-01-08T00:00:00.000Z"); // exactly at expiry
    const response = await app.request(
      `/v1/shared/summary-for/${CONSULTANT}?grantId=${grant.id}`,
      { headers: headers(CONSULTANT) },
    );
    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain("expired");
  });

  it("cross-subject confusion: A's grant presented by B (or mutatis) is 404", async () => {
    const { app } = setup();
    const grant = await createGrant(app, CAREGIVER, "caregiver");
    // B calls as grantee=CAREGIVER path but B is not that grantee.
    const wrongCaller = await app.request(
      `/v1/shared/summary-for/${CAREGIVER}?grantId=${grant.id}`,
      { headers: headers("synthetic-subject-b") },
    );
    expect(wrongCaller.status).toBe(404);
    // B calls with own id in path but A's grantId (grant belongs to caregiver).
    const wrongPath = await app.request(
      `/v1/shared/summary-for/synthetic-subject-b?grantId=${grant.id}`,
      { headers: headers("synthetic-subject-b") },
    );
    expect(wrongPath.status).toBe(404);
    // Subject A themself presenting their own grant as grantee also 404s (not a grantee).
    const selfPresent = await app.request(
      `/v1/shared/summary-for/${SUBJECT_A}?grantId=${grant.id}`,
      { headers: headers(SUBJECT_A) },
    );
    expect(selfPresent.status).toBe(404);
  });

  it("unknown grant and missing grantId do not leak existence", async () => {
    const { app } = setup();
    const unknown = await app.request(
      `/v1/shared/summary-for/${CAREGIVER}?grantId=22222222-2222-4222-8222-222222222222`,
      { headers: headers(CAREGIVER) },
    );
    expect(unknown.status).toBe(404);
    const missing = await app.request(`/v1/shared/summary-for/${CAREGIVER}`, { headers: headers(CAREGIVER) });
    expect(missing.status).toBe(400);
  });
});
