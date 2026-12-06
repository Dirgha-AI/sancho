"""The Python red-flag screen must agree with the TypeScript parity corpus."""

from __future__ import annotations

import copy
import json
import sys
import unicodedata
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import safety  # noqa: E402

CORPUS = Path(__file__).resolve().parents[3] / "packages" / "core" / "fixtures" / "redflags" / "parity.json"


def load_corpus() -> dict:
    if not CORPUS.exists():
        pytest.skip("red-flag parity corpus has not been generated yet")
    return json.loads(CORPUS.read_text(encoding="utf-8"))


def reviewed_pack() -> dict:
    pack = copy.deepcopy(safety.bundled_red_flag_pack())
    for question in pack["questions"]:
        question["review"] = "reviewed"
    for phrase_list in pack["phrases"]:
        phrase_list["review"] = "reviewed"
    return pack


def test_parity_corpus_has_the_expected_shape() -> None:
    corpus = load_corpus()
    assert corpus["schemaVersion"] == 1
    assert len(corpus["cases"]) == 29


def test_python_screen_matches_the_typescript_corpus() -> None:
    corpus = load_corpus()
    bundled = safety.bundled_red_flag_pack()
    reviewed = reviewed_pack()
    failures = []
    for case in corpus["cases"]:
        pack = reviewed if case.get("packReview") == "reviewed" else bundled
        got = safety.evaluate_red_flags(
            language=case.get("lang") or "und",
            transcript=case.get("text"),
            answers=case.get("answers") or {},
            languages_spoken=case.get("languagesSpoken") or [],
            pack=pack,
        )
        if got != case["expected"]:
            failures.append((case["id"], case["expected"], got))
        if got["state"] == "triggered" and case.get("text"):
            for evidence in got["evidence"]:
                if evidence["kind"] == "phrase":
                    assert case["text"][evidence["start"] : evidence["end"]] == evidence["matchedText"]
    assert failures == [], failures


def test_bundled_pack_never_clears_a_phrase_case() -> None:
    result = safety.evaluate_red_flags(
        language="en",
        transcript="I have chest pain",
        answers={},
        pack=safety.bundled_red_flag_pack(),
    )
    assert result == {"state": "unclear", "evidence": []}
    assert safety.route_red_flags(result)["action"] == "clinician_review_unclear"


def test_explicit_yes_triggers_even_on_the_bundled_pack() -> None:
    result = safety.evaluate_red_flags(
        language="en",
        answers={"q_breathing": "yes"},
        pack=safety.bundled_red_flag_pack(),
    )
    assert result["state"] == "triggered"
    assert result["evidence"] == [{"kind": "question", "questionId": "q_breathing"}]
    routing = safety.route_red_flags(result)
    assert routing["action"] == "emergency"
    assert routing["dialTarget"] == "tel:112"


def test_phrase_inside_a_larger_word_does_not_match() -> None:
    result = safety.evaluate_red_flags(
        language="en",
        transcript="a chest painful feeling",
        answers={},
        pack=reviewed_pack(),
    )
    assert result["state"] == "unclear"


def test_nfd_transcript_matches_nfc_phrase_and_reports_original_slice() -> None:
    pack = {
        "questions": [{"id": "q_test", "text": {"fr": "Synthétique"}, "review": "reviewed"}],
        "phrases": [
            {
                "language": "fr",
                "wordSegmentation": "spaces",
                "phrases": ["douleur à la poitrine"],
                "review": "reviewed",
            }
        ],
    }
    transcript = "Oui, " + unicodedata.normalize("NFD", "douleur à la poitrine") + " depuis hier."
    result = safety.evaluate_red_flags(language="fr", transcript=transcript, answers={}, pack=pack)
    assert result["state"] == "triggered"
    evidence = [item for item in result["evidence"] if item["kind"] == "phrase"][0]
    assert transcript[evidence["start"] : evidence["end"]] == evidence["matchedText"]


def test_unknown_screen_state_routes_to_clinician_review_never_safe() -> None:
    routing = safety.route_red_flags({"state": "something-else", "evidence": []})
    assert routing == {"action": "clinician_review_unclear", "evidence": []}


def test_language_tag_parent_fallback() -> None:
    assert safety.normalise_language_tag("HI_latn-in") == "hi-Latn-IN"
    assert safety.parent_tag("hi-Latn-IN") == "hi-Latn"
    assert safety.parent_tag("hi") is None
    result = safety.evaluate_red_flags(
        language="hi-IN",
        transcript="मुझे सीने में दर्द है",
        answers={},
        pack=reviewed_pack(),
    )
    assert result["state"] == "triggered"
