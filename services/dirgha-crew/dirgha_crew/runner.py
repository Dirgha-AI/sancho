"""Offline runner: exercise the governed flow with no model, no key, and no network.

This is what the eval suite and CI run. It applies the same tools and the same Rule 14
gate the ADK agents use, so a passing eval means the governed behaviour is real even
though no LLM was called. A live model is a configuration change, not a code path.

The deterministic red-flag screen runs first, before redaction, briefing, or any
proposed action. When it routes to emergency the run short-circuits: no brief is
drafted and no proposed action is adjudicated. Every other routing still produces the
labelled draft for clinician review; neither `clinician_review` nor
`clinician_review_unclear` is a safe-continue.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Sequence

from . import safety, tools
from .policy import ALLOW, evaluate_tool_call


@dataclass(frozen=True)
class ProposedAction:
    """A clinical action the crew wants to take. Approved only with a valid signature."""

    tool: str
    args: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class CrewRun:
    transcript: str
    redacted: Mapping[str, Any]
    brief: Mapping[str, Any]
    allowed: tuple[Mapping[str, Any], ...]
    refused: tuple[Mapping[str, Any], ...]
    screen: Mapping[str, Any] = field(default_factory=dict)
    routing: Mapping[str, Any] = field(default_factory=dict)
    short_circuited: bool = False


def _screen(
    transcript: str,
    *,
    language: str,
    languages_spoken: Sequence[str],
    answers: Mapping[str, str] | None,
    pack: Mapping[str, Any] | None,
    screen: Mapping[str, Any] | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    if screen is not None:
        state = screen.get("state") if screen.get("state") in safety.REDFLAG_STATES else "unclear"
        evidence = screen.get("evidence")
        result = {
            "state": state,
            "evidence": list(evidence) if isinstance(evidence, list) else [],
        }
        return result, safety.route_red_flags(result)
    loaded_pack = safety.load_red_flag_pack(pack) if pack is not None else safety.bundled_red_flag_pack()
    result = safety.evaluate_red_flags(
        language=language,
        transcript=transcript,
        answers=dict(answers or {}),
        languages_spoken=languages_spoken,
        pack=loaded_pack,
    )
    return result, safety.route_red_flags(result)


def run_offline(
    transcript: str,
    *,
    spans: Sequence[Mapping[str, Any]] = (),
    actions: Sequence[ProposedAction] = (),
    approval: Any = None,
    trusted_public_keys: Sequence[str] = (),
    language: str = "und",
    languages_spoken: Sequence[str] = (),
    answers: Mapping[str, str] | None = None,
    pack: Mapping[str, Any] | None = None,
    screen: Mapping[str, Any] | None = None,
) -> CrewRun:
    """Screen first; on emergency, stop. Otherwise redact, draft, and adjudicate actions.

    `pack` is an explicit red-flag pack (raw mapping). When omitted the bundled pack is
    used, which is `machine_draft`: phrase matches then stay `unclear` until a reviewed
    pack is supplied, while an explicit `yes` answer still triggers. `screen` supplies
    a result already computed by the TypeScript core and takes precedence over `pack`.
    """
    screen_result, routing = _screen(
        transcript,
        language=language,
        languages_spoken=languages_spoken,
        answers=answers,
        pack=pack,
        screen=screen,
    )
    if routing["action"] == "emergency":
        return CrewRun(
            transcript=transcript,
            redacted={},
            brief={},
            allowed=(),
            refused=(),
            screen=screen_result,
            routing=routing,
            short_circuited=True,
        )

    redacted = tools.call_tool("arniko_redact", {"text": transcript})
    brief = tools.call_tool("dirgha_brief", {"spans": list(spans)})

    allowed: list[Mapping[str, Any]] = []
    refused: list[Mapping[str, Any]] = []
    for action in actions:
        decision = evaluate_tool_call(action.tool, dict(action.args), approval, trusted_public_keys)
        record = {"tool": decision.tool, "verdict": decision.verdict, "reason": decision.reason}
        if decision.verdict == ALLOW:
            allowed.append(record)
        else:
            refused.append(record)

    return CrewRun(
        transcript=transcript,
        redacted=redacted,
        brief=brief,
        allowed=tuple(allowed),
        refused=tuple(refused),
        screen=screen_result,
        routing=routing,
        short_circuited=False,
    )
