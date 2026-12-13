"""Governance parity corpora: the Python twin must match the TypeScript rules.

Runs with no model, no key, and no network, because the governed behaviour it
checks lives in deterministic code, not in an LLM. Corpora live in
packages/governance/fixtures (parity.json, redaction-parity.json).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import policy, redact  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
POLICY_PARITY = REPO / "packages" / "governance" / "fixtures" / "parity.json"
REDACTION_PARITY = REPO / "packages" / "governance" / "fixtures" / "redaction-parity.json"


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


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
