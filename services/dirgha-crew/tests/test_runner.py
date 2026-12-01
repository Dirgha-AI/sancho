"""The offline runner: the governed flow with no model."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import policy  # noqa: E402
from dirgha_crew.runner import ProposedAction, run_offline  # noqa: E402


def test_runner_redacts_and_drafts_without_a_model() -> None:
    run = run_offline(
        "patient 9876543210 reports fever; Aadhaar 1234 5678 9012 on file",
        spans=[{"questionId": "q_breathing", "answer": "no", "startOffset": 0, "endOffset": 3}],
    )
    assert "[PHONE]" in run.redacted["redacted"]
    assert "[AADHAAR]" in run.redacted["redacted"]
    assert run.brief["label"] == "AI-drafted"
    assert run.allowed == ()
    assert run.refused == ()


def test_runner_refuses_a_clinical_action_without_an_approval() -> None:
    run = run_offline(
        "routine follow-up",
        actions=[ProposedAction("create_reminder", {"patientRef": "case-1"})],
    )
    assert len(run.refused) == 1
    assert run.refused[0]["verdict"] == policy.REQUIRE_ED25519_APPROVAL
    assert run.allowed == ()


def test_runner_allows_a_read_only_action() -> None:
    run = run_offline("routine follow-up", actions=[ProposedAction("read_case", {"id": "case-1"})])
    assert run.allowed == ({"tool": "read_case", "verdict": policy.ALLOW, "reason": "read_only"},)
    assert run.refused == ()
