"""FHIR R4 export: the Python builder must match the TypeScript test expectations."""

from __future__ import annotations

import base64
import copy
import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import fhir  # noqa: E402

AT = "2026-11-18T10:00:00.000Z"
ORIGINAL = "सीने में दर्द है"
ENGLISH = "There is chest pain."
CASE_ID = "11111111-1111-4111-8111-111111111111"
FACT_ID = "22222222-2222-4222-8222-222222222222"
PRESCRIPTION_ID = "33333333-3333-4333-8333-333333333333"


def prescription() -> dict:
    return {
        "id": PRESCRIPTION_ID,
        "clinicianId": "synthetic-clinician",
        "approvedAtISO": "2026-11-18T10:05:00.000Z",
        "medicineName": "Synthetic Medicine",
        "strength": "10 mg",
        "dose": "1 tablet",
        "frequency": "once a day",
        "duration": "7 days",
        "schedule": {"timesOfDay": ["08:00"], "startDate": "2026-11-18", "durationDays": 7},
        "patientLanguage": "en",
        "instructionText": "Take one tablet each morning.",
        "instructionReview": "reviewed",
        "acknowledgedUnreviewed": False,
    }


def approval_event(value: dict, at: str | None = None) -> dict:
    return {
        "id": "44444444-4444-4444-8444-444444444444",
        "atISO": at or value["approvedAtISO"],
        "actorType": "clinician",
        "actorId": value["clinicianId"],
        "action": "approve_instruction",
        "caseId": CASE_ID,
    }


def make_case() -> dict:
    return {
        "id": CASE_ID,
        "createdAtISO": AT,
        "languageDetected": "hi",
        "languagesSpoken": ["hi", "en"],
        "facts": [
            {
                "id": FACT_ID,
                "key": "symptom",
                "value": "chest pain",
                "source": "patient_audio",
                "confirmed": False,
                "language": "hi",
                "originalText": "सीने में दर्द",
                "reviewStatus": "drafted",
            }
        ],
        "transcriptOriginal": ORIGINAL,
        "transcriptEnglish": ENGLISH,
        "ocrCandidates": [
            {
                "id": "55555555-5555-4555-8555-555555555555",
                "sourcePhotoBlobId": "66666666-6666-4666-8666-666666666666",
                "text": "SYNTHETIC-UNAPPROVED-MEDICINE",
                "originalLanguage": "en",
                "confirmed": False,
            }
        ],
        "prescriptions": [],
        "provenance": [{"stage": "asr", "provider": "synthetic-provider", "model": "synthetic-model"}],
        "auditEvents": [],
    }


def resources(bundle: dict, resource_type: str) -> list[dict]:
    return [
        entry["resource"]
        for entry in bundle["entry"]
        if entry["resource"]["resourceType"] == resource_type
    ]


def test_document_bundle_structure_and_references() -> None:
    bundle = fhir.build_fhir_r4_bundle(make_case())
    assert bundle["resourceType"] == "Bundle"
    assert bundle["type"] == "document"
    assert bundle["entry"][0]["resource"]["resourceType"] == "Composition"
    assert "total" not in bundle
    assert resources(bundle, "Patient") == [
        {
            "resourceType": "Patient",
            "id": CASE_ID,
            "identifier": [{"system": "urn:sancho:pseudonymous-case", "value": CASE_ID}],
        }
    ]
    assert "telecom" not in json.dumps(resources(bundle, "Patient"))
    full_urls = {entry["fullUrl"] for entry in bundle["entry"]}
    urn_uuid = re.compile(
        r"^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
    )
    for entry in bundle["entry"]:
        assert urn_uuid.match(entry["fullUrl"]), entry["fullUrl"]
    patient_entry = next(
        entry for entry in bundle["entry"] if entry["resource"]["resourceType"] == "Patient"
    )
    assert patient_entry["fullUrl"] == f"urn:uuid:{CASE_ID}"
    composition = resources(bundle, "Composition")[0]
    for section in composition["section"]:
        for item in section["entry"]:
            assert item["reference"] in full_urls
    assert composition["subject"] == {"reference": f"urn:uuid:{CASE_ID}"}


def test_original_evidence_beside_english_translation() -> None:
    bundle = fhir.build_fhir_r4_bundle(make_case())
    document = resources(bundle, "DocumentReference")[0]
    by_title = {item["attachment"]["title"]: item["attachment"] for item in document["content"]}
    assert by_title["Original-language evidence"]["contentType"] == "text/plain; charset=utf-8"
    assert by_title["Original-language evidence"]["language"] == "hi"
    assert base64.b64decode(by_title["Original-language evidence"]["data"]).decode("utf-8") == ORIGINAL
    assert by_title["English translation"]["language"] == "en"
    assert base64.b64decode(by_title["English translation"]["data"]).decode("utf-8") == ENGLISH
    observation = resources(bundle, "Observation")[0]
    assert observation["status"] == "preliminary"
    assert observation["valueString"] == "chest pain"
    # No undeclared extension: strict validators reject custom extensions not
    # defined in a loaded IG; language rides the DocumentReference attachment.
    assert observation["note"] == [{"text": "सीने में दर्द"}]


