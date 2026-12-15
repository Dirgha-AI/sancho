import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AppointmentRecordV1 } from "./api";
import type { ClinicAppointment } from "./store";
import {
  applySyncPatchToClinicAppointments,
  clinicAppointmentToGoogleEvent,
  clinicAppointmentToSyncRecord,
  EMPTY_SYNC_STATE,
  googleEventAppointmentId,
  planSync,
  type GoogleCalendarEventResource,
  type GoogleConnectionContext,
  type SyncState,
} from "./sync";
import {
  buildAuthorizationUrl,
  clinicFingerprintMap,
  clinicUpdatedAtMap,
  completeGoogleOAuthRedirect,
  createGoogleCalendarClient,
  createGoogleCalendarVault,
  createMemoryGoogleCalendarVault,
  createMemoryPendingAuthStore,
  createOAuthState,
  createPkcePair,
  createSingleFlightTokenRefresher,
  exchangeAuthorizationCode,
  GoogleCalendarError,
  GOOGLE_CALENDAR_EVENTS_SCOPE,
  parseOAuthRedirect,
  refreshAccessToken,
  revokeAndClearGoogleVault,
  revokeGoogleToken,
  revokeStoredGoogleTokens,
  runGoogleSync,
  sha256Base64Url,
  validateGrantedScopes,
  type GoogleOAuthConfig,
  type GoogleTokens,
} from "./googleCalendar";
import { createDataKey } from "@/store/crypto";
import type { SanchoDb } from "@/store/db";

const CONFIG: GoogleOAuthConfig = {
  clientId: "test-client.apps.googleusercontent.com",
  redirectUri: "https://sancho.example/oauth/callback",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeRecord(overrides: Partial<AppointmentRecordV1> = {}): AppointmentRecordV1 {
  return {
    id: "appt-1",
    tenantId: "org-a",
    patientSubjectId: "synthetic-patient",
    startsAt: "2026-12-20T10:00:00.000Z",
    endsAt: "2026-12-20T10:30:00.000Z",
    status: "scheduled",
    source: "api",
    createdBy: "synthetic-patient",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    serviceType: "General consult",
    ...overrides,
  };
}

function makeClinic(overrides: Partial<ClinicAppointment> = {}): ClinicAppointment {
  return {
    id: "appt-1",
    dateISO: "2026-12-20",
    timeSlot: "02:30 PM",
    doctorName: "Dr. Meera Verma",
    locationEn: "Sitapur Primary Health Centre",
    locationHi: "सीतापुर प्राथमिक स्वास्थ्य केंद्र",
    mode: "clinic",
    status: "booked",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fake Google server over mock fetch (Calendar API subset used by the client)
// ---------------------------------------------------------------------------

interface FakeEvent extends GoogleCalendarEventResource {
  id: string;
  updated: string;
}

interface FakeCall {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly body?: unknown;
  readonly auth?: string;
}

function fakeGoogle() {
  const events = new Map<string, FakeEvent>();
  const calls: FakeCall[] = [];
  let seq = 0;
  let nowMs = Date.parse("2026-12-01T00:00:00.000Z");
  const advance = (ms: number): string => {
    nowMs += ms;
    return new Date(nowMs).toISOString();
  };

  const fake = {
    events,
    calls,
    offline: false,
    dropNextCreateResponse: false,
    expireSyncToken: false,
    advance,
    putDirect(event: FakeEvent): void {
      events.set(event.id, event);
    },
    get(id: string): FakeEvent | undefined {
      return events.get(id);
    },
  };

  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (fake.offline) throw new TypeError("fetch failed");
    const url = new URL(String(input), "https://www.googleapis.com");
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ method, path: url.pathname, search: url.search, ...(body !== undefined ? { body } : {}), auth: headers.authorization });

    if (fake.expireSyncToken && url.searchParams.has("syncToken")) {
      return jsonResponse({ error: { code: 410, message: "gone" } }, 410);
    }

    const eventMatch = /\/events\/([^/]+)$/.exec(url.pathname);
    if (method === "POST" && url.pathname.endsWith("/events")) {
      const id = `g${++seq}`;
      const stored: FakeEvent = { ...(body as GoogleCalendarEventResource), id, updated: advance(60_000) };
      events.set(id, stored);
      if (fake.dropNextCreateResponse) {
        fake.dropNextCreateResponse = false;
        throw new TypeError("fetch failed");
      }
      return jsonResponse(stored);
    }
    if (method === "PATCH" && eventMatch) {
      const id = decodeURIComponent(eventMatch[1]!);
      const existing = events.get(id);
      if (!existing) return jsonResponse({ error: { code: 404, message: "not found" } }, 404);
      const merged: FakeEvent = { ...existing, ...(body as GoogleCalendarEventResource), id, updated: advance(60_000) };
      events.set(id, merged);
      return jsonResponse(merged);
    }
    if (method === "DELETE" && eventMatch) {
      events.delete(decodeURIComponent(eventMatch[1]!));
      return new Response(null, { status: 204 });
    }
    if (method === "GET" && url.pathname.endsWith("/events")) {
      const syncToken = url.searchParams.get("syncToken");
      let items = [...events.values()];
      let cutoff = 0;
      if (syncToken) {
        if (!/^t\d+$/.test(syncToken)) return jsonResponse({ error: { code: 410, message: "gone" } }, 410);
        cutoff = Number(syncToken.slice(1));
        items = items.filter((event) => Date.parse(event.updated) > cutoff);
      } else if (url.searchParams.get("showDeleted") !== "true") {
        items = items.filter((event) => event.status !== "cancelled");
      }
      const maxUpdated = items.reduce((max, event) => Math.max(max, Date.parse(event.updated)), cutoff);
      return jsonResponse({ items, nextSyncToken: `t${maxUpdated}` });
    }
    return jsonResponse({ error: { code: 404, message: "unknown route" } }, 404);
  });

  return { fake, fetchImpl: fetchImpl as unknown as typeof fetch };
}

