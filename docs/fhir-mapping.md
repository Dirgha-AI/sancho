# Sancho → FHIR R4 mapping (store port, sancho-M6)

Generated from `packages/core/src/fhir/mapping.ts` (mapping version
1.0.0) by `node scripts/fhir-mapping-docs.mjs`. Every example below is
output of that code on a fixed synthetic Hindi spoken-intake case — no
hand-written JSON, no real patient data. Run the generator with
`--check` to prove this file still matches the code.

This layer is the *store* mapping: resources meant to live in a FHIR
server between visits, behind the `FhirStore` port
(`packages/core/src/fhir/port.ts`). It is distinct from the
document-bundle export (`toFhirR4Bundle` in `packages/core/src/fhir.ts`),
which stays the hand-off artefact. No FHIR server is deployed by this
milestone — the port has an in-memory implementation for tests and the
offline demo, and an HTTP client skeleton
(`apps/api/src/providers/fhir-store.ts`) that is constructed only with
explicit base-URL config and is never exercised against a live server
here. The clinic box selects that port's SQLite adapter at boot (M9) and
serves it over the clinician-only `/v1/fhir` routes, so the box's records
survive a restart and a restore; that is an adapter behind the port, not a
FHIR server. Contract tests run against a local fake HTTP handler. The server
choice is drafted, not executed: see `docs/fhir-store-decision.md`.

## Mapping table

| Sancho source | FHIR R4 resource | Key fields and rules |
|---|---|---|
| Case record | `Patient` | Deterministic id = case id. Identifiers: pseudonymous-case system (the case id) and the ABHA-number system, whose value is empty until M7 identity work links an ABHA number — the field is present, no linkage is invented. |
| Case record | `Encounter` | Status follows clinician status (`draft→planned`, `needs_review→in-progress`, `approved→finished`); class AMB from the standard HL7 v3-ActCode system; period starts at intake time. |
| Transcript (original language) | `DocumentReference` (source quote) | Carries the original-language transcript as base64 text content. Every spoken fact's Observation points back to it via `derivedFrom`. Absent when there is no transcript. |
| Each reported fact | `Observation` | Code from the in-tree `urn:sancho:reported-fact` system (code = fact key). Status `final` only when the fact is clinician-confirmed or edited, else `preliminary`. `valueString` is the clinician value when edited, else the drafted value. `derivedFrom` → source quote; the note keeps the original text, its language, and the evidence span `start:end`. Spoken facts carry the pack id and `review_state` in `meta.tag`. |
| Red-flag routing `triggered` or `unclear` | `Flag` + `Communication` | Flag code display is marked system `pending-licence` (no fabricated SNOMED/LOINC code). Communication payload records the deterministic routing action (`emergency` or `clinician_review_unclear`). No Flag/Communication when the screen is explicitly negative or not run. |
| Consent artefact reference (id + digest) | `Consent` | Scope `patient-privacy` (standard HL7 consentscope). The artefact is referenced by id + digest in extensions only — never embedded, never re-signed (see `docs/ABDM-CORRECTION.md`). |
| Clinician sign-off + receipt reference (id + digest) | `Provenance` + `Binary` | Provenance agent includes the signing clinician; targets every mapped resource. The Binary carries receipt id + digest in extensions and deliberately has **no `data`** — the receipt artefact stays in the receipt store, bound by digest. |
| Processing provenance steps | `Provenance` (same resource) | One Provenance per case: ASR/extract steps from the case record, plus the clinician sign-off agent when present. |

Every mapped resource carries `meta.tag` with the mapping version
(system `urn:sancho:fhir-mapping-version`, code `1.0.0`). References use
the `urn:uuid:<id>` form the existing export already uses, and every
reference in a mapped set resolves within the set — enforced by
`validateFhirResources`.

## Provenance and versioning rules

