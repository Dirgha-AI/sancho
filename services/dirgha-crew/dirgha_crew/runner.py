"""Offline runner: exercise the governed flow with no model, no key, and no network.

This is what the eval suite and CI run. It applies the same tools and the same Rule 14
gate the ADK agents use, so a passing eval means the governed behaviour is real even
though no LLM was called. A live model is a configuration change, not a code path.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Sequence

from . import tools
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


def run_offline(
    transcript: str,
    *,
    spans: Sequence[Mapping[str, Any]] = (),
    actions: Sequence[ProposedAction] = (),
    approval: Any = None,
    trusted_public_keys: Sequence[str] = (),
) -> CrewRun:
    """Runs the privacy → brief stages and adjudicates each proposed action."""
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
    )
