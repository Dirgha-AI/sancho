import { describe, expect, it } from "vitest";
import {
  toFhirAuditEvent,
  toFhirAuditExportBundle,
  toFhirProvenance,
  validateFhirAuditExportBundle,
  type AuditExportEntry,
} from "../src/index.js";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const AT = "2026-12-19T10:00:00.000Z";
const PREV = "a".repeat(64);
const HASH = "b".repeat(64);

function entry(overrides: Partial<AuditExportEntry> = {}): AuditExportEntry {
  return {
    eventId: EVENT_ID,
    atISO: AT,
    actorType: "clinician",
    actorId: "synthetic-clinician-subject",
    action: "cds_hook_invoked",
    organizationId: "org-a",
    caseId: CASE_ID,
    route: "POST /v1/cds-services/patient-view",
    metadata: { rules_fired: 1 },
    seq: 1,
    prevHash: PREV,
    hash: HASH,
    ...overrides,
  };
}

describe("FHIR R4 audit export", () => {
  it("maps one ledger row to an AuditEvent with structural actor, action and case entity", () => {
    const resource = toFhirAuditEvent(entry());
    expect(resource).toMatchObject({
      resourceType: "AuditEvent",
      id: EVENT_ID,
      type: { system: "urn:sancho:audit-action", code: "cds_hook_invoked" },
      action: "E",
      recorded: AT,
      outcome: "0",
      agent: [
        {
          who: {
            identifier: { system: "urn:sancho:actor", value: "synthetic-clinician-subject" },
            display: "clinician",
          },
          requestor: true,
        },
      ],
      source: {
        site: "org-a",
        observer: { identifier: { system: "urn:sancho:application", value: "sancho" }, display: "Sancho" },
      },
      entity: [
        {
          what: { reference: `Patient/${CASE_ID}` },
          type: { system: "urn:sancho:entity", code: "case" },
        },
      ],
    });
    expect(JSON.stringify(resource)).not.toContain("rules_fired");
  });

  it("maps the same row to a Provenance targeting the AuditEvent and carrying the chain hashes", () => {
    const resource = toFhirProvenance(entry());
    expect(resource).toMatchObject({
      resourceType: "Provenance",
      id: `prov-${EVENT_ID}`,
      target: [{ reference: `AuditEvent/${EVENT_ID}` }],
      recorded: AT,
      activity: { coding: [{ system: "urn:sancho:audit-action", code: "cds_hook_invoked" }] },
      agent: [
        {
          type: {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
                code: "performer",
              },
            ],
          },
          who: { identifier: { system: "urn:sancho:actor", value: "synthetic-clinician-subject" } },
        },
      ],
      entity: [
        { role: "derivation", what: { identifier: { system: "urn:sancho:ledger-prev-hash", value: PREV } } },
        { role: "source", what: { identifier: { system: "urn:sancho:ledger-hash", value: HASH } } },
      ],
    });
  });

  it("builds a valid collection bundle with resolvable fullUrls and one AuditEvent + Provenance per row", () => {
    const bundle = toFhirAuditExportBundle(
      [
        entry(),
        entry({
          eventId: "33333333-3333-4333-8333-333333333333",
          actorType: "system",
          actorId: "sancho-server",
          action: "config_applied",
          caseId: undefined,
          seq: 2,
          prevHash: HASH,
          hash: "c".repeat(64),
        }),
      ],
      { timestamp: AT },
    );
    expect(validateFhirAuditExportBundle(bundle)).toEqual([]);
    expect(bundle.resourceType).toBe("Bundle");
    expect(bundle.type).toBe("collection");
    expect(bundle.entry).toHaveLength(4);
    const fullUrls = bundle.entry.map((item) => item.fullUrl);
    expect(new Set(fullUrls).size).toBe(4);
    for (const url of fullUrls) {
      expect(url).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    }
    const auditEvents = bundle.entry.filter((item) => item.resource.resourceType === "AuditEvent");
    const provenances = bundle.entry.filter((item) => item.resource.resourceType === "Provenance");
    expect(auditEvents).toHaveLength(2);
    expect(provenances).toHaveLength(2);
    expect(JSON.stringify(bundle)).not.toContain("rules_fired");
  });

  it("reports structural problems without echoing resource values", () => {
    const bundle = toFhirAuditExportBundle([entry()], { timestamp: AT });
    const broken = structuredClone(bundle) as unknown as { entry: { resource: Record<string, unknown> }[] };
    broken.entry[1]!.resource.target = [{ reference: "AuditEvent/missing" }];
    const problems = validateFhirAuditExportBundle(broken);
    expect(problems).toEqual([
      expect.objectContaining({ path: "entry[1].resource.target", message: "target AuditEvent is missing" }),
    ]);
    expect(JSON.stringify(problems)).not.toContain("synthetic-clinician-subject");
  });
});