function clientFor(fetchImpl: typeof fetch) {
  return createGoogleCalendarClient({ fetch: fetchImpl, getAccessToken: async () => "access-1" });
}

// ---------------------------------------------------------------------------
// OAuth + PKCE
// ---------------------------------------------------------------------------

describe("google oauth + pkce", () => {
  it("builds a 43-char verifier and S256 challenge matching an independent hash", async () => {
    const pair = await createPkcePair({ randomBytes: (n) => new Uint8Array(n).fill(7) });
    expect(pair.codeVerifier).toHaveLength(43);
    expect(pair.codeVerifier).toMatch(/^[A-Za-z0-9_-]+$/);
    const expected = createHash("sha256").update(pair.codeVerifier).digest("base64url");
    expect(pair.codeChallenge).toBe(expected);
    expect(pair.codeChallenge).not.toBe(pair.codeVerifier);
    await expect(sha256Base64Url(pair.codeVerifier)).resolves.toBe(expected);
    expect(createOAuthState((n) => new Uint8Array(n).fill(3))).toHaveLength(43);
  });

  it("auth URL carries client, redirect, code flow, calendar scope, S256 and state", async () => {
    const pair = await createPkcePair({ randomBytes: (n) => new Uint8Array(n).fill(7) });
    const url = new URL(buildAuthorizationUrl(CONFIG, pair, "state-123"));
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe(CONFIG.clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(CONFIG.redirectUri);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/calendar.events");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("code_challenge")).toBe(pair.codeChallenge);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("state-123");
  });

  it("parses redirect code/state and error responses", () => {
    expect(parseOAuthRedirect("https://sancho.example/oauth/callback?code=abc&state=s1")).toEqual({ ok: true, code: "abc", state: "s1" });
    expect(parseOAuthRedirect("/oauth/callback?error=access_denied&state=s2")).toEqual({ ok: false, error: "access_denied", state: "s2" });
    expect(parseOAuthRedirect("https://sancho.example/oauth/callback")).toMatchObject({ ok: false, error: "missing_code" });
  });

  it("exchanges the code with the verifier in a form POST and derives expiry from injected now", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
      jsonResponse({ access_token: "tok-a", refresh_token: "tok-r", expires_in: 3600, token_type: "Bearer", scope: GOOGLE_CALENDAR_EVENTS_SCOPE }),
    );
    const tokens = await exchangeAuthorizationCode(
      { fetch: fetchImpl as unknown as typeof fetch, now: () => Date.parse("2026-12-01T00:00:00.000Z") },
      CONFIG,
      { code: "code-1", codeVerifier: "verifier-1" },
    );
    expect(tokens).toMatchObject({ accessToken: "tok-a", refreshToken: "tok-r", expiresAt: "2026-12-01T01:00:00.000Z" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://oauth2.googleapis.com/token");
    expect(init?.method).toBe("POST");
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("code-1");
    expect(form.get("code_verifier")).toBe("verifier-1");
    expect(form.get("client_id")).toBe(CONFIG.clientId);
    expect(form.get("redirect_uri")).toBe(CONFIG.redirectUri);
    // Browser PKCE public client: no secret exists or is sent.
    expect(form.get("client_secret")).toBeNull();
  });

  it("rejects a granted scope that is not calendar.events and a non-Bearer token type", async () => {
    const wrongScope = vi.fn(async (): Promise<Response> =>
      jsonResponse({ access_token: "tok-a", expires_in: 3600, token_type: "Bearer", scope: "https://www.googleapis.com/auth/calendar.readonly" }),
    );
    const scopeError = await exchangeAuthorizationCode(
      { fetch: wrongScope as unknown as typeof fetch },
      CONFIG,
      { code: "c", codeVerifier: "v" },
    ).catch((thrown: unknown) => thrown);
    expect(scopeError).toBeInstanceOf(GoogleCalendarError);
    expect(scopeError).toMatchObject({ code: "scope_mismatch" });

    const wrongType = vi.fn(async (): Promise<Response> =>
      jsonResponse({ access_token: "tok-a", expires_in: 3600, token_type: "MAC", scope: GOOGLE_CALENDAR_EVENTS_SCOPE }),
    );
    const typeError = await refreshAccessToken({ fetch: wrongType as unknown as typeof fetch }, CONFIG, "tok-r").catch(
      (thrown: unknown) => thrown,
    );
    expect(typeError).toMatchObject({ code: "invalid_token_type" });

    // Absent scope passes; a granted superset is refused, never retained.
    // Only scopes Sancho requested pass, judged against the requested set.
    expect(() => validateGrantedScopes(undefined)).not.toThrow();
    expect(() => validateGrantedScopes(GOOGLE_CALENDAR_EVENTS_SCOPE)).not.toThrow();
    expect(() => validateGrantedScopes(`openid ${GOOGLE_CALENDAR_EVENTS_SCOPE}`)).toThrow(
      expect.objectContaining({ code: "scope_mismatch" }),
    );
    expect(() =>
      validateGrantedScopes(`openid ${GOOGLE_CALENDAR_EVENTS_SCOPE}`, ["openid", GOOGLE_CALENDAR_EVENTS_SCOPE]),
    ).not.toThrow();
    expect(() => validateGrantedScopes("openid")).toThrow(expect.objectContaining({ code: "scope_mismatch" }));
    expect(() => validateGrantedScopes("")).toThrow(expect.objectContaining({ code: "scope_mismatch" }));
  });

  it("refresh keeps the prior refresh token when Google omits a new one; errors are typed", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => jsonResponse({ access_token: "tok-b", expires_in: 1800 }));
    const refreshed = await refreshAccessToken({ fetch: fetchImpl as unknown as typeof fetch, now: () => 0 }, CONFIG, "tok-r");
    expect(refreshed.refreshToken).toBe("tok-r");
    expect(new URLSearchParams(String(fetchImpl.mock.calls[0]?.[1]?.body)).get("grant_type")).toBe("refresh_token");

    const failing = vi.fn(async (): Promise<Response> => jsonResponse({ error: "invalid_grant" }, 400));
    const error = await exchangeAuthorizationCode(
      { fetch: failing as unknown as typeof fetch },
      CONFIG,
      { code: "bad", codeVerifier: "v" },
    ).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(GoogleCalendarError);
    expect(error).toMatchObject({ status: 400, code: "invalid_grant" });
  });
});

