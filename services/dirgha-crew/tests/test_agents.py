"""The ADK agents and the Rule 14 callback, verified against the installed ADK."""

from __future__ import annotations

import sys
from types import SimpleNamespace
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import agents  # noqa: E402


def context(**state):
    return SimpleNamespace(state=dict(state))


def tool(name: str):
    return SimpleNamespace(name=name)


def test_four_agents_run_in_order_under_a_sequential_root() -> None:
    from google.adk.agents.sequential_agent import SequentialAgent

    assert [agent.name for agent in agents.AGENTS] == [
        "frontline_voice",
        "safety_supervisor",
        "privacy_redaction",
        "clinical_brief",
    ]
    assert isinstance(agents.root_agent, SequentialAgent)
    assert agents.root_agent.name == "dirgha_crew"
    assert [agent.name for agent in agents.root_agent.sub_agents] == [
        "frontline_voice",
        "safety_supervisor",
        "privacy_redaction",
        "clinical_brief",
    ]
    assert list(agents.root_agent.sub_agents) == list(agents.AGENTS)


def test_every_agent_has_the_governance_gate_registered() -> None:
    for agent in agents.AGENTS:
        assert agent.before_tool_callback is agents.governance_gate


def test_gate_allows_a_read_only_tool() -> None:
    assert agents.governance_gate(tool("read_case"), {"id": "case-1"}, context()) is None


def test_gate_refuses_a_prohibited_tool() -> None:
    result = agents.governance_gate(tool("prescribe_dose"), {"mg": 5}, context())
    assert result is not None
    assert result["refused"] is True
    assert result["reason"] == "rule14_prohibited"


def test_gate_requires_approval_for_a_clinical_action() -> None:
    result = agents.governance_gate(tool("create_reminder"), {"patientRef": "case-1"}, context())
    assert result is not None
    assert result["verdict"] == "REQUIRE_ED25519_APPROVAL"


def test_gate_reads_trust_from_state_not_from_the_model() -> None:
    # No approval in state: refused, even though the tool is a clinical action.
    refused = agents.governance_gate(tool("create_reminder"), {"patientRef": "case-1"}, context())
    assert refused is not None
    assert refused["refused"] is True
