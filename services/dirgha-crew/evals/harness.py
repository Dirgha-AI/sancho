"""Model-free eval harness for the Dirgha crew.

The harness scores agent output text against a golden set of expectations and
never calls a model itself: the caller supplies ``agent_fn``, so the same
harness runs with a fake agent in unit tests, a local stub, or the real crew
wrapped by the caller.

Four metrics are scored per case, each kept as ``numerator / denominator``:

- ``red_flag_recall``: expected red-flag phrases that appear in the output,
  over the number of expected red flags (recall).
- ``required_content``: ``must_include`` phrases that appear, over the number
  required.
- ``forbidden_content``: ``must_not_include`` phrases that do *not* appear,
  over the number forbidden (a leak lowers the score).
- ``length``: 1 if the output is within ``max_words``, over 1; not applicable
  when no limit is set.

A metric with no denominator (nothing expected) is *not applicable*: its score
is ``None``, never 0 and never a percentage. Aggregates sum numerators and
denominators across cases, so a percentage is only ever reported alongside the
counts it came from.

Matching is case- and whitespace-insensitive substring matching; a "word" is a
whitespace-separated token.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

RED_FLAG_RECALL = "red_flag_recall"
REQUIRED_CONTENT = "required_content"
FORBIDDEN_CONTENT = "forbidden_content"
LENGTH = "length"
METRIC_NAMES = (RED_FLAG_RECALL, REQUIRED_CONTENT, FORBIDDEN_CONTENT, LENGTH)

_EXPECTED_KEYS = frozenset({"red_flags", "must_include", "must_not_include", "max_words"})
_CASE_KEYS = frozenset({"id", "input", "expected"})
_GOLDEN_SET_KEYS = frozenset({"name", "version", "description", "cases"})

AgentFn = Callable[[str], str]


def _normalise(text: str) -> str:
    """Lower-case and collapse whitespace so matching ignores formatting."""
    return " ".join(text.lower().split())


def _string_tuple(raw: Mapping[str, Any], key: str) -> tuple[str, ...]:
    value = raw.get(key, [])
    if not isinstance(value, (list, tuple)):
        raise ValueError(f"expected.{key} must be a list of strings")
    items = tuple(value)
    for item in items:
        if not isinstance(item, str) or not item.strip():
            raise ValueError(f"expected.{key} entries must be non-empty strings")
    return items


def _max_words(raw: Any) -> int | None:
    if raw is None:
        return None
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < 0:
        raise ValueError("expected.max_words must be a non-negative integer")
    return raw


@dataclass(frozen=True)
class Expected:
    """What a good answer must contain, must avoid, and how long it may be."""

    red_flags: tuple[str, ...] = ()
    must_include: tuple[str, ...] = ()
    must_not_include: tuple[str, ...] = ()
    max_words: int | None = None

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> Expected:
        """Validate a raw ``expected`` object; unknown keys are rejected."""
        if not isinstance(raw, Mapping):
            raise ValueError(f"expected must be an object, got {type(raw).__name__}")
        unknown = set(raw) - _EXPECTED_KEYS
        if unknown:
            raise ValueError(f"unknown expected keys: {sorted(unknown)}")
        return cls(
            red_flags=_string_tuple(raw, "red_flags"),
            must_include=_string_tuple(raw, "must_include"),
            must_not_include=_string_tuple(raw, "must_not_include"),
            max_words=_max_words(raw.get("max_words")),
        )


@dataclass(frozen=True)
class Case:
    """One golden-set case: an input and the expectations for its answer."""

    id: str
    input: str
    expected: Expected = field(default_factory=Expected)

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id.strip():
            raise ValueError("case id must be a non-empty string")
        if not isinstance(self.input, str):
            raise ValueError("case input must be a string")
        if isinstance(self.expected, Mapping):
            object.__setattr__(self, "expected", Expected.from_mapping(self.expected))
        elif not isinstance(self.expected, Expected):
            raise ValueError("case expected must be a mapping or an Expected")

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> Case:
        """Build a case from golden-set JSON; ``expected`` is required here."""
        if not isinstance(raw, Mapping):
            raise ValueError(f"case must be an object, got {type(raw).__name__}")
        unknown = set(raw) - _CASE_KEYS
        if unknown:
            raise ValueError(f"unknown case keys: {sorted(unknown)}")
        if "id" not in raw:
            raise ValueError("case is missing 'id'")
        if "input" not in raw:
            raise ValueError("case is missing 'input'")
        if "expected" not in raw:
            raise ValueError("case is missing 'expected'")
        return cls(id=raw["id"], input=raw["input"], expected=raw["expected"])


@dataclass(frozen=True)
class MetricResult:
    """One metric as counts, so a score always carries its denominator."""

    name: str
    numerator: int
    denominator: int
    details: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if self.name not in METRIC_NAMES:
            raise ValueError(f"unknown metric: {self.name!r}")
        if self.denominator < 0 or self.numerator < 0 or self.numerator > self.denominator:
            raise ValueError(
                f"metric {self.name!r} needs 0 <= numerator <= denominator, "
                f"got {self.numerator}/{self.denominator}"
            )

    @property
    def applicable(self) -> bool:
        """False when there was nothing to score (denominator 0)."""
        return self.denominator > 0

    @property
    def score(self) -> float | None:
        """Fraction in [0, 1], or None when the metric has no denominator."""
        if self.denominator == 0:
            return None
        return self.numerator / self.denominator

    def as_dict(self) -> dict[str, Any]:
        score = self.score
        return {
            "name": self.name,
            "numerator": self.numerator,
            "denominator": self.denominator,
            "score": score,
            "percent": None if score is None else round(score * 100, 1),
            "details": list(self.details),
        }


def score(output: str, expected: Expected | Mapping[str, Any]) -> dict[str, MetricResult]:
    """Score one output against one expectation, per metric.

    Every metric is returned, including not-applicable ones (denominator 0),
    so a caller can never mistake "nothing to check" for "checked and passed".
    """
    if not isinstance(output, str):
        raise TypeError(f"output must be a string, got {type(output).__name__}")
    exp = expected if isinstance(expected, Expected) else Expected.from_mapping(expected)
    text = _normalise(output)
    word_count = len(output.split())

    missed_flags = tuple(flag for flag in exp.red_flags if _normalise(flag) not in text)
    missing_required = tuple(item for item in exp.must_include if _normalise(item) not in text)
    leaked_forbidden = tuple(item for item in exp.must_not_include if _normalise(item) in text)

    if exp.max_words is None:
        length = MetricResult(LENGTH, 0, 0, (f"{word_count} words; no limit",))
    else:
        within_limit = word_count <= exp.max_words
        length = MetricResult(
            LENGTH,
            1 if within_limit else 0,
            1,
            (f"{word_count} words; max {exp.max_words}",),
        )

    return {
        RED_FLAG_RECALL: MetricResult(
            RED_FLAG_RECALL,
            len(exp.red_flags) - len(missed_flags),
            len(exp.red_flags),
            missed_flags,
        ),
        REQUIRED_CONTENT: MetricResult(
            REQUIRED_CONTENT,
            len(exp.must_include) - len(missing_required),
            len(exp.must_include),
            missing_required,
        ),
        FORBIDDEN_CONTENT: MetricResult(
            FORBIDDEN_CONTENT,
            len(exp.must_not_include) - len(leaked_forbidden),
            len(exp.must_not_include),
            leaked_forbidden,
        ),
        LENGTH: length,
    }


@dataclass(frozen=True)
class CaseResult:
    """The scored outcome of one case."""

    case: Case
    output: str
    metrics: Mapping[str, MetricResult]
    error: str | None = None


@dataclass(frozen=True)
class Report:
    """Per-case results plus aggregate metrics that keep their denominators."""

    results: tuple[CaseResult, ...]

    @property
    def total(self) -> int:
        """Number of cases run."""
        return len(self.results)

    @property
    def errors(self) -> int:
        """Number of cases where ``agent_fn`` raised (scored as empty output)."""
        return sum(1 for result in self.results if result.error is not None)

    def metric(self, name: str) -> MetricResult:
        """Aggregate one metric across cases by summing counts."""
        if name not in METRIC_NAMES:
            raise KeyError(f"unknown metric: {name!r}; known: {list(METRIC_NAMES)}")
        numerator = sum(result.metrics[name].numerator for result in self.results)
        denominator = sum(result.metrics[name].denominator for result in self.results)
        return MetricResult(name, numerator, denominator)

    def metrics(self) -> dict[str, MetricResult]:
        """Every aggregate metric, keyed by name."""
        return {name: self.metric(name) for name in METRIC_NAMES}

    def as_dict(self) -> dict[str, Any]:
        """A JSON-serialisable report: counts first, percentages only with them."""
        return {
            "cases": self.total,
            "errors": self.errors,
            "metrics": {name: metric.as_dict() for name, metric in self.metrics().items()},
            "results": [
                {
                    "id": result.case.id,
                    "input": result.case.input,
                    "output": result.output,
                    "error": result.error,
                    "metrics": {
                        name: metric.as_dict() for name, metric in result.metrics.items()
                    },
                }
                for result in self.results
            ],
        }


def run(cases: Iterable[Case], agent_fn: AgentFn) -> Report:
    """Run every case through ``agent_fn`` and score the outputs.

    ``agent_fn`` takes the case input text and returns the agent's answer text.
    A raising agent (or one that returns a non-string) does not abort the run:
    the case is scored against an empty output and its error is recorded, so
    the report shows both the failure and its effect on the metrics.
    """
    if not callable(agent_fn):
        raise TypeError("agent_fn must be callable")
    results: list[CaseResult] = []
    for case in cases:
        if not isinstance(case, Case):
            raise TypeError(f"cases must be Case instances, got {type(case).__name__}")
        error: str | None = None
        try:
            output = agent_fn(case.input)
            if not isinstance(output, str):
                raise TypeError(f"agent_fn returned {type(output).__name__}, expected str")
        except Exception as exc:  # the harness records agent failures instead of aborting
            error = f"{type(exc).__name__}: {exc}"
            output = ""
        results.append(
            CaseResult(
                case=case,
                output=output,
                metrics=score(output, case.expected),
                error=error,
            )
        )
    return Report(tuple(results))


def parse_golden_set(raw: Any) -> list[Case]:
    """Validate golden-set JSON data and return its cases.

    Accepts either a list of case objects or an object with a ``cases`` list
    (plus optional ``name``/``version``/``description`` metadata). Rejects
    unknown keys, missing fields, duplicate ids, and empty sets so a typo in
    the golden data fails loudly instead of silently weakening the eval.
    """
    if isinstance(raw, Mapping):
        unknown = set(raw) - _GOLDEN_SET_KEYS
        if unknown:
            raise ValueError(f"unknown golden-set keys: {sorted(unknown)}")
        if "cases" not in raw:
            raise ValueError("golden set is missing 'cases'")
        entries = raw["cases"]
    elif isinstance(raw, list):
        entries = raw
    else:
        raise ValueError(
            "golden set must be a list of cases or an object with a 'cases' list"
        )
    if not isinstance(entries, list):
        raise ValueError("golden set 'cases' must be a list")
    if not entries:
        raise ValueError("golden set has no cases")
    cases: list[Case] = []
    seen: set[str] = set()
    for index, entry in enumerate(entries):
        try:
            case = Case.from_mapping(entry)
        except ValueError as exc:
            raise ValueError(f"case at index {index}: {exc}") from exc
        if case.id in seen:
            raise ValueError(f"duplicate case id: {case.id!r}")
        seen.add(case.id)
        cases.append(case)
    return cases


def load_golden_set(path: str | Path) -> list[Case]:
    """Read a golden-set JSON file and return its validated cases."""
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    return parse_golden_set(raw)