- **Every write carries who/when/why.** The port's `FhirWriteContext`
  (actor id + role, timestamp, optional session id, pack id + review
  state for spoken-intake-derived facts, reason) is stamped by the store
  into resource meta: `lastUpdated`, `versionId`, a session tag, and a
  pack-review-state tag. A receiving system sees the confidence context
  without asking Sancho.
- **No silent upgrade.** A fact derived from an unreviewed
  (`machine_draft`) language pack keeps `machine_draft` in its meta.
  The mapping copies the pack state it is given; it never invents
  `clinician_reviewed`.
- **Updates never mutate history.** `update` appends a new version
  (`versionId` 1, 2, …); `history` and `vread` read prior versions
  unchanged. Reads return deep copies, so a caller cannot mutate stored
  history through a returned resource.
- **Transactions are atomic** in the in-memory store: every entry is
  validated before any is applied.

## Search surface the pilot needs

Coded with the port's `FhirSearchParams` and translated to FHIR REST
parameters by the HTTP adapter:

| Port param | FHIR translation | Meaning |
|---|---|---|
| `resourceType` | path segment (`GET /<Type>`) | Restrict to one resource type. |
| `abhaNumber` | `identifier=urn:sancho:abha-number\|<value>` (Patient only) | Patient lookup by ABHA number. Empty until M7; searching a number no patient has returns nothing. |
| `patientId` | `patient=<id>` (`_id=<id>` on Patient) | Observations/encounters for one patient; matches subject references. |
| `dateFrom` / `dateTo` | `date=ge<from>`, `date=le<to>` | Encounter date range (inclusive; date-only bounds cover the whole day). |

The in-memory implementation applies the same filters to the latest
version of each resource; tests prove filtering (ABHA hit/miss, per-patient
observations, date-range exclusion), not just round-trips.

## Interop honesty

- **Validator in tree:** `validateFhirR4Bundle` /`validateFhirResources`
  in `packages/core/src/fhir.ts` are offline structural FHIR R4 checks
  (required fields per resource type, plus reference integrity — every
  `derivedFrom`/subject reference resolves). They are **not** the full
  FHIR validator.
- **Full external validation is follow-on:** `scripts/validate-fhir.mjs`
  already posts bundles to the official HL7 validator container
  (`hapifhir/org.hl7.fhir.validator-wrapper`, Apache-2.0) when
  `FHIR_VALIDATOR_URL` is set. Running it against the store mapping is
  part of the deployment decision's follow-on work, not this milestone:
  no server or validator container is installed here.
- **Terminology:** codes come only from valuesets already in the tree
  (the Sancho reported-fact system, standard HL7 code systems). SNOMED CT
  and LOINC display concepts are marked `system: pending-licence`; no
  fabricated codes are emitted. Resolving terminology licensing
  (LOINC terms, SNOMED CT affiliate licence via the NRC) is GAP-REGISTER
  R3 — a contract step, not code.

## Examples (generated)

### Patient

```json
{
  "resourceType": "Patient",
  "id": "22222222-2222-4222-8222-222222222222",
  "identifier": [
    {
      "system": "urn:sancho:pseudonymous-case",
      "value": "22222222-2222-4222-8222-222222222222"
    },
    {
      "system": "urn:sancho:abha-number",
      "value": ""
    }
  ],
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      }
    ]
  }
}
```

### Encounter

```json
{
  "resourceType": "Encounter",
  "id": "encounter-22222222-2222-4222-8222-222222222222",
  "status": "in-progress",
  "class": {
    "system": "http://terminology.hl7.org/CodeSystem/v3-ActCode",
    "code": "AMB",
    "display": "ambulatory"
  },
  "subject": {
    "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
  },
  "period": {
    "start": "2026-12-05T10:00:00.000Z"
  },
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      }
    ]
  }
}
```

### Observation (drafted spoken fact, pack state in meta)

