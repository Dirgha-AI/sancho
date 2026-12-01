"""The crew's tools, each behind the Rule 14 gate.

`call_tool` is the only way a tool runs: it asks `policy.evaluate_tool_call` first and
raises `ToolRefused` unless the verdict is ALLOW. Nothing in this module executes a
clinical action, diagnoses, or prescribes; `dirgha_brief` produces an evidence-linked,
explicitly-labelled draft and `fhir_export` produces an empty scaffold, so no patient
data enters a resource here.

The tool names match `packages/governance`'s classification exactly, so the TypeScript
and Python gates agree on which calls are reads and which need a clinician signature.
"""

from __future__ import annotations

from typing import Any, Callable, Mapping, Sequence

from .policy import ALLOW, Decision, evaluate_tool_call
from .redact import redact_text

AI_DRAFT_LABEL = "AI-drafted"


class ToolRefused(RuntimeError):
    """Raised when the gate does not return ALLOW. Carries the decision for the caller."""

    def __init__(self, decision: Decision) -> None:
        super().__init__(f"{decision.tool}: {decision.verdict} ({decision.reason})")
        self.decision = decision


class ToolNotImplemented(RuntimeError):
    """Raised when a permitted tool has no handler yet. A build error, not a runtime refusal."""


def _read_case(args: Mapping[str, Any]) -> dict[str, Any]:
    return {"caseRef": args.get("id")}


def _read_transcript(args: Mapping[str, Any]) -> dict[str, Any]:
    return {"caseRef": args.get("caseId"), "spans": []}


def _lokahi_screen(args: Mapping[str, Any]) -> dict[str, Any]:
    # The deterministic clinical screen is the voice lane's in-process gate; this
    # tool only echoes that it must run before any model, so a caller cannot skip it.
    return {"screened": True, "note": "deterministic screen runs before any model call"}


def _arniko_redact(args: Mapping[str, Any]) -> dict[str, Any]:
    return redact_text(str(args.get("text", ""))).to_dict()


def _dirgha_brief(args: Mapping[str, Any]) -> dict[str, Any]:
    spans = list(args.get("spans") or [])
    return {
        "brief": "Draft for clinician review.",
        "label": AI_DRAFT_LABEL,
        "evidence": [
            {"startOffset": span.get("startOffset"), "endOffset": span.get("endOffset")} for span in spans
        ],
        "unclear": [
            span.get("questionId")
            for span in spans
            if span.get("answer") in (None, "missing", "unparseable")
        ],
    }


def _fhir_export(args: Mapping[str, Any]) -> dict[str, Any]:
    # An empty document Bundle scaffold. Real export fills it from an approved case.
    return {"resourceType": "Bundle", "type": "document", "entry": []}


HANDLERS: Mapping[str, Callable[[Mapping[str, Any]], dict[str, Any]]] = {
    "read_case": _read_case,
    "read_transcript": _read_transcript,
    "lokahi_screen": _lokahi_screen,
    "arniko_redact": _arniko_redact,
    "dirgha_brief": _dirgha_brief,
    "fhir_export": _fhir_export,
}


def call_tool(
    name: str,
    args: Mapping[str, Any] | None = None,
    *,
    approval: Any = None,
    trusted_public_keys: Sequence[str] = (),
) -> dict[str, Any]:
    """Classifies, then runs a tool. Refuses unless the gate allows it."""
    payload = dict(args or {})
    decision = evaluate_tool_call(name, payload, approval, trusted_public_keys)
    if decision.verdict != ALLOW:
        raise ToolRefused(decision)
    handler = HANDLERS.get(name)
    if handler is None:
        raise ToolNotImplemented(name)
    return handler(payload)
