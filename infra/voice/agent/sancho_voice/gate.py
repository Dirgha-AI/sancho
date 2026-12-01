"""The clinical gate as the voice lane uses it: fail closed, always.

Every path that cannot produce a definite non-emergency verdict escalates. A missing
rule table, a raised exception, an unknown state, or a disagreement with the shared
corpus all mean "a human decides", never "carry on".
"""

from __future__ import annotations

import logging
from typing import Any, Mapping, Sequence

from sancho_agents import redflags

log = logging.getLogger("sancho.voice.gate")

ESCALATE = "escalate"

_KNOWN_STATES = frozenset({"triggered", "negative_by_explicit_answer", "unclear"})


class GateDecision:
    __slots__ = ("state", "evidence", "route", "dial_target", "reason")

    def __init__(
        self,
        state: str,
        evidence: tuple[dict[str, Any], ...],
        route: str,
        dial_target: str | None,
        reason: str = "rule_table",
    ) -> None:
        self.state = state
        self.evidence = evidence
        self.route = route
        self.dial_target = dial_target
        self.reason = reason

    @property
    def escalate(self) -> bool:
        return self.route == "emergency"


def _escalate(reason: str) -> GateDecision:
    log.warning("gate escalated on %s", reason)
    return GateDecision(
        state="triggered",
        evidence=(),
        route="emergency",
        dial_target=redflags.EMERGENCY_DIAL_TARGET,
        reason=reason,
    )


def screen(
    transcript: str | None,
    language: str,
    languages_spoken: Sequence[str] = (),
    answers: Mapping[str, str] | None = None,
) -> GateDecision:
    """Pure, synchronous, in-process. This is the only thing allowed to decide
    urgency, and it runs before any model client is built."""
    try:
        verdict = redflags.evaluate(
            transcript=transcript,
            language=language,
            languages_spoken=list(languages_spoken),
            answers=dict(answers or {}),
            reviewed_pack=REVIEWED_PACK,
        )
    except Exception:
        return _escalate("rule_table_unavailable")

    if verdict.state not in _KNOWN_STATES:
        return _escalate("unknown_state")

    return GateDecision(
        state=verdict.state,
        evidence=tuple(verdict.evidence),
        route=verdict.route,
        dial_target=verdict.dial_target,
    )


# The bundled phrases and questions are machine drafts. Keep this false until a
# qualified clinician reviews the pack; never upgrade its review status in code.
REVIEWED_PACK = False
