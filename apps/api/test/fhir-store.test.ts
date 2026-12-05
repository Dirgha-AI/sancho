import { FhirStoreError } from "@sancho/core";
import { describe, expect, it } from "vitest";
import {
  HttpFhirStoreConfigError,
  createFhirStoreFromEnv,
  createHttpFhirStore,
  resolveHttpFhirStoreConfig,
  type FhirFetch,
  type FhirFetchResponse,
} from "../src/providers/fhir-store.js";

// No network and no live FHIR server in this suite: the HTTP adapter is
// exercised against a local fake fetch handler that records requests and
// returns canned FHIR responses. The contract under test is the client's
// request translation and response mapping; whether a real Medplum/HAPI
// server accepts these requests is the deployment decision's follow-on
// (docs/fhir-store-decision.md).
const AT = "2026-12-05T10:00:00.000Z";
const BASE_URL = "http://fhir.example.invalid";
const SYNTHETIC_TOKEN = "synthetic-token-for-contract-test-only";

const context = {
  actorId: "clinician-1",
  actorRole: "clinician" as const,
  atISO: AT,
};

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): FhirFetchResponse {
  const normalised = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => normalised.get(name.toLowerCase()) ?? null },
    json: async () => body,
  };
}

function fakeFetch(handler: (call: RecordedCall) => FhirFetchResponse): { fetchFn: FhirFetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchFn: FhirFetch = async (url, init) => {
    const call: RecordedCall = {
      url,
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? null : (JSON.parse(init.body) as unknown),
    };
    calls.push(call);
    return handler(call);
  };
  return { fetchFn, calls };
}

const patient = {
  resourceType: "Patient",
  id: "patient-1",
  identifier: [{ system: "urn:sancho:abha-number", value: "12-3456-7890" }],
};

describe("HTTP FHIR store construction gate", () => {
  it("resolves env: absent config is null, token-only or invalid base URL fails closed by name without values", () => {
    expect(resolveHttpFhirStoreConfig({})).toBeNull();
    expect(createFhirStoreFromEnv({})).toBeNull();
    expect(() => resolveHttpFhirStoreConfig({ FHIR_STORE_ACCESS_TOKEN: SYNTHETIC_TOKEN })).toThrowError(
      HttpFhirStoreConfigError,
    );
    try {
      resolveHttpFhirStoreConfig({ FHIR_STORE_ACCESS_TOKEN: SYNTHETIC_TOKEN });
      throw new Error("expected token-only env to refuse");
    } catch (error) {
      if (error instanceof HttpFhirStoreConfigError) {
        expect(error.missing).toEqual(["FHIR_STORE_BASE_URL"]);
        expect(error.message).not.toContain(SYNTHETIC_TOKEN);
      }
    }
    expect(() =>
      resolveHttpFhirStoreConfig({ FHIR_STORE_BASE_URL: "https://user:pass@fhir.example.invalid" }),
    ).toThrowError(HttpFhirStoreConfigError);
    expect(() => createHttpFhirStore({ baseUrl: "ftp://fhir.example.invalid" })).toThrowError(
      HttpFhirStoreConfigError,
    );
    expect(() => createHttpFhirStore({ baseUrl: "" })).toThrowError(HttpFhirStoreConfigError);
  });

  it("constructs from full synthetic env without any network call", async () => {
    const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, patient));
    const store = createFhirStoreFromEnv(
      { FHIR_STORE_BASE_URL: `${BASE_URL}/`, FHIR_STORE_ACCESS_TOKEN: SYNTHETIC_TOKEN },
      { fetchFn },
    );
    expect(store?.storeId).toBe("http-fhir");
    expect(calls).toEqual([]);
  });
});