def test_medication_request_only_for_matching_clinician_approval() -> None:
    value = prescription()
    case = make_case()
    case["prescriptions"] = [value]
    assert resources(fhir.build_fhir_r4_bundle(case), "MedicationRequest") == []

    wrong_time = copy.deepcopy(case)
    wrong_time["auditEvents"] = [approval_event(value, at="2026-11-18T11:00:00.000Z")]
    assert resources(fhir.build_fhir_r4_bundle(wrong_time), "MedicationRequest") == []

    approved = copy.deepcopy(case)
    approved["auditEvents"] = [approval_event(value)]
    bundle = fhir.build_fhir_r4_bundle(approved)
    medications = resources(bundle, "MedicationRequest")
    assert len(medications) == 1
    assert medications[0]["status"] == "active"
    assert medications[0]["intent"] == "order"
    assert medications[0]["authoredOn"] == value["approvedAtISO"]
    assert medications[0]["medicationCodeableConcept"] == {"text": "Synthetic Medicine 10 mg"}
    assert medications[0]["dosageInstruction"][0]["patientInstruction"] == "Take one tablet each morning."
    assert "SYNTHETIC-UNAPPROVED-MEDICINE" not in json.dumps(bundle, ensure_ascii=False)
    provenance = resources(bundle, "Provenance")[0]
    med_ref = {
        "reference": next(
            entry["fullUrl"]
            for entry in bundle["entry"]
            if entry["resource"]["resourceType"] == "MedicationRequest"
        )
    }
    assert {"role": "source", "what": med_ref} in provenance["entity"]


def test_provenance_records_processing_steps_and_targets() -> None:
    bundle = fhir.build_fhir_r4_bundle(make_case())
    provenance = resources(bundle, "Provenance")[0]
    assert provenance["agent"] == [
        {
            "type": {
                "coding": [
                    {
                        "system": "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
                        "code": "assembler",
                    }
                ],
                "text": "asr",
            },
            "who": {"display": "synthetic-provider synthetic-model"},
        }
    ]
    assert provenance["recorded"] == AT
    targets = {item["reference"] for item in provenance["target"]}
    full_url_of = {
        entry["resource"]["resourceType"]: entry["fullUrl"] for entry in bundle["entry"]
    }
    assert full_url_of["DocumentReference"] in targets
    assert full_url_of["Observation"] in targets
    for entity in provenance["entity"]:
        assert entity["role"] == "derivation"
        assert entity["what"]["reference"].startswith("urn:uuid:")


def test_validator_accepts_built_bundle_and_flags_structural_damage() -> None:
    bundle = fhir.build_fhir_r4_bundle(make_case())
    assert fhir.validate_fhir_r4_bundle(bundle) == []

    renamed = copy.deepcopy(bundle)
    index = next(
        i for i, entry in enumerate(renamed["entry"]) if entry["resource"]["resourceType"] == "Provenance"
    )
    resource = renamed["entry"][index]["resource"]
    resource["recordedAt"] = resource.pop("recorded")
    paths = [problem["path"] for problem in fhir.validate_fhir_r4_bundle(renamed)]
    assert f"entry[{index}].resource.recordedAt" in paths

    reordered = copy.deepcopy(bundle)
    reordered["entry"] = list(reversed(reordered["entry"]))
    assert "entry[0].resource" in [p["path"] for p in fhir.validate_fhir_r4_bundle(reordered)]

    assert fhir.validate_fhir_r4_bundle({"resourceType": "Bundle", "type": "collection", "entry": []})
    assert fhir.validate_fhir_r4_bundle(None) == [{"path": "bundle", "message": "not an object"}]

    damaged = copy.deepcopy(bundle)
    damaged["total"] = len(damaged["entry"])
    damaged["entry"][2]["fullUrl"] = "urn:uuid:observation-not-a-uuid"
    for entry in damaged["entry"]:
        resource = entry["resource"]
        if resource["resourceType"] == "DocumentReference":
            resource["content"] = [{"contentType": "text/plain", "data": "eA=="}]
        elif resource["resourceType"] == "Provenance":
            resource["entity"] = [{"role": {"coding": []}, "what": [{"reference": "urn:uuid:x"}]}]
        elif resource["resourceType"] == "Observation":
            resource["note"] = [{"text": "x", "extension": [{"url": "urn:sancho:annotation-language"}]}]
    damaged_paths = [p["path"] for p in fhir.validate_fhir_r4_bundle(damaged)]
    assert "total" in damaged_paths
    assert "entry[2].fullUrl" in damaged_paths
    doc_index = next(
        i for i, e in enumerate(damaged["entry"]) if e["resource"]["resourceType"] == "DocumentReference"
    )
    assert f"entry[{doc_index}].resource.content[0].attachment" in damaged_paths
    prov_index = next(
        i for i, e in enumerate(damaged["entry"]) if e["resource"]["resourceType"] == "Provenance"
    )
    assert f"entry[{prov_index}].resource.entity[0].role" in damaged_paths
    assert f"entry[{prov_index}].resource.entity[0].what" in damaged_paths
    obs_index = next(
        i for i, e in enumerate(damaged["entry"]) if e["resource"]["resourceType"] == "Observation"
    )
    assert f"entry[{obs_index}].resource.note[0].extension" in damaged_paths


def test_malformed_case_is_refused_without_a_partial_bundle() -> None:
    case = make_case()
    del case["id"]
    with pytest.raises(ValueError, match=r"case\.id"):
        fhir.build_fhir_r4_bundle(case)

    case = make_case()
    case["facts"] = [{"key": "symptom", "value": "x"}]
    with pytest.raises(ValueError, match=r"case\.facts\[0\]\.id"):
        fhir.build_fhir_r4_bundle(case)