// ---------------------------------------------------------------------------
// Token storage: sealed vault + never plaintext Web Storage
// ---------------------------------------------------------------------------

interface FakeRow {
  id: string;
  createdAt: string;
  env: unknown;
}

function fakeDb() {
  const rows = new Map<string, FakeRow>();
  const keys = new Map<string, { id: string; key: CryptoKey }>();
  const db = {
    audit: {
      get: async (id: string) => rows.get(id),
      put: async (row: FakeRow) => {
        rows.set(row.id, row);
      },
      delete: async (id: string) => {
        rows.delete(id);
      },
    },
    keys: {
      get: async (id: string) => keys.get(id),
      put: async (row: { id: string; key: CryptoKey }) => {
        keys.set(row.id, row);
      },
      add: async (row: { id: string; key: CryptoKey }) => {
        if (keys.has(row.id)) throw new Error("ConstraintError");
        keys.set(row.id, row);
      },
    },
  } as unknown as SanchoDb;
  return { db, rows, keys };
}

describe("google token vault", () => {
  it("seals tokens at rest (no plaintext access token) and round-trips tokens + state", async () => {
    const { db, rows } = fakeDb();
    const key = await createDataKey();
    const vault = createGoogleCalendarVault(db, key);
    await vault.saveTokens({ accessToken: "secret-access", refreshToken: "secret-refresh", expiresAt: "2026-12-01T01:00:00.000Z", tokenType: "Bearer" });
    await vault.saveState({ links: { "appt-1": { googleEventId: "g1", localUpdatedAt: "t", remoteUpdatedAt: "u" } }, syncToken: "t123" });

    for (const row of rows.values()) {
      const plaintext = new TextDecoder().decode((row.env as { ct: ArrayBuffer }).ct);
      expect(plaintext).not.toContain("secret-access");
      expect(plaintext).not.toContain("secret-refresh");
    }
    const reopened = createGoogleCalendarVault(db, key);
    expect((await reopened.loadTokens())?.accessToken).toBe("secret-access");
    expect((await reopened.loadState()).syncToken).toBe("t123");
    await reopened.clearAll();
    expect(await reopened.loadTokens()).toBeNull();
    expect((await reopened.loadState()).links).toEqual({});
  });

  it("never writes tokens to plaintext Web Storage (memory vault + exchange + sync)", async () => {
    const setItem = vi.fn();
    const globalRecord = globalThis as unknown as Record<string, unknown>;
    const previous = globalRecord["localStorage"];
    globalRecord["localStorage"] = { getItem: () => null, setItem, removeItem: vi.fn() };
    try {
      const fetchImpl = vi.fn(async (): Promise<Response> =>
        jsonResponse({ access_token: "tok-live", refresh_token: "tok-refresh", expires_in: 3600 }),
      );
      const tokens = await exchangeAuthorizationCode({ fetch: fetchImpl as unknown as typeof fetch }, CONFIG, { code: "c", codeVerifier: "v" });
      const vault = createMemoryGoogleCalendarVault();
      await vault.saveTokens(tokens);
      const { fake, fetchImpl: googleFetch } = fakeGoogle();
      const result = await runGoogleSync({ client: clientFor(googleFetch), local: [makeRecord()], state: EMPTY_SYNC_STATE });
      expect(result.ok).toBe(true);
      expect(fake.events.size).toBe(1);
      expect(setItem).not.toHaveBeenCalled();
      expect((await vault.loadTokens())?.accessToken).toBe("tok-live");
    } finally {
      if (previous === undefined) delete globalRecord["localStorage"];
      else globalRecord["localStorage"] = previous;
    }
    // Source guard: neither module touches plaintext Web Storage APIs at all.
    for (const name of ["googleCalendar.ts", "sync.ts"]) {
      const source = readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");
      expect(source).not.toMatch(/\blocalStorage\s*\./);
      expect(source).not.toMatch(/\bsessionStorage\s*\./);
    }
  });

  it("pending-auth store is memory-backed by default (verifier survives only via injected store)", () => {
    const store = createMemoryPendingAuthStore();
    expect(store.load()).toBeNull();
    store.save({ codeVerifier: "v1", state: "s1" });
    expect(store.load()).toEqual({ codeVerifier: "v1", state: "s1" });
    store.clear();
    expect(store.load()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Calendar client transport
// ---------------------------------------------------------------------------

describe("google calendar client", () => {
  it("sends syncToken + showDeleted on incremental list", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    await client.listEvents({ syncToken: "t0", showDeleted: true });
    const getCall = fake.calls.at(-1)!;
    expect(getCall.method).toBe("GET");
    expect(getCall.path).toBe("/calendar/v3/calendars/primary/events");
    expect(getCall.search).toContain("syncToken=t0");
    expect(getCall.search).toContain("showDeleted=true");
  });

  it("retries once with a refreshed token after a 401", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers.authorization === "Bearer expired") return jsonResponse({ error: { message: "unauthorized" } }, 401);
      return jsonResponse({ items: [], nextSyncToken: "t1" });
    });
    const client = createGoogleCalendarClient({
      fetch: fetchImpl as unknown as typeof fetch,
      getAccessToken: async () => "expired",
      refreshAccessToken: async () => "fresh",
    });
    const result = await client.listEvents();
    expect(result.nextSyncToken).toBe("t1");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Sync runner over mock fetch: push, pull, dedupe, conflicts, failures
// ---------------------------------------------------------------------------

describe("google sync runner", () => {
  it("creates a remote event with sanchoAppointmentId extended property and stores the link", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const result = await runGoogleSync({ client: clientFor(fetchImpl), local: [makeRecord()], state: EMPTY_SYNC_STATE });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.create.map((r) => r.id)).toEqual(["appt-1"]);
    const created = [...fake.events.values()][0]!;
    expect(created.id).toBe(result.state.links["appt-1"]?.googleEventId);
    expect(googleEventAppointmentId(created)).toBe("appt-1");
    expect(created.summary).toBe("Clinic Appointment · General consult");
    expect(created.start?.dateTime).toBe("2026-12-20T10:00:00.000Z");
    expect(result.state.syncToken).toBeDefined();
    const post = fake.calls.find((call) => call.method === "POST");
    expect(post?.path).toContain("/calendars/primary/events");
  });

  it("second run with the stored state creates nothing (no duplicates)", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    if (!first.ok) throw new Error("first sync failed");
    const before = fake.calls.filter((c) => c.method === "POST").length;
    const second = await runGoogleSync({ client, local: [makeRecord()], state: first.state });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.plan.create).toEqual([]);
    expect(second.plan.unchangedIds).toContain("appt-1");
    expect(fake.calls.filter((c) => c.method === "POST")).toHaveLength(before);
    expect(fake.events.size).toBe(1);
  });

  it("updates the same remote event (PATCH, not POST) after a local reschedule", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    if (!first.ok) throw new Error("first sync failed");
    const moved = makeRecord({ startsAt: "2026-12-21T11:00:00.000Z", endsAt: "2026-12-21T11:30:00.000Z", updatedAt: "2026-12-05T09:00:00.000Z" });
    const second = await runGoogleSync({ client, local: [moved], state: first.state });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.plan.update).toHaveLength(1);
    expect(second.plan.create).toEqual([]);
    expect(fake.events.size).toBe(1);
    expect([...fake.events.values()][0]?.start?.dateTime).toBe("2026-12-21T11:00:00.000Z");
    expect(fake.calls.some((c) => c.method === "PATCH")).toBe(true);
  });

  it("deletes the remote event when the local appointment is cancelled", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    if (!first.ok) throw new Error("first sync failed");
    const cancelled = makeRecord({ status: "cancelled", updatedAt: "2026-12-05T09:00:00.000Z" });
    const second = await runGoogleSync({ client, local: [cancelled], state: first.state });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.plan.deleteRemote).toHaveLength(1);
    expect(second.state.links["appt-1"]).toBeUndefined();
    expect(fake.events.size).toBe(0);
    expect(fake.calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("pulls a remote reschedule as a patch and applies it to the clinic list", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    if (!first.ok) throw new Error("first sync failed");
    const googleId = first.state.links["appt-1"]!.googleEventId;
    const remote = fake.get(googleId)!;
    fake.putDirect({
      ...remote,
      start: { dateTime: "2026-12-22T09:30:00.000Z" },
      end: { dateTime: "2026-12-22T10:00:00.000Z" },
      updated: fake.advance(3_600_000),
    });
    const second = await runGoogleSync({ client, local: [makeRecord()], state: first.state });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.patches).toHaveLength(1);
    expect(second.patches[0]).toMatchObject({ action: "upsert", startsAt: "2026-12-22T09:30:00.000Z" });
    const clinicList = applySyncPatchToClinicAppointments([makeClinic()], second.patches[0]!);
    const start = new Date("2026-12-22T09:30:00.000Z");
    expect(clinicList[0]?.dateISO).toBe(`${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`);
    expect(clinicList[0]?.status).toBe("booked");
  });

  it("pulls a remote cancellation as a cancel patch for the clinic list", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    if (!first.ok) throw new Error("first sync failed");
    const googleId = first.state.links["appt-1"]!.googleEventId;
    fake.putDirect({ ...fake.get(googleId)!, status: "cancelled", updated: fake.advance(3_600_000) });
    const second = await runGoogleSync({ client, local: [makeRecord()], state: first.state });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.patches).toMatchObject([{ action: "cancel", id: "appt-1" }]);
    const clinicList = applySyncPatchToClinicAppointments([makeClinic()], second.patches[0]!);
    expect(clinicList[0]?.status).toBe("cancelled");
  });

  it("dedupes two remote copies sharing one sanchoAppointmentId (older copy deleted, no new create)", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    if (!first.ok) throw new Error("first sync failed");
    fake.putDirect({
      id: "g-duplicate",
      status: "confirmed",
      start: { dateTime: makeRecord().startsAt },
      end: { dateTime: makeRecord().endsAt },
      updated: "2026-11-15T00:00:00.000Z",
      extendedProperties: { private: { sanchoAppointmentId: "appt-1" } },
    });
    const second = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.plan.create).toEqual([]);
    expect(second.plan.deleteDuplicateRemote).toEqual([{ id: "appt-1", googleEventId: "g-duplicate" }]);
    expect(fake.get("g-duplicate")).toBeUndefined();
    expect(fake.events.size).toBe(1);
  });

  it("both-changed conflict: newer remote wins and is surfaced; newer local wins and is pushed", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    if (!first.ok) throw new Error("first sync failed");
    const googleId = first.state.links["appt-1"]!.googleEventId;

    // Remote newer (2026-12-06) than local edit (2026-12-05): remote wins.
    fake.putDirect({
      ...fake.get(googleId)!,
      start: { dateTime: "2026-12-23T10:00:00.000Z" },
      end: { dateTime: "2026-12-23T10:30:00.000Z" },
      updated: "2026-12-06T09:00:00.000Z",
    });
    const localEdit = makeRecord({ startsAt: "2026-12-24T10:00:00.000Z", endsAt: "2026-12-24T10:30:00.000Z", updatedAt: "2026-12-05T09:00:00.000Z" });
    const remoteWins = await runGoogleSync({ client, local: [localEdit], state: first.state });
    expect(remoteWins.ok).toBe(true);
    if (!remoteWins.ok) return;
    expect(remoteWins.plan.conflicts).toHaveLength(1);
    expect(remoteWins.plan.conflicts[0]).toMatchObject({ winner: "remote", id: "appt-1" });
    expect(remoteWins.patches[0]?.startsAt).toBe("2026-12-23T10:00:00.000Z");
    expect(remoteWins.plan.update).toEqual([]);

    // Local newer (2026-12-08) than remote (2026-12-07): local wins via PATCH.
    fake.putDirect({
      ...fake.get(googleId)!,
      start: { dateTime: "2026-12-25T10:00:00.000Z" },
      end: { dateTime: "2026-12-25T10:30:00.000Z" },
      updated: "2026-12-07T09:00:00.000Z",
    });
    const localNewer = makeRecord({ startsAt: "2026-12-26T10:00:00.000Z", endsAt: "2026-12-26T10:30:00.000Z", updatedAt: "2026-12-08T09:00:00.000Z" });
    const baseline: SyncState = {
      links: { "appt-1": { googleEventId: googleId, localUpdatedAt: "2026-12-01T09:00:00.000Z", remoteUpdatedAt: first.state.links["appt-1"]!.remoteUpdatedAt } },
    };
    const localWins = await runGoogleSync({ client, local: [localNewer], state: baseline });
    expect(localWins.ok).toBe(true);
    if (!localWins.ok) return;
    expect(localWins.plan.conflicts[0]).toMatchObject({ winner: "local" });
    expect(localWins.plan.update).toHaveLength(1);
    expect(fake.get(googleId)?.start?.dateTime).toBe("2026-12-26T10:00:00.000Z");
  });

  it("offline failure resolves as a typed network_error result (state not advanced)", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    fake.offline = true;
    const result = await runGoogleSync({ client: clientFor(fetchImpl), local: [makeRecord()], state: EMPTY_SYNC_STATE });
    expect(result).toMatchObject({ ok: false, reason: "network_error", status: 0, completedOps: 0 });
  });

  it("lost create response retries without duplicating (extended-property match adopts the event)", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    fake.dropNextCreateResponse = true;
    const client = clientFor(fetchImpl);
    const first = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    expect(first).toMatchObject({ ok: false, reason: "network_error" });
    expect(fake.events.size).toBe(1); // server stored it; response was lost
    const retry = await runGoogleSync({ client, local: [makeRecord()], state: EMPTY_SYNC_STATE });
    expect(retry.ok).toBe(true);
    if (!retry.ok) return;
    expect(retry.plan.create).toEqual([]);
    expect(fake.events.size).toBe(1);
    expect(fake.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("expired syncToken (410) resolves as typed sync_token_expired so caller can full-resync", async () => {
    const { fake, fetchImpl } = fakeGoogle();
    fake.expireSyncToken = true;
    const result = await runGoogleSync({
      client: clientFor(fetchImpl),
      local: [makeRecord()],
      state: { links: {}, syncToken: "t12345" },
    });
    expect(result).toMatchObject({ ok: false, reason: "sync_token_expired", status: 410 });
  });
});

