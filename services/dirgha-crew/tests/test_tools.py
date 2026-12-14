"""The governed tool boundary: nothing runs unless the gate allows it."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import policy, tools  # noqa: E402


def test_read_only_tools_run() -> None:
    # PR1 wiring: with no server guard context the fail-closed default tightens a
    # draft tool to clinician_review, so it runs annotated (see test_guardrail_wiring).
    result = tools.call_tool("read_case", {"id": "case-1"})
    assert result["caseRef"] == "case-1"
    assert result["_guard"] == "clinician_review"
    assert tools.call_tool("lokahi_screen", {"text": "chest pain"})["screened"] is True


def test_redaction_tool_is_allowed_and_reports_draft_status() -> None:
    result = tools.call_tool("arniko_redact", {"text": "call 9876543210"})
    assert result["redacted"] == "call [PHONE]"
    assert result["packReview"] == "machine_draft"


def test_prohibited_action_is_refused_not_run() -> None:
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool("prescribe_dose", {"text": "5mg"})
    assert caught.value.decision.verdict == policy.DENY
    assert caught.value.decision.reason == "rule14_prohibited"


def test_unknown_tool_is_refused() -> None:
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool("wire_transfer", {"amount": 1})
    assert caught.value.decision.reason == "unknown_tool"


def test_clinical_action_needs_a_clinician_approval() -> None:
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool("create_reminder", {"patientRef": "case-1"})
    assert caught.value.decision.verdict == policy.REQUIRE_ED25519_APPROVAL


def test_brief_is_labelled_a_draft_and_flags_unclear_fields() -> None:
    result = tools.call_tool(
        "dirgha_brief",
        {"spans": [{"questionId": "q_breathing", "answer": "missing", "startOffset": 0, "endOffset": 5}]},
    )
    assert result["label"] == "AI-drafted"
    assert result["unclear"] == ["q_breathing"]
    assert result["evidence"] == [{"startOffset": 0, "endOffset": 5}]


def test_read_transcript_validates_spans_against_the_transcript() -> None:
    result = tools.call_tool(
        "read_transcript",
        {
            "caseId": "case-1",
            "transcript": "patient reports fever today",
            "spans": [
                {"questionId": "q_symptom", "answer": "fever", "startOffset": 16, "endOffset": 21, "text": "fever"},
                {"questionId": "q_quoted_wrong", "answer": "fever", "startOffset": 16, "endOffset": 21, "text": "cough"},
                {"questionId": "q_missing", "answer": "missing", "startOffset": 0, "endOffset": 7},
                {"questionId": "q_range", "answer": "fever", "startOffset": 20, "endOffset": 99},
            ],
        },
    )
    assert [span["questionId"] for span in result["spans"]] == ["q_symptom"]
    assert result["spans"][0]["text"] == "fever"
    assert result["unclear"] == ["q_quoted_wrong", "q_missing", "q_range"]


def test_read_transcript_invents_nothing_when_no_transcript_is_supplied() -> None:
    result = tools.call_tool("read_transcript", {"caseId": "case-1"})
    # PR1 wiring: handler fields unchanged; the default-context annotation is added.
    assert {k: v for k, v in result.items() if not k.startswith("_guard")} == {
        "caseRef": "case-1",
        "transcriptOriginal": "",
        "transcriptEnglish": "",
        "spans": [],
        "evidence": [],
        "unclear": [],
    }
    assert result["_guard"] == "clinician_review"


def test_screen_tool_runs_the_deterministic_screen() -> None:
    result = tools.call_tool(
        "lokahi_screen",
        {"text": "routine follow-up", "answers": {"q_chest_pain": "yes"}},
    )
    assert result["screened"] is True
    assert result["state"] == "triggered"
    assert result["routing"] == "emergency"
    assert result["dialTarget"] == "tel:112"


def _synthetic_case() -> dict:
    return {
        "id": "11111111-1111-4111-8111-111111111111",
        "createdAtISO": "2026-11-18T10:00:00.000Z",
        "languageDetected": "en",
        "languagesSpoken": ["en"],
        "facts": [
            {
                "id": "22222222-2222-4222-8222-222222222222",
                "key": "symptom",
                "value": "fever",
                "language": "en",
                "reviewStatus": "drafted",
            }
        ],
        "transcriptEnglish": "patient reports fever",
        "prescriptions": [],
        "provenance": [],
        "auditEvents": [],
    }


def test_fhir_export_builds_a_real_document_bundle() -> None:
    bundle = tools.call_tool("fhir_export", {"case": _synthetic_case()})
    assert bundle["resourceType"] == "Bundle"
    assert bundle["type"] == "document"
    assert bundle["entry"][0]["resource"]["resourceType"] == "Composition"
    assert "total" not in bundle
    assert len(bundle["entry"]) == 5


def test_fhir_export_without_a_case_refuses_rather_than_fabricating() -> None:
    with pytest.raises(ValueError, match="case record"):
        tools.call_tool("fhir_export", {})


def test_fhir_export_never_emits_an_unapproved_medication_request() -> None:
    case = _synthetic_case()
    case["prescriptions"] = [
        {
            "id": "33333333-3333-4333-8333-333333333333",
            "clinicianId": "synthetic-clinician",
            "approvedAtISO": "2026-11-18T10:05:00.000Z",
            "medicineName": "Synthetic Medicine",
            "strength": "10 mg",
            "instructionText": "Take one tablet each morning.",
            "schedule": {"timesOfDay": ["08:00"], "durationDays": 7},
        }
    ]
    bundle = tools.call_tool("fhir_export", {"case": case})
    assert [e["resource"]["resourceType"] for e in bundle["entry"]] == [
        "Composition",
        "Patient",
        "Observation",
        "DocumentReference",
        "Provenance",
    ]