describe("HTTP FHIR store contract against a local fake handler", () => {
  it("creates by POST and derives id/version from the Location header", async () => {
    const { fetchFn, calls } = fakeFetch(() =>
      jsonResponse(201, {}, { location: `${BASE_URL}/Patient/patient-1/_history/1`, etag: 'W/"1"' }),
    );
    const store = createHttpFhirStore({ baseUrl: BASE_URL, accessToken: SYNTHETIC_TOKEN }, fetchFn);
    const stored = await store.create(patient, context);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toBe(`${BASE_URL}/Patient`);
    expect(calls[0]?.headers["content-type"]).toBe("application/fhir+json");
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${SYNTHETIC_TOKEN}`);
    expect(calls[0]?.body).toEqual(patient);
    expect(stored.resource.id).toBe("patient-1");
    expect(stored.versionId).toBe("1");
  });

  it("reads by GET, maps 404 to null, and vreads through _history", async () => {
    const { fetchFn, calls } = fakeFetch((call) =>
      call.url.endsWith("/_history/2")
        ? jsonResponse(200, { ...patient, meta: { versionId: "2", lastUpdated: AT } })
        : call.url.endsWith("missing-id")
          ? jsonResponse(404, {})
          : jsonResponse(200, { ...patient, meta: { versionId: "1", lastUpdated: AT } }),
    );
    const store = createHttpFhirStore({ baseUrl: BASE_URL }, fetchFn);
    expect((await store.read("Patient", "patient-1"))?.versionId).toBe("1");
    expect(await store.read("Patient", "missing-id")).toBeNull();
    expect((await store.vread("Patient", "patient-1", "2"))?.versionId).toBe("2");
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);
    expect(calls[2]?.url).toBe(`${BASE_URL}/Patient/patient-1/_history/2`);
  });

  it("updates by PUT with the id in the path and refuses an id mismatch before any request", async () => {
    const { fetchFn, calls } = fakeFetch(() => jsonResponse(200, { ...patient, meta: { versionId: "2" } }));
    const store = createHttpFhirStore({ baseUrl: BASE_URL }, fetchFn);
    const stored = await store.update("Patient", "patient-1", patient, context);
    expect(stored.versionId).toBe("2");
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.url).toBe(`${BASE_URL}/Patient/patient-1`);
    await expect(store.update("Patient", "patient-1", { ...patient, id: "other" }, context)).rejects.toThrowError(
      expect.objectContaining({ code: "id_mismatch" }),
    );
    expect(calls).toHaveLength(1);
  });

  it("translates port search params to FHIR search parameters", async () => {
    const { fetchFn, calls } = fakeFetch(() =>
      jsonResponse(200, {
        resourceType: "Bundle",
        type: "searchset",
        entry: [{ resource: { ...patient, meta: { versionId: "1", lastUpdated: AT } } }],
      }),
    );
    const store = createHttpFhirStore({ baseUrl: BASE_URL }, fetchFn);

    const byAbha = await store.search({ resourceType: "Patient", abhaNumber: "12-3456-7890" });
    expect(byAbha).toHaveLength(1);
    expect(new URL(calls[0]?.url ?? "").searchParams.get("identifier")).toBe(
      "urn:sancho:abha-number|12-3456-7890",
    );

    await store.search({ resourceType: "Observation", patientId: "patient-1", dateFrom: "2026-12-05", dateTo: "2026-12-06" });
    const url = new URL(calls[1]?.url ?? "");
    expect(url.pathname).toBe("/Observation");
    expect(url.searchParams.get("patient")).toBe("patient-1");
    expect(url.searchParams.getAll("date")).toEqual(["ge2026-12-05", "le2026-12-06"]);

    // ABHA exists only on Patient: the adapter short-circuits instead of
    // asking another resource type for an identifier it cannot have.
    const before = calls.length;
    expect(await store.search({ resourceType: "Observation", abhaNumber: "12-3456-7890" })).toEqual([]);
    expect(calls).toHaveLength(before);
  });

  it("submits a transaction bundle and maps response entries back in order", async () => {
    const { fetchFn, calls } = fakeFetch(() =>
      jsonResponse(200, {
        resourceType: "Bundle",
        type: "transaction-response",
        entry: [
          { response: { location: `${BASE_URL}/Patient/patient-1/_history/3` } },
          { response: { location: `${BASE_URL}/Encounter/encounter-1/_history/1` } },
        ],
      }),
    );
    const store = createHttpFhirStore({ baseUrl: BASE_URL }, fetchFn);
    const stored = await store.submitTransaction(
      [
        { method: "update", resource: patient },
        { method: "create", resource: { resourceType: "Encounter", id: "encounter-1" } },
      ],
      context,
    );
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toBe(`${BASE_URL}/`);
    const body = calls[0]?.body as { type: string; entry: { request: { method: string; url: string } }[] };
    expect(body.type).toBe("transaction");
    expect(body.entry.map((entry) => entry.request)).toEqual([
      { method: "PUT", url: "Patient/patient-1" },
      { method: "POST", url: "Encounter" },
    ]);
    expect(stored.map((entry) => entry.versionId)).toEqual(["3", "1"]);
  });

  it("reads history oldest-first and maps server errors to port error codes", async () => {
    const { fetchFn } = fakeFetch((call) => {
      if (call.url.endsWith("/_history")) {
        return jsonResponse(200, {
          resourceType: "Bundle",
          type: "history",
          entry: [
            { resource: { ...patient, meta: { versionId: "2", lastUpdated: "2026-12-05T11:00:00.000Z" } } },
            { resource: { ...patient, meta: { versionId: "1", lastUpdated: AT } } },
          ],
        });
      }
      return jsonResponse(400, { resourceType: "OperationOutcome" });
    });
    const store = createHttpFhirStore({ baseUrl: BASE_URL }, fetchFn);
    const history = await store.history("Patient", "patient-1");
    expect(history.map((version) => version.versionId)).toEqual(["1", "2"]);
    expect(history.map((version) => version.seq)).toEqual([1, 2]);
    await expect(store.create(patient, context)).rejects.toBeInstanceOf(FhirStoreError);
    await expect(store.create(patient, context)).rejects.toThrowError(
      expect.objectContaining({ code: "validation_failed" }),
    );
  });
});
