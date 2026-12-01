"""The governed tool boundary: nothing runs unless the gate allows it."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import policy, tools  # noqa: E402


def test_read_only_tools_run() -> None:
    assert tools.call_tool("read_case", {"id": "case-1"}) == {"caseRef": "case-1"}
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


def test_fhir_export_returns_an_empty_scaffold() -> None:
    assert tools.call_tool("fhir_export", {}) == {"resourceType": "Bundle", "type": "document", "entry": []}