// ---------------------------------------------------------------------------
// Pure engine + clinic adapters
// ---------------------------------------------------------------------------

describe("sync engine (pure)", () => {
  it("plans create for a new local record and ignores non-Sancho remote events", () => {
    const foreign: GoogleCalendarEventResource = { id: "foreign-1", status: "confirmed", updated: "2026-12-02T00:00:00.000Z", start: { dateTime: "2026-12-20T10:00:00.000Z" }, end: { dateTime: "2026-12-20T10:30:00.000Z" } };
    const plan = planSync([makeRecord()], [foreign], EMPTY_SYNC_STATE, { remoteIsComplete: true });
    expect(plan.create.map((r) => r.id)).toEqual(["appt-1"]);
    expect(plan.applyLocal).toEqual([]);
    expect(plan.deleteRemote).toEqual([]);
  });

  it("clinic adapter maps slot + status to instants and mirrors ics summary/location", () => {
    const record = clinicAppointmentToSyncRecord(makeClinic(), { updatedAt: "2026-12-01T09:00:00.000Z" });
    const expectedStart = new Date(2026, 11, 20, 14, 30).toISOString();
    expect(record.startsAt).toBe(expectedStart);
    expect(Date.parse(record.endsAt) - Date.parse(record.startsAt)).toBe(30 * 60_000);
    expect(record.status).toBe("scheduled");
    const event = clinicAppointmentToGoogleEvent(makeClinic({ status: "cancelled" }), { updatedAt: "2026-12-01T09:00:00.000Z" });
    expect(event.summary).toBe("Clinic Visit · Dr. Meera Verma");
    expect(event.location).toBe("Sitapur Primary Health Centre");
    expect(event.status).toBe("cancelled");
    expect(googleEventAppointmentId(event)).toBe("appt-1");
  });

  it("applySyncPatch synthesizes a clinic row for unknown-id upserts and keeps cancels unknown", () => {
    const patchList = applySyncPatchToClinicAppointments([], {
      id: "appt-new",
      googleEventId: "g9",
      action: "upsert",
      startsAt: "2026-12-22T09:30:00.000Z",
      endsAt: "2026-12-22T10:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
      summary: "Voice / Video Consult · Dr. New",
      location: "Remote",
      knownLocally: false,
    });
    expect(patchList).toHaveLength(1);
    expect(patchList[0]).toMatchObject({ id: "appt-new", doctorName: "Dr. New", status: "booked" });
  });

  it("clinicUpdatedAtMap keeps stamps for unchanged rows and restamps changed rows", () => {
    const a = makeClinic({ id: "a" });
    const b = makeClinic({ id: "b" });
    const first = clinicUpdatedAtMap(new Map(), [a, b], "2026-12-01T00:00:00.000Z");
    expect(first.get("a")).toBe("2026-12-01T00:00:00.000Z");
    const fingerprints = clinicFingerprintMap([a, b], first);
    const movedB = { ...b, timeSlot: "04:00 PM" };
    const second = clinicUpdatedAtMap(fingerprints, [a, movedB], "2026-12-02T00:00:00.000Z");
    expect(second.get("a")).toBe("2026-12-01T00:00:00.000Z");
    expect(second.get("b")).toBe("2026-12-02T00:00:00.000Z");
  });
});

