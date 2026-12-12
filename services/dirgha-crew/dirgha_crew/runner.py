"""Offline runner: exercise the governed flow with no model, no key, and no network.

This is what the eval suite and CI run. It applies the same tools and the same Rule 14
gate the ADK agents use, so a passing eval means the governed behaviour is real even
though no LLM was called. A live model is a configuration change, not a code path.

The deterministic red-flag screen runs first, before redaction, briefing, or any
proposed action. When it routes to emergency the run short-circuits: no brief is
drafted and no proposed action is adjudicated. Every other routing still produces the
labelled draft for clinician review; neither `clinician_review` nor
`clinician_review_unclear` is a safe-continue.

Guardrail context (PR2): `run_offline(..., guard_context=None)` takes a *server-set*
context (`GuardContext` or mapping) as a floor and tightens it against (a) the
screen result the runner routes on and (b) a locally re-run deterministic screen
over the transcript/answers/pack in scope — a caller-supplied screen can therefore
only tighten the guard (e.g. to `triggered`), never loosen it below the local or
server floor, and caller-supplied consent/pack-review booleans are never read.
Consent itself has no store in the crew process, so absent a server context every
consent stays denied (fail-closed default); `pack_review` is derived from the
actual pack (`safety.is_language_reviewed`), not from a claimed label. Emergency
routing still runs before any guard call, so a guardrail-table outage can never
block it. Internal draft steps and every proposed action are adjudicated through
`tools.adjudicate`/`tools.call_tool` with that effective context, and runner
records gain additive `guardDecision`/`guardReasons` keys.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Sequence

from . import safety, tools
from .guardrail import GuardContext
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


# Red-flag restrictiveness for guard tightening (triggered > unclear/not_screened >
# negative). Equivalent ordering to the `tighten` signal floors
# (`red_flag_triggered`/`red_flag_unclear`) but expressed over guard states, which
# `tighten` (a posture bridge) cannot return; the final posture decision still
# belongs to `tools.adjudicate`, so a table outage fails closed there.
_REDFLAG_RANK = {
    "negative_by_explicit_answer": 0,
    "unclear": 1,
    "not_screened": 1,
    "triggered": 2,
}
_PACK_RANK = {"reviewed": 0, "machine_draft": 1}


def _tighten_red_flag(candidates: Sequence[Any]) -> str:
    """Most restrictive known state wins; any unknown state passes through (fail closed)."""
    for candidate in candidates:
        if candidate is not None and candidate not in _REDFLAG_RANK:
            return str(candidate)
    known = [str(c) for c in candidates if c in _REDFLAG_RANK]
    if not known:
        return "not_screened"
    return max(known, key=lambda state: _REDFLAG_RANK[state])


def _tighten_pack_review(candidates: Sequence[Any]) -> str:
    """Most restrictive known pack review wins; unknown values pass through (fail closed)."""
    for candidate in candidates:
        if candidate is not None and candidate not in _PACK_RANK:
            return str(candidate)
    known = [str(c) for c in candidates if c in _PACK_RANK]
    if not known:
        return "machine_draft"
    return max(known, key=lambda review: _PACK_RANK[review])


def _local_screen_and_pack_review(
    transcript: str,
    *,
    language: str,
    languages_spoken: Sequence[str],
    answers: Mapping[str, str] | None,
    pack: Mapping[str, Any] | None,
) -> tuple[str, str]:
    """Re-run the deterministic screen locally; derive pack review from the pack itself.

    Never trusts a supplied screen or a claimed pack label. A malformed pack fails
    closed (`unclear` / `machine_draft`) instead of raising here: the routing screen
    above owns input validation on the no-supplied-screen path, and the guard must
    tighten, not crash, on the supplied-screen path.
    """
    try:
        loaded_pack = safety.load_red_flag_pack(pack) if pack is not None else safety.bundled_red_flag_pack()
    except (ValueError, TypeError):
        return "unclear", "machine_draft"
    if loaded_pack is None:
        pack_review = "machine_draft"
    else:
        resolved_language = safety.resolve_phrase_language(
            loaded_pack, safety.normalise_language_tag(language)
        )
        pack_review = "reviewed" if safety.is_language_reviewed(loaded_pack, resolved_language) else "machine_draft"
    result = safety.evaluate_red_flags(
        language=language,
        transcript=transcript,
        answers=dict(answers or {}),
        languages_spoken=languages_spoken,
        pack=loaded_pack,
    )
    return str(result.get("state") or "unclear"), pack_review


def _effective_guard_context(
    guard_context: Any,
    *,
    routed_state: Any,
    local_state: str,
    local_pack_review: str,
) -> GuardContext:
    """Server context as floor, tightened against routed + local screen and derived pack.

    `guard_context` is server-set only (a `GuardContext` or mapping via
    `GuardContext.from_mapping`, consent strict `is True`). When it is `None`
    the context is derived purely from the routed + locally re-run screen and
    the derived pack review (consents denied, `model_draft` source); when
    supplied it is a floor the screen/pack derivation can only tighten.
    Unknown supplied shapes resolve to the fail-closed default before tightening.
    Consent and source/ASR come from that server context alone — never from the
    request, the supplied screen, or a case/consent ref (the crew process has no
    such store).
    """
    if guard_context is None:
        return GuardContext(
            red_flag_state=_tighten_red_flag([routed_state, local_state]),
            pack_review=_tighten_pack_review([local_pack_review]),
        )
    base = tools._resolve_context(guard_context)
    return GuardContext(
        consent=base.consent,
        red_flag_state=_tighten_red_flag([base.red_flag_state, routed_state, local_state]),
        pack_review=_tighten_pack_review([base.pack_review, local_pack_review]),
        source=base.source,
        asr_confidence=base.asr_confidence,
    )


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
    guard_context: Any = None,
) -> CrewRun:
    """Screen first; on emergency, stop. Otherwise redact, draft, and adjudicate actions.

    `pack` is an explicit red-flag pack (raw mapping). When omitted the bundled pack is
    used, which is `machine_draft`: phrase matches then stay `unclear` until a reviewed
    pack is supplied, while an explicit `yes` answer still triggers. `screen` supplies
    a result already computed by the TypeScript core and takes precedence over `pack`
    for *routing*; for the guard it is only one tightening input (see
    `_effective_guard_context`). `guard_context` is server-set only (floor); when
    `None` the derived context is model-draft provenance with no consents granted.

    Guard `refuse` (including a missing/stale decision table) raises
    `tools.ToolRefused` from the internal draft steps rather than producing a
    draft; proposed actions are adjudicated (not executed) through
    `tools.adjudicate` and their records gain `guardDecision`/`guardReasons`.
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

    # Emergency routing above deliberately precedes every guard call (a table
    # outage must never block it). From here the effective context is the server
    # floor tightened against the routed screen and a locally re-run screen.
    local_state, local_pack_review = _local_screen_and_pack_review(
        transcript,
        language=language,
        languages_spoken=languages_spoken,
        answers=answers,
        pack=pack,
    )
    effective_context = _effective_guard_context(
        guard_context,
        routed_state=screen_result.get("state"),
        local_state=local_state,
        local_pack_review=local_pack_review,
    )

    redacted = tools.call_tool("arniko_redact", {"text": transcript}, guard_context=effective_context)
    brief = tools.call_tool("dirgha_brief", {"spans": list(spans)}, guard_context=effective_context)

    allowed: list[Mapping[str, Any]] = []
    refused: list[Mapping[str, Any]] = []
    for action in actions:
        refusal, guard, _annotate = tools.adjudicate(
            action.tool, dict(action.args), approval, trusted_public_keys, effective_context
        )
        if refusal is None:
            # `adjudicate` returns no Decision on allow; Rule 14 is pure, so
            # re-evaluating preserves the exact pre-existing allowed record.
            decision = evaluate_tool_call(action.tool, dict(action.args), approval, trusted_public_keys)
            allowed.append(
                {
                    "tool": decision.tool,
                    "verdict": ALLOW,
                    "reason": decision.reason,
                    "guardDecision": guard.decision,
                    "guardReasons": list(guard.reasons),
                }
            )
        else:
            refused.append(
                {
                    "tool": refusal.tool,
                    "verdict": refusal.verdict,
                    "reason": refusal.reason,
                    "guardDecision": guard.decision,
                    "guardReasons": list(guard.reasons),
                }
            )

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
