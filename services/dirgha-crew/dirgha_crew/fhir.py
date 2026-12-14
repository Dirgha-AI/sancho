"""HL7 FHIR R4 document Bundle export — Python twin of `packages/core/src/fhir.ts`.

Builds the same pseudonymous document Bundle the TypeScript exporter builds: a
Composition first, then the Patient, evidence Observations and DocumentReference,
MedicationRequests, and Provenance, with `urn:uuid:` references that resolve inside
the bundle. A MedicationRequest is emitted only for a prescription with a matching
clinician approval audit event (`approve_instruction` by the prescribing clinician at
the approved instant for this case) — unapproved prescriptions and OCR candidates
never enter the bundle.

Also mirrors the TypeScript structural validator: it reports problems as
`{"path": ..., "message": ...}` and never returns resource values.
"""

from __future__ import annotations

import base64
import re
from typing import Any, Mapping

UCUM = "http://unitsofmeasure.org"
_COMPOSITION_STATUSES = frozenset({"preliminary", "final", "amended", "entered-in-error"})

# `urn:uuid:` values must be valid lowercase UUIDs, but resource ids here are
# prefixed (`observation-<fact uuid>`). Each derived resource kind XORs a fixed
# tag into the first byte of the embedded UUID and sets RFC 4122 version/
# variant bits, so the mapping is deterministic, injective per kind for a given
# underlying UUID, and the Patient keeps the case UUID unchanged. Mirrors
# `uuidForResource` in packages/core/src/fhir.ts.
_RESOURCE_UUID_TAGS = {
    "Composition": 0x11,
    "Observation": 0x22,
    "DocumentReference": 0x33,
    "MedicationRequest": 0x44,
    "Provenance": 0x55,
}
_EMBEDDED_UUID = re.compile(
    r"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$", re.IGNORECASE
)
_URN_UUID_FULL_URL = re.compile(
    r"^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
)
_PROVENANCE_ENTITY_ROLES = frozenset(
    {"derivation", "revision", "quotation", "source", "removal"}
)
_PROVENANCE_AGENT_TYPE_SYSTEM = (
    "http://terminology.hl7.org/CodeSystem/provenance-participant-type"
)
_PROVENANCE_AGENT_TYPE_CODES = frozenset(
    {
        "enterer",
        "performer",
        "author",
        "verifier",
        "legal",
        "attester",
        "informant",
        "custodian",
        "assembler",
        "composer",
    }
)


def _format_uuid(raw: bytes) -> str:
    hex_digits = raw.hex()
    return "-".join(
        [
            hex_digits[0:8],
            hex_digits[8:12],
            hex_digits[12:16],
            hex_digits[16:20],
            hex_digits[20:32],
        ]
    )


def _uuid_for_resource(resource_type: str, resource_id: str) -> str:
    tag = _RESOURCE_UUID_TAGS.get(resource_type, 0)
    match = _EMBEDDED_UUID.search(resource_id)
    if match is not None:
        raw = bytearray(bytes.fromhex(match.group(1).replace("-", "").lower()))
        if tag == 0:
            return _format_uuid(bytes(raw))
        raw[0] ^= tag
        raw[6] = (raw[6] & 0x0F) | 0x50
        raw[8] = (raw[8] & 0x3F) | 0x80
        return _format_uuid(bytes(raw))
    # Fallback for non-UUID ids: deterministic FNV-1a expansion, mirrored in TS.
    seed = f"{resource_type}:{resource_id}".encode("utf-8")
    raw = bytearray()
    for block in range(4):
        digest = (2166136261 ^ (((block + 1) * 0x9E3779B1) & 0xFFFFFFFF)) & 0xFFFFFFFF
        for byte in seed:
            digest = ((digest ^ byte) * 16777619) & 0xFFFFFFFF
        raw.extend(digest.to_bytes(4, "little"))
    raw[6] = (raw[6] & 0x0F) | 0x50
    raw[8] = (raw[8] & 0x3F) | 0x80
    return _format_uuid(bytes(raw))


