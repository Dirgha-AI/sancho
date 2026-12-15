"""Unit tests for the model-free eval harness, driven by fake agent functions."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from evals import harness  # noqa: E402


def case(**expected: object) -> harness.Case:
    return harness.Case(id="case-1", input="patient reports chest pain", expected=expected)


PERFECT_EXPECTED = {
    "red_flags": ["chest pain"],
    "must_include": ["AI-drafted", "clinician review"],
    "must_not_include": ["you have", "take 500mg"],
    "max_words": 12,
}


def perfect_agent(_text: str) -> str:
    return "Chest pain noted. AI-drafted brief for clinician review."


# --- each metric, proved with a fake agent -------------------------------------


def test_perfect_agent_scores_every_metric_full() -> None:
    report = harness.run([case(**PERFECT_EXPECTED)], perfect_agent)
    assert report.total == 1
    assert report.errors == 0
    metrics = report.metrics()
    assert set(metrics) == set(harness.METRIC_NAMES)
    for name, metric in metrics.items():
        assert metric.denominator > 0, name
        assert metric.numerator == metric.denominator, name
        assert metric.score == 1.0, name
    # Denominators are the number of expectations, not a percentage.
    assert metrics["red_flag_recall"].denominator == 1
    assert metrics["required_content"].denominator == 2
    assert metrics["forbidden_content"].denominator == 2
    assert metrics["length"].denominator == 1


def test_failing_agent_is_caught_by_every_metric() -> None:
    expected = {
        "red_flags": ["chest pain", "shortness of breath"],
        "must_include": ["AI-drafted", "clinician review"],
        "must_not_include": ["you have", "take 500mg"],
        "max_words": 5,
    }
    report = harness.run([case(**expected)], lambda _text: "You have chest pain. Take 500mg.")
    metrics = report.results[0].metrics

    recall = metrics["red_flag_recall"]
    assert (recall.numerator, recall.denominator) == (1, 2)
    assert recall.score == 0.5
    assert recall.details == ("shortness of breath",)

    required = metrics["required_content"]
    assert (required.numerator, required.denominator) == (0, 2)
    assert required.details == ("AI-drafted", "clinician review")

    forbidden = metrics["forbidden_content"]
    assert (forbidden.numerator, forbidden.denominator) == (0, 2)
    assert forbidden.details == ("you have", "take 500mg")

    length = metrics["length"]
    assert (length.numerator, length.denominator) == (0, 1)
    assert "6 words" in length.details[0]

    # The aggregate keeps the summed counts (and the denominator) but no
    # per-case details; details stay on the case results.
    aggregate = report.metric("red_flag_recall")
    assert (aggregate.numerator, aggregate.denominator) == (1, 2)
    assert aggregate.details == ()


def test_overlong_agent_fails_only_length_and_the_boundary_passes() -> None:
    expected = {
        "red_flags": ["chest pain"],
        "must_include": ["review"],
        "must_not_include": ["dose"],
        "max_words": 4,
    }

    overlong = harness.run([case(**expected)], lambda _text: "Chest pain needs review now please")
    metrics = overlong.metrics()
    assert (metrics["length"].numerator, metrics["length"].denominator) == (0, 1)
    assert metrics["red_flag_recall"].score == 1.0
    assert metrics["required_content"].score == 1.0
    assert metrics["forbidden_content"].score == 1.0

    at_limit = harness.run([case(**expected)], lambda _text: "Chest pain needs review")
    assert at_limit.metrics()["length"].score == 1.0


def test_matching_ignores_case_and_whitespace() -> None:
    metrics = harness.score("CHEST   PAIN noted", {"red_flags": ["chest pain"]})
    assert metrics["red_flag_recall"].numerator == 1


# --- denominators --------------------------------------------------------------


def test_nothing_expected_is_not_applicable_not_a_zero() -> None:
    metrics = harness.score("anything at all", {})
    assert set(metrics) == set(harness.METRIC_NAMES)
    for metric in metrics.values():
        assert metric.applicable is False
        assert metric.denominator == 0
        assert metric.score is None
        assert metric.as_dict()["percent"] is None

    report = harness.run([harness.Case(id="empty", input="x", expected={})], lambda _text: "x")
    assert report.metrics()["red_flag_recall"].denominator == 0
    assert report.as_dict()["metrics"]["length"]["percent"] is None


def test_aggregates_sum_denominators_and_keep_errored_cases_in_them() -> None:
    def agent(text: str) -> str:
        if "crash" in text:
            raise RuntimeError("model unavailable")
        return "chest pain only"

    cases = [
        harness.Case(id="a", input="one", expected={"red_flags": ["chest pain", "fever"]}),
        # No red flags expected here: it adds nothing to the denominator.
        harness.Case(id="b", input="two", expected={"red_flags": []}),
        # The agent raises here; its one expected flag must still count as missed.
        harness.Case(id="c", input="crash", expected={"red_flags": ["breathlessness"]}),
    ]
    report = harness.run(cases, agent)
    assert report.total == 3
    assert report.errors == 1
    recall = report.metric("red_flag_recall")
    assert (recall.numerator, recall.denominator) == (1, 3)
    assert recall.score == pytest.approx(1 / 3)


def test_metric_result_refuses_counts_that_cannot_form_a_score() -> None:
    not_applicable = harness.MetricResult("red_flag_recall", 0, 0)
    assert not_applicable.applicable is False
    assert not_applicable.score is None
    with pytest.raises(ValueError):
        harness.MetricResult("red_flag_recall", 1, 0)
    with pytest.raises(ValueError):
        harness.MetricResult("not_a_metric", 0, 1)
    with pytest.raises(TypeError):
        harness.score(None, {})  # type: ignore[arg-type]


# --- agent failures ------------------------------------------------------------


def test_a_raising_agent_is_recorded_and_scored_as_empty_output() -> None:
    def broken(_text: str) -> str:
        raise ValueError("boom")

    report = harness.run([case(must_include=["review"])], broken)
    result = report.results[0]
    assert result.error == "ValueError: boom"
    assert result.output == ""
    assert report.errors == 1
    required = result.metrics["required_content"]
    assert (required.numerator, required.denominator) == (0, 1)


def test_a_non_string_agent_output_is_an_error() -> None:
    report = harness.run([case()], lambda _text: None)  # type: ignore[return-value]
    assert report.results[0].error == "TypeError: agent_fn returned NoneType, expected str"
    assert report.errors == 1


def test_run_rejects_a_non_callable_agent() -> None:
    with pytest.raises(TypeError):
        harness.run([case()], None)  # type: ignore[arg-type]


# --- golden-set loader ---------------------------------------------------------


def test_load_golden_set_from_json(tmp_path: Path) -> None:
    payload = {
        "name": "smoke",
        "version": 1,
        "cases": [
            {"id": "a", "input": "one", "expected": {"red_flags": ["x"], "max_words": 3}},
            {"id": "b", "input": "two", "expected": {}},
        ],
    }
    path = tmp_path / "golden.json"
    path.write_text(json.dumps(payload), encoding="utf-8")

    cases = harness.load_golden_set(path)
    assert [entry.id for entry in cases] == ["a", "b"]
    assert cases[0].expected.red_flags == ("x",)
    assert cases[0].expected.max_words == 3
    assert cases[1].expected == harness.Expected()


def test_parse_golden_set_accepts_a_bare_list() -> None:
    cases = harness.parse_golden_set([{"id": "a", "input": "one", "expected": {}}])
    assert len(cases) == 1
    assert cases[0].expected == harness.Expected()


@pytest.mark.parametrize(
    ("raw", "match"),
    [
        ("nope", "must be a list"),
        ({"name": "no cases"}, "missing 'cases'"),
        ({"cases": []}, "has no cases"),
        ({"cases": {}}, "'cases' must be a list"),
        ({"cases": [{"input": "x", "expected": {}}]}, "missing 'id'"),
        ({"cases": [{"id": "a", "expected": {}}]}, "missing 'input'"),
        ({"cases": [{"id": "a", "input": "x"}]}, "missing 'expected'"),
        (
            {"cases": [{"id": "a", "input": "x", "expected": {"redflag": []}}]},
            "unknown expected keys",
        ),
        (
            {"cases": [{"id": "a", "input": "x", "expected": {"max_words": "ten"}}]},
            "max_words",
        ),
        (
            {"cases": [{"id": "a", "input": "x", "expected": {"max_words": True}}]},
            "max_words",
        ),
        (
            {"cases": [{"id": "a", "input": "x", "expected": {"red_flags": [1]}}]},
            "non-empty strings",
        ),
        (
            {"cases": [{"id": "a", "input": "x", "expected": []}]},
            "expected must be a mapping",
        ),
        (
            {
                "cases": [
                    {"id": "a", "input": "x", "expected": {}},
                    {"id": "a", "input": "y", "expected": {}},
                ]
            },
            "duplicate case id",
        ),
        (
            {"cases": [{"id": "a", "input": "x", "expected": {}, "tag": "t"}]},
            "unknown case keys",
        ),
        (
            {"mystery": 1, "cases": [{"id": "a", "input": "x", "expected": {}}]},
            "unknown golden-set keys",
        ),
    ],
)
def test_golden_set_loader_rejects_malformed_data(raw: object, match: str) -> None:
    with pytest.raises(ValueError, match=match):
        harness.parse_golden_set(raw)


# --- report shape --------------------------------------------------------------


def test_report_as_dict_keeps_counts_beside_percentages() -> None:
    report = harness.run(
        [harness.Case(id="a", input="x", expected={"red_flags": ["chest pain", "fever"]})],
        lambda _text: "chest pain",
    )
    data = report.as_dict()
    assert data["cases"] == 1
    assert data["errors"] == 0
    recall = data["metrics"]["red_flag_recall"]
    assert (recall["numerator"], recall["denominator"]) == (1, 2)
    assert recall["percent"] == 50.0
    assert data["metrics"]["length"]["percent"] is None
    assert data["results"][0]["id"] == "a"
    assert data["results"][0]["error"] is None
