"""Arniko redaction parity: the Python twin must match the TypeScript corpus."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import redact  # noqa: E402

CORPUS = (
    Path(__file__).resolve().parents[3]
    / "packages"
    / "governance"
    / "fixtures"
    / "redaction-parity.json"
)


def load_corpus() -> dict:
    if not CORPUS.exists():
        pytest.skip("redaction parity corpus has not been generated yet")
    return json.loads(CORPUS.read_text(encoding="utf-8"))


def test_corpus_shape_and_draft_status() -> None:
    corpus = load_corpus()
    assert corpus["schemaVersion"] == 1
    assert len(corpus["cases"]) >= 8
    assert all(case["expected"]["packReview"] == "machine_draft" for case in corpus["cases"])


def test_python_redaction_matches_the_typescript_corpus() -> None:
    corpus = load_corpus()
    mismatches = []
    for case in corpus["cases"]:
        got = redact.redact_text(case["text"]).to_dict()
        if got != case["expected"]:
            mismatches.append((case["id"], case["expected"], got))
    assert mismatches == [], mismatches


def test_rule_ids_are_stable() -> None:
    assert redact.redaction_rule_ids() == ("aadhaar", "pan", "phone", "email")