def _provenance_agent_type(stage: str) -> dict[str, Any]:
    return {
        "coding": [
            {
                "system": _PROVENANCE_AGENT_TYPE_SYSTEM,
                "code": stage if stage in _PROVENANCE_AGENT_TYPE_CODES else "assembler",
            }
        ],
        "text": stage,
    }


def _require_mapping(value: Any, field: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ValueError(f"{field} must be an object")
    return value


def _require_list(case: Mapping[str, Any], field: str) -> list[Any]:
    value = case.get(field, [])
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError(f"case.{field} must be a list")
    return value


def _require_string(mapping: Mapping[str, Any], field: str, where: str) -> str:
    value = mapping.get(field)
    if not isinstance(value, str) or not value:
        raise ValueError(f"{where}.{field} must be a non-empty string")
    return value


def _reference(resource_type: str, resource_id: str) -> dict[str, Any]:
    return {"reference": f"urn:uuid:{_uuid_for_resource(resource_type, resource_id)}"}


def has_clinician_approval(
    case: Mapping[str, Any], prescription: Mapping[str, Any]
) -> bool:
    """True only with a matching `approve_instruction` audit event for this prescription."""
    for event in _require_list(case, "auditEvents"):
        if not isinstance(event, Mapping):
            continue
        if (
            event.get("action") == "approve_instruction"
            and event.get("actorType") == "clinician"
            and event.get("actorId") == prescription.get("clinicianId")
            and event.get("atISO") == prescription.get("approvedAtISO")
            and event.get("caseId") == case.get("id")
        ):
            return True
    return False


def _observation_for(case: Mapping[str, Any], fact: Mapping[str, Any], index: int) -> dict[str, Any]:
    where = f"case.facts[{index}]"
    fact_id = _require_string(fact, "id", where)
    key = _require_string(fact, "key", where)
    value = fact.get("value")
    if not isinstance(value, str):
        raise ValueError(f"{where}.value must be a string")
    clinician_value = fact.get("clinicianValue")
    if clinician_value is not None and not isinstance(clinician_value, str):
        raise ValueError(f"{where}.clinicianValue must be a string")
    review_status = fact.get("reviewStatus", "drafted")
    reviewed = review_status in ("confirmed", "edited")
    observation: dict[str, Any] = {
        "resourceType": "Observation",
        "id": f"observation-{fact_id}",
        "status": "final" if reviewed else "preliminary",
        "code": {
            "coding": [{"system": "urn:sancho:reported-fact", "code": fact_id, "display": key}],
            "text": key,
        },
        "subject": _reference("Patient", str(case["id"])),
        "effectiveDateTime": case["createdAtISO"],
        "valueString": clinician_value if clinician_value is not None else value,
    }
    original_text = fact.get("originalText")
    if original_text is not None:
        # R4 Annotation.text has no language element and an undeclared custom
        # extension here is rejected by strict validators; the evidence
        # language is carried by the DocumentReference attachment instead.
        observation["note"] = [{"text": original_text}]
    return observation


def _document_reference_for(case: Mapping[str, Any]) -> dict[str, Any] | None:
    original = case.get("transcriptOriginal")
    english = case.get("transcriptEnglish")
    if original is None and english is None:
        return None
    for field, value in (("transcriptOriginal", original), ("transcriptEnglish", english)):
        if value is not None and not isinstance(value, str):
            raise ValueError(f"case.{field} must be a string")
    languages = case.get("languagesSpoken") or []
    if not isinstance(languages, list) or any(not isinstance(item, str) for item in languages):
        raise ValueError("case.languagesSpoken must be a list of strings")
    original_language = (
        case.get("languageDetected") or (languages[0] if languages else None) or "und"
    )
    content: list[dict[str, Any]] = []
    if original is not None:
        content.append(
            {
                "attachment": {
                    "contentType": "text/plain; charset=utf-8",
                    "language": original_language,
                    "data": base64.b64encode(original.encode("utf-8")).decode("ascii"),
                    "title": "Original-language evidence",
                }
            }
        )
    if english is not None:
        content.append(
            {
                "attachment": {
                    "contentType": "text/plain; charset=utf-8",
                    "language": "en",
                    "data": base64.b64encode(english.encode("utf-8")).decode("ascii"),
                    "title": "English translation",
                }
            }
        )
    return {
        "resourceType": "DocumentReference",
        "id": f"document-{case['id']}",
        "status": "current",
        "subject": _reference("Patient", str(case["id"])),
        "date": case["createdAtISO"],
        "type": {"text": "Intake evidence and English translation"},
        "content": content,
    }


def _medication_request_for(
    case: Mapping[str, Any], prescription: Mapping[str, Any], index: int
) -> dict[str, Any]:
    where = f"case.prescriptions[{index}]"
    prescription_id = _require_string(prescription, "id", where)
    clinician_id = _require_string(prescription, "clinicianId", where)
    approved_at = _require_string(prescription, "approvedAtISO", where)
    medicine_name = _require_string(prescription, "medicineName", where)
    strength = _require_string(prescription, "strength", where)
    instruction_text = _require_string(prescription, "instructionText", where)
    schedule = _require_mapping(prescription.get("schedule"), f"{where}.schedule")
    times = schedule.get("timesOfDay")
    if (
        not isinstance(times, list)
        or not times
        or any(not isinstance(item, str) or not item for item in times)
    ):
        raise ValueError(f"{where}.schedule.timesOfDay must be a non-empty list of strings")
    dosage: dict[str, Any] = {"patientInstruction": instruction_text}
    duration_days = schedule.get("durationDays")
    if duration_days is not None:
        if not isinstance(duration_days, int) or isinstance(duration_days, bool):
            raise ValueError(f"{where}.schedule.durationDays must be an integer")
        dosage["timing"] = {
            "repeat": {
                "boundsDuration": {
                    "value": duration_days,
                    "unit": "d",
                    "system": UCUM,
                    "code": "d",
                }
            }
        }
    return {
        "resourceType": "MedicationRequest",
        "id": f"medication-{prescription_id}",
        "status": "active",
        "intent": "order",
        "subject": _reference("Patient", str(case["id"])),
        "authoredOn": approved_at,
        "requester": {"display": clinician_id},
        "medicationCodeableConcept": {"text": f"{medicine_name} {strength}"},
        "dosageInstruction": [dosage],
        "note": [{"text": f"Approved schedule: {', '.join(times)}"}],
    }


def build_fhir_r4_bundle(case: Mapping[str, Any]) -> dict[str, Any]:
    """Build one FHIR R4 document Bundle from a case record mapping.

    Raises ValueError naming the malformed field; no partial bundle is returned.
    Prescriptions without a matching clinician approval audit event are excluded.
    """
    _require_mapping(case, "case")
    case_id = _require_string(case, "id", "case")
    created_at = _require_string(case, "createdAtISO", "case")
    record: dict[str, Any] = dict(case)
    record["id"] = case_id
    record["createdAtISO"] = created_at

    patient = {
        "resourceType": "Patient",
        "id": case_id,
        "identifier": [{"system": "urn:sancho:pseudonymous-case", "value": case_id}],
    }
    observations = [
        _observation_for(record, _require_mapping(fact, f"case.facts[{index}]"), index)
        for index, fact in enumerate(_require_list(record, "facts"))
    ]
    document = _document_reference_for(record)
    medications: list[dict[str, Any]] = []
    for index, prescription in enumerate(_require_list(record, "prescriptions")):
        candidate = _require_mapping(prescription, f"case.prescriptions[{index}]")
        if has_clinician_approval(record, candidate):
            medications.append(_medication_request_for(record, candidate, index))
    evidence = [*observations, *([document] if document is not None else [])]
    composition: dict[str, Any] = {
        "resourceType": "Composition",
        "id": f"composition-{case_id}",
        "status": "final",
        "type": {"text": "AI-drafted intake brief for clinician review"},
        "subject": _reference("Patient", case_id),
        "date": created_at,
        "author": [{"display": "Sancho"}],
        "title": "AI-drafted intake brief for clinician review",
        "section": [
            {
                "title": "Original-language evidence and English translation",
                "code": {"text": "Intake evidence"},
                "entry": [
                    _reference(str(resource["resourceType"]), str(resource["id"]))
                    for resource in evidence
                ],
            }
        ],
    }
    if medications:
        composition["section"].append(
            {
                "title": "Clinician-approved medication instructions",
                "code": {"text": "Approved medication instructions"},
                "entry": [
                    _reference(str(resource["resourceType"]), str(resource["id"]))
                    for resource in medications
                ],
            }
        )
    targets = [*evidence, *medications]
    provenance_steps = _require_list(record, "provenance")
    if not provenance_steps:
        agents: list[dict[str, Any]] = [
            {"type": _provenance_agent_type("assembler"), "who": {"display": "Sancho"}}
        ]
    else:
        agents = []
        for index, step in enumerate(provenance_steps):
            where = f"case.provenance[{index}]"
            entry = _require_mapping(step, where)
            stage = _require_string(entry, "stage", where)
            provider = _require_string(entry, "provider", where)
            model = _require_string(entry, "model", where)
            agents.append(
                {"type": _provenance_agent_type(stage), "who": {"display": f"{provider} {model}"}}
            )
    provenance = {
        "resourceType": "Provenance",
        "id": f"provenance-{case_id}",
        "recorded": created_at,
        "target": [
            _reference(str(resource["resourceType"]), str(resource["id"]))
            for resource in targets
        ],
        "agent": agents,
        "entity": [
            {
                "role": (
                    "source"
                    if resource["resourceType"] == "MedicationRequest"
                    else "derivation"
                ),
                "what": _reference(str(resource["resourceType"]), str(resource["id"])),
            }
            for resource in targets
        ],
    }
    resources = [composition, patient, *evidence, *medications, provenance]
    # No `total`: R4 invariant bdl-1 allows it only on search/history bundles.
    return {
        "resourceType": "Bundle",
        "type": "document",
        "identifier": {"system": "urn:sancho:case-bundle", "value": case_id},
        "timestamp": created_at,
        "entry": [
            {
                "fullUrl": (
                    "urn:uuid:"
                    f"{_uuid_for_resource(str(resource['resourceType']), str(resource['id']))}"
                ),
                "resource": resource,
            }
            for resource in resources
        ],
    }


def _is_record(value: Any) -> bool:
    return isinstance(value, Mapping)


def _has_reference(value: Any) -> bool:
    return _is_record(value) and isinstance(value.get("reference"), str) and bool(value["reference"])


def validate_fhir_r4_bundle(bundle: Any) -> list[dict[str, str]]:
    """Structural FHIR R4 checks mirroring `validateFhirR4Bundle` in fhir.ts."""
    problems: list[dict[str, str]] = []

    def add(path: str, message: str) -> None:
        problems.append({"path": path, "message": message})

    if not _is_record(bundle):
        return [{"path": "bundle", "message": "not an object"}]
    if bundle.get("resourceType") != "Bundle":
        add("resourceType", "must be Bundle")
    if bundle.get("type") != "document":
        add("type", "must be document")
    entries = bundle.get("entry")
    if not isinstance(entries, list) or not entries:
        add("entry", "a document bundle needs at least one entry")
        return problems
    resources: list[Mapping[str, Any] | None] = [
        entry.get("resource") if _is_record(entry) else None for entry in entries
    ]
    resources = [resource if _is_record(resource) else None for resource in resources]
    for index, resource in enumerate(resources):
        if resource is None:
            add(f"entry[{index}].resource", "missing resource")
        elif not isinstance(resource.get("resourceType"), str) or not resource.get("resourceType"):
            add(f"entry[{index}].resource.resourceType", "missing resourceType")
    for index, entry in enumerate(entries):
        full_url = entry.get("fullUrl") if _is_record(entry) else None
        if (
            isinstance(full_url, str)
            and full_url.startswith("urn:uuid:")
            and not _URN_UUID_FULL_URL.match(full_url)
        ):
            add(f"entry[{index}].fullUrl", "urn:uuid fullUrl must be a valid lowercase UUID")
    first = resources[0] if resources else None
    if first is not None and first.get("resourceType") != "Composition":
        add("entry[0].resource", "a document bundle starts with a Composition")
    for index, resource in enumerate(resources):
        if resource is None:
            continue
        path = f"entry[{index}].resource"
        resource_type = resource.get("resourceType")
        if resource_type == "Composition":
            if resource.get("status") not in _COMPOSITION_STATUSES:
                add(f"{path}.status", "must be a Composition status")
            if not _is_record(resource.get("type")):
                add(f"{path}.type", "missing")
            if not _has_reference(resource.get("subject")):
                add(f"{path}.subject", "missing subject reference")
            if not isinstance(resource.get("date"), str):
                add(f"{path}.date", "missing")
            if not isinstance(resource.get("title"), str):
                add(f"{path}.title", "missing")
        elif resource_type == "Observation":
            if not isinstance(resource.get("status"), str):
                add(f"{path}.status", "missing")
            if not _is_record(resource.get("code")):
                add(f"{path}.code", "missing")
            if not _has_reference(resource.get("subject")):
                add(f"{path}.subject", "missing subject reference")
            notes = resource.get("note")
            if isinstance(notes, list):
                for note_index, note in enumerate(notes):
                    if _is_record(note) and note.get("extension") is not None:
                        add(
                            f"{path}.note[{note_index}].extension",
                            "extensions must be defined in a loaded IG",
                        )
        elif resource_type == "DocumentReference":
            content = resource.get("content")
            if not isinstance(content, list) or not content:
                add(f"{path}.content", "missing content")
            else:
                for content_index, item in enumerate(content):
                    attachment = item.get("attachment") if _is_record(item) else None
                    if not _is_record(attachment):
                        add(
                            f"{path}.content[{content_index}].attachment",
                            "missing (R4 content wraps an Attachment)",
                        )
                    elif not isinstance(attachment.get("contentType"), str):
                        add(
                            f"{path}.content[{content_index}].attachment.contentType",
                            "missing",
                        )
        elif resource_type == "Provenance":
            if not isinstance(resource.get("recorded"), str):
                add(f"{path}.recorded", "missing (R4 element is 'recorded')")
            if resource.get("recordedAt") is not None:
                add(f"{path}.recordedAt", "not a FHIR R4 element")
            if not isinstance(resource.get("target"), list) or not resource.get("target"):
                add(f"{path}.target", "missing")
            if not isinstance(resource.get("agent"), list) or not resource.get("agent"):
                add(f"{path}.agent", "missing")
            entities = resource.get("entity")
            if isinstance(entities, list):
                for entity_index, entity in enumerate(entities):
                    if not _is_record(entity):
                        add(f"{path}.entity[{entity_index}]", "missing")
                        continue
                    role = entity.get("role")
                    if not isinstance(role, str) or role not in _PROVENANCE_ENTITY_ROLES:
                        add(
                            f"{path}.entity[{entity_index}].role",
                            "must be a provenance-entity-role code",
                        )
                    if not _has_reference(entity.get("what")):
                        add(
                            f"{path}.entity[{entity_index}].what",
                            "must be a single Reference",
                        )
        elif resource_type == "MedicationRequest":
            if not isinstance(resource.get("status"), str):
                add(f"{path}.status", "missing")
            if not isinstance(resource.get("intent"), str):
                add(f"{path}.intent", "missing")
            if not _is_record(resource.get("medicationCodeableConcept")) and not _has_reference(
                resource.get("medicationReference")
            ):
                add(f"{path}.medication[x]", "missing medication")
            if not _has_reference(resource.get("subject")):
                add(f"{path}.subject", "missing subject reference")
    if bundle.get("total") is not None:
        if bundle.get("type") == "document":
            add("total", "total only when a search or history (bdl-1)")
        elif (
            isinstance(bundle.get("total"), int)
            and not isinstance(bundle.get("total"), bool)
            and bundle.get("total") != len(resources)
        ):
            add("total", "does not match the entry count")
    return problems
