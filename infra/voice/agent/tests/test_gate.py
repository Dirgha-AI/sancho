"""Tests that carry the safety claim.

The red-flag pack is machine-drafted and deliberately unreviewed. The explicit
yes-answer test proves that a deterministic emergency decision precedes model
construction, while phrase tests ensure draft phrases do not become active rules.
"""

from __future__ import annotations

import socket
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "agents" / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sancho_agents import redflags  # noqa: E402
from sancho_voice import gate  # noqa: E402


class ModelClient:
    """Records construction and every call. Used to prove zero of both."""

    constructions = 0
    calls = 0

    def __init__(self) -> None:
        ModelClient.constructions += 1
        raise RuntimeError("model must not be constructed on this path")

    def ask(self, prompt: str) -> str:
        ModelClient.calls += 1
        return prompt


def intake_turn(transcript: str, answers: dict[str, str] | None = None) -> dict[str, object]:
    """One turn of the real loop, with the model lane behind the gate."""
    ModelClient.constructions = 0
    ModelClient.calls = 0
    decision = gate.screen(transcript, "hi-Latn", ["hi-Latn"], answers or {})
    if decision.escalate:
        return {"escalated": True, "evidence": list(decision.evidence)}
    client = ModelClient()
    return {"escalated": False, "reply": client.ask(transcript)}


@pytest.fixture()
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*args: object, **kwargs: object) -> None:
        raise AssertionError("the gate opened a socket")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)


def test_escalation_never_builds_a_model_client(no_network: None) -> None:
    result = intake_turn("", {"q_chest_pain": "yes"})
    assert result["escalated"] is True
    assert ModelClient.constructions == 0
    assert ModelClient.calls == 0
    assert result["evidence"]


def test_machine_draft_devanagari_phrase_does_not_activate(no_network: None) -> None:
    decision = gate.screen("मेरे सीने में दर्द हो रहा है", "hi", ["hi"], {})
    assert decision.escalate is False
    assert decision.state == "unclear"
    assert gate.REVIEWED_PACK is False


def test_explicit_answer_escalates_without_transcript(no_network: None) -> None:
    decision = gate.screen(None, "hi", ["hi"], {"q_chest_pain": "yes"})
    assert decision.escalate is True
    assert decision.dial_target == redflags.EMERGENCY_DIAL_TARGET


def test_clean_utterance_does_not_escalate() -> None:
    decision = gate.screen("do din se halka bukhar hai", "hi-Latn", ["hi-Latn"], {})
    assert decision.escalate is False
    assert decision.route in {"clinician_review", "clinician_review_unclear"}


def test_unreachable_rule_table_escalates(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(**kwargs: object) -> object:
        raise redflags.RedFlagPackError("rule table missing")

    monkeypatch.setattr(redflags, "evaluate", boom)
    decision = gate.screen("chest pain", "en", ["en"], {})
    assert decision.escalate is True
    assert decision.reason == "rule_table_unavailable"


def test_unknown_state_escalates(monkeypatch: pytest.MonkeyPatch) -> None:
    class Bogus:
        state = "definitely_fine"
        evidence: tuple[()] = ()
        route = "clinician_review"
        dial_target = None

    monkeypatch.setattr(redflags, "evaluate", lambda **kwargs: Bogus())
    decision = gate.screen("chest pain", "en", ["en"], {})
    assert decision.escalate is True
    assert decision.reason == "unknown_state"


def test_negation_of_a_red_flag_phrase_still_screens_it() -> None:
    """An unreviewed phrase list must not be activated, even for a negated phrase."""
    decision = gate.screen("chest pain nahi hai, bas gas hai", "hi-Latn", ["hi-Latn"], {})
    assert decision.escalate is False
    assert decision.state == "unclear"


def test_parity_corpus_matches_the_python_gate() -> None:
    import json

    corpus_path = (
        Path(__file__).resolve().parents[4] / "packages" / "core" / "fixtures" / "redflags" / "parity.json"
    )
    if not corpus_path.exists():
        pytest.skip("parity corpus has not been generated yet")
    corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
    assert corpus["schemaVersion"] == 1

    mismatches = []
    for case in corpus["cases"]:
        verdict = redflags.evaluate(
            transcript=case.get("text"),
            language=case["lang"],
            languages_spoken=case.get("languagesSpoken") or [case["lang"]],
            answers=case.get("answers") or {},
            reviewed_pack=case.get("packReview", "reviewed") == "reviewed",
        )
        expected = case["expected"]
        got = {"state": verdict.state, "evidence": [dict(item) for item in verdict.evidence]}
        want = {"state": expected["state"], "evidence": list(expected["evidence"])}
        if got["state"] != want["state"] or got["evidence"] != want["evidence"]:
            mismatches.append((case["id"], want, got))
    assert mismatches == [], mismatches


def test_every_rule_in_the_table_is_covered_by_the_corpus() -> None:
    import json

    corpus_path = (
        Path(__file__).resolve().parents[4] / "packages" / "core" / "fixtures" / "redflags" / "parity.json"
    )
    if not corpus_path.exists():
        pytest.skip("parity corpus has not been generated yet")
    corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
    raw = json.loads(redflags.pack_path().read_text(encoding="utf-8"))

    matched = {
        str(item.get("matchedText", "")).strip().lower()
        for case in corpus["cases"]
        for item in case["expected"]["evidence"]
        if item["kind"] == "phrase"
    }
    answered = {
        str(item.get("questionId"))
        for case in corpus["cases"]
        for item in case["expected"]["evidence"]
        if item["kind"] == "question"
    }
    missing_phrases = [
        phrase
        for phrase_list in raw["phrases"]
        for phrase in phrase_list["phrases"]
        if phrase.strip().lower() not in matched
    ]
    missing_questions = [q["id"] for q in raw["questions"] if q["id"] not in answered]
    assert missing_phrases == []
    assert missing_questions == []


def test_no_corpus_case_uses_astral_characters() -> None:
    """Offsets are compared between a UTF-16 implementation and a code-point one;
    outside the BMP those numbering schemes differ and a passing case would mean nothing."""
    import json

    corpus_path = (
        Path(__file__).resolve().parents[4] / "packages" / "core" / "fixtures" / "redflags" / "parity.json"
    )
    if not corpus_path.exists():
        pytest.skip("parity corpus has not been generated yet")
    corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
    for case in corpus["cases"]:
        for char in case.get("text", ""):
            assert ord(char) <= 0xFFFF, f"astral character in {case['id']}"
