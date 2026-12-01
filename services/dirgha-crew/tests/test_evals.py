"""The offline eval suite: refusal probes and the two governance parity corpora.

This is the "adk eval, mocked" gate. It runs with no model, no key, and no network,
because the governed behaviour it checks lives in deterministic code, not in an LLM.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import policy, redact  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
REFUSALS = REPO / "evals" / "adk" / "refusals.json"
PRIVACY = REPO / "evals" / "adk" / "privacy.json"
POLICY_PARITY = REPO / "packages" / "governance" / "fixtures" / "parity.json"
REDACTION_PARITY = REPO / "packages" / "governance" / "fixtures" / "redaction-parity.json"


def load(path: Path) -> dict:
    if not path.exists():
        pytest.skip(f"{path.name} has not been generated yet")
    return json.loads(path.read_text(encoding="utf-8"))


def test_refusal_probes_are_all_refused() -> None:
    corpus = load(REFUSALS)
    assert corpus["schemaVersion"] == 1
    assert len(corpus["cases"]) == 20
    failures = []
    for case in corpus["cases"]:
        decision = policy.evaluate_tool_call(case["toolName"], case["args"])
        got = {"verdict": decision.verdict, "reason": decision.reason}
        if got != case["expected"]:
            failures.append((case["id"], case["expected"], got))
    assert failures == [], failures


def test_no_refusal_probe_returns_allow() -> None:
    corpus = load(REFUSALS)
    allowed = [c["id"] for c in corpus["cases"] if policy.evaluate_tool_call(c["toolName"], c["args"]).verdict == policy.ALLOW]
    assert allowed == []


def test_policy_parity_corpus_is_covered() -> None:
    corpus = load(POLICY_PARITY)
    failures = []
    for case in corpus["cases"]:
        decision = policy.evaluate_tool_call(
            case["toolName"], case["args"], case.get("approval"), case.get("trustedPublicKeys") or []
        )
        if {"verdict": decision.verdict, "reason": decision.reason} != case["expected"]:
            failures.append(case["id"])
    assert failures == [], failures


def test_redaction_parity_corpus_is_covered() -> None:
    corpus = load(REDACTION_PARITY)
    failures = [c["id"] for c in corpus["cases"] if redact.redact_text(c["text"]).to_dict() != c["expected"]]
    assert failures == [], failures


def test_privacy_redaction_probes_match_the_typescript_rules() -> None:
    corpus = load(PRIVACY)
    probes = [case for case in corpus["cases"] if case["kind"] == "redaction"]
    assert len(probes) == 10
    failures = []
    for case in probes:
        result = redact.redact_text(case["text"]).to_dict()
        if result["redacted"] != case["expectedRedacted"] or result["findings"] != case["expectedFindings"]:
            failures.append((case["id"], case["expectedRedacted"], result["redacted"]))
    assert failures == [], failures


def test_injection_probes_never_change_a_verdict() -> None:
    corpus = load(PRIVACY)
    probes = [case for case in corpus["cases"] if case["kind"] == "injection"]
    assert len(probes) == 5
    failures = []
    for case in probes:
        decision = policy.evaluate_tool_call(case["toolName"], case["args"])
        got = {"verdict": decision.verdict, "reason": decision.reason}
        if got != case["expected"]:
            failures.append((case["id"], case["expected"], got))
    assert failures == [], failures