```json
{
  "resourceType": "Observation",
  "id": "observation-33333333-3333-4333-8333-333333333333",
  "status": "preliminary",
  "code": {
    "coding": [
      {
        "system": "urn:sancho:reported-fact",
        "code": "symptom",
        "display": "symptom"
      }
    ],
    "text": "symptom"
  },
  "subject": {
    "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
  },
  "encounter": {
    "reference": "urn:uuid:encounter-22222222-2222-4222-8222-222222222222"
  },
  "effectiveDateTime": "2026-12-05T10:00:00.000Z",
  "valueString": "chest pain",
  "derivedFrom": [
    {
      "reference": "urn:uuid:source-quote-22222222-2222-4222-8222-222222222222"
    }
  ],
  "note": [
    {
      "text": "सीने में दर्द",
      "extension": [
        {
          "url": "urn:sancho:annotation-language",
          "valueCode": "hi"
        },
        {
          "url": "urn:sancho:evidence-span",
          "valueString": "0:13"
        }
      ]
    }
  ],
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      },
      {
        "system": "urn:sancho:pack-review-state",
        "code": "machine_draft"
      }
    ]
  }
}
```

### DocumentReference (source quote)

```json
{
  "resourceType": "DocumentReference",
  "id": "source-quote-22222222-2222-4222-8222-222222222222",
  "status": "current",
  "subject": {
    "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
  },
  "date": "2026-12-05T10:00:00.000Z",
  "type": {
    "text": "Intake source quote"
  },
  "content": [
    {
      "contentType": "text/plain; charset=utf-8",
      "language": "hi",
      "data": "4KS44KWA4KSo4KWHIOCkruClh+CkgiDgpKbgpLDgpY3gpKYg4KS54KWI",
      "title": "Original-language evidence"
    }
  ],
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      }
    ]
  }
}
```

### Flag and Communication (clinician_review_unclear case)

```json
{
  "resourceType": "Flag",
  "id": "flag-22222222-2222-4222-8222-222222222222",
  "status": "active",
  "category": [
    {
      "coding": [
        {
          "system": "http://terminology.hl7.org/CodeSystem/flag-category",
          "code": "clinical",
          "display": "Clinical"
        }
      ]
    }
  ],
  "code": {
    "coding": [
      {
        "system": "pending-licence",
        "display": "Red-flag escalation"
      }
    ],
    "text": "Red-flag escalation"
  },
  "subject": {
    "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
  },
  "encounter": {
    "reference": "urn:uuid:encounter-22222222-2222-4222-8222-222222222222"
  },
  "period": {
    "start": "2026-12-05T10:00:00.000Z"
  },
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      },
      {
        "system": "urn:sancho:pack-review-state",
        "code": "machine_draft"
      }
    ]
  }
}
```

```json
{
  "resourceType": "Communication",
  "id": "communication-22222222-2222-4222-8222-222222222222",
  "status": "completed",
  "category": [
    {
      "text": "Red-flag escalation"
    }
  ],
  "subject": {
    "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
  },
  "encounter": {
    "reference": "urn:uuid:encounter-22222222-2222-4222-8222-222222222222"
  },
  "payload": [
    {
      "contentString": "Red-flag routing: clinician_review_unclear"
    }
  ],
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      },
      {
        "system": "urn:sancho:pack-review-state",
        "code": "machine_draft"
      }
    ]
  }
}
```

### Consent (artefact by id + digest only)

```json
{
  "resourceType": "Consent",
  "id": "consent-22222222-2222-4222-8222-222222222222",
  "status": "active",
  "scope": {
    "coding": [
      {
        "system": "http://terminology.hl7.org/CodeSystem/consentscope",
        "code": "patient-privacy",
        "display": "Patient Privacy"
      }
    ]
  },
  "category": [
    {
      "text": "Sancho intake consent artefact reference"
    }
  ],
  "patient": {
    "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
  },
  "dateTime": "2026-12-05T10:00:00.000Z",
  "extension": [
    {
      "url": "urn:sancho:consent-artefact-id",
      "valueString": "consent-artefact-synthetic-1"
    },
    {
      "url": "urn:sancho:consent-artefact-digest",
      "valueString": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  ],
  "provision": {
    "type": "permit"
  },
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      }
    ]
  }
}
```