// ---------------------------------------------------------------------------
// PR-6a security deltas (design §3.3): revoke, single-flight, context guard
// ---------------------------------------------------------------------------

const SUBJECT_A = { tenantId: "org-a", subjectId: "subject-a", calendarId: "primary" } as const;
const SUBJECT_B = { tenantId: "org-a", subjectId: "subject-b", calendarId: "primary" } as const;

function tokensFor(subject: GoogleConnectionContext, overrides: Partial<GoogleTokens> = {}): GoogleTokens {
  return {
    accessToken: "secret-access",
    refreshToken: "secret-refresh",
    expiresAt: "2026-12-01T01:00:00.000Z",
    tokenType: "Bearer",
    scope: GOOGLE_CALENDAR_EVENTS_SCOPE,
    context: { ...subject, grantedScopes: [GOOGLE_CALENDAR_EVENTS_SCOPE], connectedAt: "2026-12-01T00:00:00.000Z" },
    ...overrides,
  };
}

describe("google revocation (design §3.3.1)", () => {
  it("POSTs the token to /revoke with no secret and treats invalid_token as already-revoked", async () => {
    const seen: { url: string; body: string }[] = [];
    const okFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      seen.push({ url: String(input), body: String(init?.body) });
      return new Response(null, { status: 200 });
    });
    await expect(revokeGoogleToken({ fetch: okFetch as unknown as typeof fetch }, "secret-refresh")).resolves.toEqual({
      ok: true,
      alreadyRevoked: false,
    });
    expect(seen[0]?.url).toBe("https://oauth2.googleapis.com/revoke");
    const form = new URLSearchParams(seen[0]?.body ?? "");
    expect(form.get("token")).toBe("secret-refresh");
    expect(form.get("client_secret")).toBeNull();

    const goneFetch = vi.fn(async (): Promise<Response> => jsonResponse({ error: "invalid_token" }, 400));
    await expect(revokeGoogleToken({ fetch: goneFetch as unknown as typeof fetch }, "secret-refresh")).resolves.toEqual({
      ok: true,
      alreadyRevoked: true,
    });
  });

  it("disconnect revokes BEFORE clearing, and a revoke network failure still clears locally (typed, token-free)", async () => {
    for (const offline of [false, true]) {
      const order: string[] = [];
      const vault = createMemoryGoogleCalendarVault();
      await vault.saveTokens(tokensFor(SUBJECT_A));
      const innerClear = vault.clearAll.bind(vault);
      vault.clearAll = async () => {
        order.push("clear");
        await innerClear();
      };
      const fetchImpl = vi.fn(async (): Promise<Response> => {
        order.push("revoke");
        if (offline) throw new TypeError("fetch failed");
        return new Response(null, { status: 200 });
      });
      const result = await revokeAndClearGoogleVault(vault, { fetch: fetchImpl as unknown as typeof fetch });
      // Revoke (refresh, then access-token fallback when offline) strictly before the single clear.
      expect(order[0]).toBe("revoke");
      expect(order.at(-1)).toBe("clear");
      expect(order.filter((entry) => entry === "clear")).toHaveLength(1);
      expect(result.cleared).toBe(true);
      if (offline) {
        expect(result.revoke).toEqual({ ok: false, status: 0, code: "network_error" });
        expect(JSON.stringify(result)).not.toContain("secret-refresh");
      } else {
        expect(result.revoke.ok).toBe(true);
      }
      expect(await vault.loadStoredTokens()).toBeNull();
    }
  });

  it("delete-all helper revokes the stored grant without clearing (purge owns the rows)", async () => {
    const vault = createMemoryGoogleCalendarVault();
    await vault.saveTokens(tokensFor(SUBJECT_B));
    const fetchImpl = vi.fn(async (): Promise<Response> => new Response(null, { status: 200 }));
    await expect(revokeStoredGoogleTokens(vault, { fetch: fetchImpl as unknown as typeof fetch })).resolves.toMatchObject({
      ok: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // Still stored: SettingsScreen's deleteEverything purge removes the rows next.
    expect((await vault.loadStoredTokens())?.accessToken).toBe("secret-access");
  });
});

