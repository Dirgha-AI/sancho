import type { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { FhirSearchParams, FhirStoreError, type FhirResource, type FhirStore } from "@sancho/core";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import type { ClinicRuntime } from "../clinic/runtime.js";

const RESOURCE_TYPE = /^[A-Z][A-Za-z]{1,63}$/;
const RESOURCE_ID = /^[A-Za-z0-9.-]{1,64}$/;
const QUERY_KEYS = new Set(["type", "patient", "from", "to", "abha"]);

/**
 * The minimum a stored resource needs. The object is loose on purpose: a FHIR resource is open by definition, and
 * stripping unknown elements here would silently change the record. The port validates the rest on write.
 */
const FhirResourceShape = z.looseObject({
  resourceType: z.string().regex(RESOURCE_TYPE),
  id: z.string().regex(RESOURCE_ID),
});

/** The port's error codes mapped onto the gateway envelope, so a caller sees `not_found`, never a 500 for a typo. */
function apiErrorFor(error: FhirStoreError): ApiError {
  switch (error.code) {
    case "not_found":
      return new ApiError("not_found");
    case "already_exists":
      return new ApiError("conflict");
    case "transport_failed":
      return new ApiError("provider_error");
    case "not_configured":
      return new ApiError("provider_unconfigured");
    case "store_corrupt":
      return new ApiError("internal_error");
    case "id_mismatch":
    case "invalid_resource":
    case "invalid_write_context":
    case "validation_failed":
      return new ApiError("invalid_request");
  }
}

/**
 * The box's FHIR store, reachable over the API so records written before a restart are still found after one.
 *
 * This is a thin route over the `FhirStore` port, not a FHIR server (POLICY.md): no terminology service, no
 * search implementation of its own, and no second source of truth. Clinicians only — a patient token cannot
 * write to the record store, and the write context names the signing clinician.
 */
export function registerFhirRoutes(
  app: Hono,
  store: FhirStore,
  clinic: ClinicRuntime,
  now: () => number,
): void {
  function caller(c: Context): { actorId: string; actorRole: "clinician"; atISO: string } {
    const tenant = clinic.requireClinician(c);
    return { actorId: tenant.subjectId, actorRole: "clinician", atISO: new Date(now()).toISOString() };
  }

  function resourceTypeOf(c: Context): string {
    const type = c.req.param("type") ?? "";
    if (!RESOURCE_TYPE.test(type)) throw new ApiError("invalid_request", ["type"]);
    return type;
  }

  function idOf(c: Context): string {
    const id = c.req.param("id") ?? "";
    if (!RESOURCE_ID.test(id)) throw new ApiError("invalid_request", ["id"]);
    return id;
  }

  async function call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof FhirStoreError) throw apiErrorFor(error);
      throw error;
    }
  }

  app.post("/v1/fhir/:type", async (c) => {
    const type = resourceTypeOf(c);
    const actor = caller(c);
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = FhirResourceShape.safeParse(body);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    if (parsed.data.resourceType !== type) throw new ApiError("invalid_request", ["resourceType"]);
    const stored = await call(() => store.create(parsed.data as FhirResource, actor));
    return c.json(stored, 201);
  });

  app.put("/v1/fhir/:type/:id", async (c) => {
    const type = resourceTypeOf(c);
    const id = idOf(c);
    const actor = caller(c);
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = FhirResourceShape.safeParse(body);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    if (parsed.data.resourceType !== type || parsed.data.id !== id) throw new ApiError("invalid_request", ["id"]);
    const stored = await call(() => store.update(type, id, parsed.data as FhirResource, actor));
    return c.json(stored);
  });

  app.get("/v1/fhir/:type/:id/_history", async (c) => {
    const type = resourceTypeOf(c);
    const id = idOf(c);
    caller(c);
    return c.json({ items: await call(() => store.history(type, id)) });
  });

  app.get("/v1/fhir/:type/:id", async (c) => {
    const type = resourceTypeOf(c);
    const id = idOf(c);
    caller(c);
    const stored = await call(() => store.read(type, id));
    if (stored === null) throw new ApiError("not_found");
    return c.json(stored);
  });

  app.get("/v1/fhir", async (c) => {
    caller(c);
    const queries = c.req.queries();
    if (Object.keys(queries).some((key) => !QUERY_KEYS.has(key))) throw new ApiError("invalid_request", ["query"]);
    const once = (name: string): string | undefined => {
      const values = queries[name] ?? [];
      if (values.length > 1) throw new ApiError("invalid_request", [name]);
      return values[0];
    };
    const params: Record<string, string> = {};
    for (const [key, value] of [
      ["resourceType", once("type")],
      ["patientId", once("patient")],
      ["dateFrom", once("from")],
      ["dateTo", once("to")],
      ["abhaNumber", once("abha")],
    ] as const) {
      if (value !== undefined) params[key] = value;
    }
    const parsed = FhirSearchParams.safeParse(params);
    if (!parsed.success) throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    return c.json({ items: await call(() => store.search(parsed.data)) });
  });
}
