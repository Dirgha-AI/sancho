/**
 * FhirPort — the clinical-data read seam.
 *
 * Resources cross this boundary as opaque, vendor-neutral records: the port
 * knows a resource type and an id, nothing about wire formats. Adapters own
 * the protocol. Expected failures are typed refusals, never exceptions.
 */

/** One clinical record, independent of any exchange format. */
export interface ClinicalResource {
  readonly resourceType: string;
  readonly id: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface FhirRefusal {
  readonly ok: false;
  readonly code: "FHIR_UNAVAILABLE" | "FHIR_NOT_FOUND";
  readonly message: string;
}

export type FhirResult<T = ClinicalResource> = { readonly ok: true; readonly value: T } | FhirRefusal;

export interface FhirPort {
  /** Read one resource by type and id. A missing resource is a FHIR_NOT_FOUND refusal. */
  readonly read: (resourceType: string, id: string) => Promise<FhirResult>;
}

const DEFAULT_RESOURCES: readonly ClinicalResource[] = [
  { resourceType: "Patient", id: "p1", data: { name: "Example Patient", birthDate: "1990-04-12" } },
  { resourceType: "Observation", id: "o1", data: { code: "8867-4", value: 72, unit: "beats/min" } },
];

/** Deterministic in-memory adapter: resources are seeded once and only read. */
export class MockFhirAdapter implements FhirPort {
  readonly #resources: ReadonlyMap<string, ClinicalResource>;

  constructor(resources: readonly ClinicalResource[] = DEFAULT_RESOURCES) {
    this.#resources = new Map(resources.map((resource) => [`${resource.resourceType}/${resource.id}`, resource]));
  }

  async read(resourceType: string, id: string): Promise<FhirResult> {
    const resource = this.#resources.get(`${resourceType}/${id}`);
    if (resource === undefined) {
      return { ok: false, code: "FHIR_NOT_FOUND", message: `no ${resourceType}/${id} in the mock store` };
    }
    return { ok: true, value: resource };
  }
}

/** Fail-closed default: nothing is configured, so every operation refuses. */
export const unavailableFhirAdapter: FhirPort = {
  read: async () => ({ ok: false, code: "FHIR_UNAVAILABLE", message: "FHIR adapter is not configured" }),
};