describe("single-flight refresh + terminal invalid_grant (design §3.3.2)", () => {
  it("shares one in-flight refresh across concurrent callers and replaces the refresh token atomically", async () => {
    const vault = createMemoryGoogleCalendarVault();
    const stored = tokensFor(SUBJECT_A, { expiresAt: "2026-12-01T00:00:00.000Z" });
    await vault.saveTokens(stored);
    let cached: GoogleTokens | null = stored;
    const fetchImpl = vi.fn(async (): Promise<Response> => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return jsonResponse({
        access_token: "fresh-access",
        refresh_token: "fresh-refresh",
        expires_in: 3600,
        token_type: "Bearer",
        scope: GOOGLE_CALENDAR_EVENTS_SCOPE,
      });
    });
    const refresh = createSingleFlightTokenRefresher({
      vault,
      config: CONFIG,
      fetch: fetchImpl as unknown as typeof fetch,
      now: () => Date.parse("2026-12-01T00:30:00.000Z"),
      getCachedTokens: () => cached,
      setCachedTokens: (next) => {
        cached = next;
      },
      expectedContext: SUBJECT_A,
    });
    const [a, b, c] = await Promise.all([refresh(), refresh(), refresh()]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(a?.accessToken).toBe("fresh-access");
    expect(b).toBe(a);
    expect(c).toBe(a);
    const saved = await vault.loadTokens();
    expect(saved?.refreshToken).toBe("fresh-refresh");
    expect(saved?.context).toMatchObject({ subjectId: "subject-a", grantedScopes: [GOOGLE_CALENDAR_EVENTS_SCOPE] });
    // Latch released after completion: a later call refreshes again.
    await refresh();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("terminal invalid_grant clears tokens+state once and resolves null (no retry loop)", async () => {
    const vault = createMemoryGoogleCalendarVault();
    await vault.saveTokens(tokensFor(SUBJECT_A));
    await vault.saveState({ links: { "appt-1": { googleEventId: "g1", localUpdatedAt: "t", remoteUpdatedAt: "u" } }, context: SUBJECT_A });
    let cached: GoogleTokens | null = await vault.loadTokens();
    const onTerminal = vi.fn();
    const fetchImpl = vi.fn(async (): Promise<Response> => jsonResponse({ error: "invalid_grant" }, 400));
    const refresh = createSingleFlightTokenRefresher({
      vault,
      config: CONFIG,
      fetch: fetchImpl as unknown as typeof fetch,
      getCachedTokens: () => cached,
      setCachedTokens: (next) => {
        cached = next;
      },
      onTerminalInvalidGrant: onTerminal,
    });
    const [a, b] = await Promise.all([refresh(), refresh()]);
    expect(a).toBeNull();
    expect(b).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onTerminal).toHaveBeenCalledTimes(1);
    expect(cached).toBeNull();
    expect(await vault.loadStoredTokens()).toBeNull();
    expect((await vault.loadState()).links).toEqual({});
  });
});

describe("tenant/subject context guard (design §3.3.4)", () => {
  it("sealed vault: another subject sees disconnected + empty state, raw grant stays revocable, zero Google calls", async () => {
    const { db } = fakeDb();
    const key = await createDataKey();
    const vaultA = createGoogleCalendarVault(db, key);
    await vaultA.saveTokens(tokensFor(SUBJECT_A));
    await vaultA.saveState({
      links: { "appt-1": { googleEventId: "g1", localUpdatedAt: "t", remoteUpdatedAt: "u" } },
      syncToken: "tok-1",
      context: SUBJECT_A,
    });

    const vaultB = createGoogleCalendarVault(db, key, { expectedContext: SUBJECT_B });
    expect(await vaultB.loadTokens()).toBeNull();
    expect((await vaultB.loadState()).links).toEqual({});
    expect((await vaultB.loadState()).syncToken).toBeUndefined();
    // Revoke-only raw access still finds A's grant so Disconnect can revoke it.
    expect((await vaultB.loadStoredTokens())?.refreshToken).toBe("secret-refresh");

    const fetchImpl = vi.fn(async (): Promise<Response> => jsonResponse({ access_token: "should-not-happen" }));
    let cachedB: GoogleTokens | null = await vaultB.loadTokens();
    const refreshB = createSingleFlightTokenRefresher({
      vault: vaultB,
      config: CONFIG,
      fetch: fetchImpl as unknown as typeof fetch,
      getCachedTokens: () => cachedB,
      setCachedTokens: (next) => {
        cachedB = next;
      },
      expectedContext: SUBJECT_B,
    });
    await expect(refreshB()).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("memory vault applies the same guard", async () => {
    const vault = createMemoryGoogleCalendarVault({ expectedContext: SUBJECT_B });
    await vault.saveTokens(tokensFor(SUBJECT_A));
    expect(await vault.loadTokens()).toBeNull();
    expect((await vault.loadStoredTokens())?.accessToken).toBe("secret-access");
  });

  it("callback stamps session context; pending is cleared on mismatch/error attempts too", async () => {
    const vault = createMemoryGoogleCalendarVault({ expectedContext: SUBJECT_A });
    const pending = createMemoryPendingAuthStore();
    const fetchImpl = vi.fn(async (): Promise<Response> =>
      jsonResponse({
        access_token: "tok-live",
        refresh_token: "tok-refresh",
        expires_in: 3600,
        token_type: "Bearer",
        scope: GOOGLE_CALENDAR_EVENTS_SCOPE,
      }),
    );
    pending.save({ codeVerifier: "verifier-1", state: "state-1" });
    const ok = await completeGoogleOAuthRedirect(
      { config: CONFIG, pendingAuthStore: pending, vault, fetch: fetchImpl as unknown as typeof fetch, context: SUBJECT_A, now: () => Date.parse("2026-12-01T00:00:00.000Z") },
      "https://sancho.example/auth/google-callback?code=auth-code-1&state=state-1",
    );
    expect(ok).toBe(true);
    expect(pending.load()).toBeNull();
    const tokens = await vault.loadTokens();
    expect(tokens?.context).toEqual({
      ...SUBJECT_A,
      grantedScopes: [GOOGLE_CALENDAR_EVENTS_SCOPE],
      connectedAt: "2026-12-01T00:00:00.000Z",
    });

    // State mismatch: cleared, no exchange call.
    pending.save({ codeVerifier: "verifier-2", state: "state-2" });
    fetchImpl.mockClear();
    const mismatch = await completeGoogleOAuthRedirect(
      { config: CONFIG, pendingAuthStore: pending, vault, fetch: fetchImpl as unknown as typeof fetch, context: SUBJECT_A },
      "https://sancho.example/auth/google-callback?code=auth-code-2&state=WRONG",
    );
    expect(mismatch).toBe(false);
    expect(pending.load()).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();

    // Provider error: cleared as well.
    pending.save({ codeVerifier: "verifier-3", state: "state-3" });
    const denied = await completeGoogleOAuthRedirect(
      { config: CONFIG, pendingAuthStore: pending, vault, fetch: fetchImpl as unknown as typeof fetch, context: SUBJECT_A },
      "https://sancho.example/auth/google-callback?error=access_denied&state=state-3",
    );
    expect(denied).toBe(false);
    expect(pending.load()).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