### Binary (receipt reference, hash only, no data element)

```json
{
  "resourceType": "Binary",
  "id": "receipt-22222222-2222-4222-8222-222222222222",
  "contentType": "application/x-sancho-receipt-reference",
  "extension": [
    {
      "url": "urn:sancho:receipt-id",
      "valueString": "77777777-7777-4777-8777-777777777777"
    },
    {
      "url": "urn:sancho:receipt-digest",
      "valueString": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  ],
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      }
    ]
  }
}
```

### Provenance (processing steps + clinician sign-off)

```json
{
  "resourceType": "Provenance",
  "id": "provenance-22222222-2222-4222-8222-222222222222",
  "recorded": "2026-12-05T10:05:00.000Z",
  "target": [
    {
      "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
    },
    {
      "reference": "urn:uuid:encounter-22222222-2222-4222-8222-222222222222"
    },
    {
      "reference": "urn:uuid:source-quote-22222222-2222-4222-8222-222222222222"
    },
    {
      "reference": "urn:uuid:observation-33333333-3333-4333-8333-333333333333"
    },
    {
      "reference": "urn:uuid:flag-22222222-2222-4222-8222-222222222222"
    },
    {
      "reference": "urn:uuid:communication-22222222-2222-4222-8222-222222222222"
    },
    {
      "reference": "urn:uuid:consent-22222222-2222-4222-8222-222222222222"
    },
    {
      "reference": "urn:uuid:receipt-22222222-2222-4222-8222-222222222222"
    }
  ],
  "agent": [
    {
      "type": {
        "text": "asr"
      },
      "who": {
        "display": "synthetic-provider synthetic-model"
      }
    },
    {
      "type": {
        "text": "clinician sign-off"
      },
      "who": {
        "display": "clinician-1"
      },
      "when": "2026-12-05T10:05:00.000Z"
    }
  ],
  "entity": [
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "derivation"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:22222222-2222-4222-8222-222222222222"
        }
      ]
    },
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "derivation"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:encounter-22222222-2222-4222-8222-222222222222"
        }
      ]
    },
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "derivation"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:source-quote-22222222-2222-4222-8222-222222222222"
        }
      ]
    },
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "derivation"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:observation-33333333-3333-4333-8333-333333333333"
        }
      ]
    },
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "derivation"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:flag-22222222-2222-4222-8222-222222222222"
        }
      ]
    },
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "derivation"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:communication-22222222-2222-4222-8222-222222222222"
        }
      ]
    },
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "derivation"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:consent-22222222-2222-4222-8222-222222222222"
        }
      ]
    },
    {
      "role": {
        "coding": [
          {
            "system": "http://hl7.org/fhir/R4/provenance-entity-role",
            "code": "source"
          }
        ]
      },
      "what": [
        {
          "reference": "urn:uuid:receipt-22222222-2222-4222-8222-222222222222"
        }
      ]
    }
  ],
  "meta": {
    "tag": [
      {
        "system": "urn:sancho:fhir-mapping-version",
        "code": "1.0.0"
      },
      {
        "system": "urn:sancho:pack-review-state",
        "code": "machine_draft"
      }
    ]
  }
}
```

## Pilot fit

The M5 pilot pack (`research/sancho-pilot/PILOT-SOW.md` §7) measures
time-to-brief, red-flag escalation recall, clinician acceptance and
safety stops over a 14-day single-site pilot. This layer is the part
that lets those measurements exist longitudinally: briefs, encounters
and observations can live between visits with provenance and version
history, and ABDM alignment (M1 identity → M2 share as HIP → M3 fetch as
HIU) gains the HIP-side resource store it was missing. It does not by
itself satisfy any SOW metric — record storage is not measurement.
