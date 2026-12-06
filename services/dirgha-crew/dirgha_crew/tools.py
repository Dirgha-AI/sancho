"""The crew's tools, each behind the Rule 14 gate.

`call_tool` is the only way a tool runs: it asks `policy.evaluate_tool_call` first and
raises `ToolRefused` unless the verdict is ALLOW. Nothing in this module executes a
clinical action, diagnoses, or prescribes; `dirgha_brief` produces an evidence-linked,
explicitly-labelled draft and `fhir_export` builds a real FHIR R4 document Bundle from
a supplied case record (see `fhir.py`), in which a MedicationRequest appears only for a
prescription with a matching clinician approval audit event. Unapproved prescriptions
and OCR candidates never enter the bundle, and `emit_medication_request` itself still
requires a verified clinician signature through the same gate.

The tool names match `packages/governance`'s classification exactly, so the TypeScript
and Python gates agree on which calls are reads and which need a clinician signature.
"""

from __future__ import annotations

from typing import Any, Callable, Mapping, Sequence

from . import fhir, safety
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
    """Return the supplied transcript with its spans validated against it.

    A span is evidence only when its offsets quote the transcript exactly (the same
    rule `CaseRecord` enforces in `packages/core`); a span that does not quote, is out
    of range, or carries no usable answer is flagged `unclear`, never repaired or
    dropped silently. No transcript is invented when none is supplied.
    """
    case_ref = args.get("caseId") or args.get("id") or args.get("caseRef")
    original = args.get("transcriptOriginal", args.get("transcript", "")) or ""
    english = args.get("transcriptEnglish", "") or ""
    if not isinstance(original, str) or not isinstance(english, str):
        raise ValueError("transcriptOriginal and transcriptEnglish must be strings")
    source = original or english
    raw_spans = args.get("spans") or []
    if not isinstance(raw_spans, list):
        raise ValueError("spans must be a list")
    spans: list[dict[str, Any]] = []
    evidence: list[dict[str, Any]] = []
    unclear: list[Any] = []
    for span in raw_spans:
        if not isinstance(span, Mapping):
            unclear.append(None)
            continue
        question_id = span.get("questionId")
        answer = span.get("answer")
        start = span.get("startOffset", span.get("start"))
        end = span.get("endOffset", span.get("end"))
        in_range = (
            isinstance(start, int)
            and not isinstance(start, bool)
            and isinstance(end, int)
            and not isinstance(end, bool)
            and 0 <= start <= end <= len(source)
        )
        quoted_text = source[start:end] if in_range else None
        valid = bool(
            in_range
            and (span.get("text") is None or quoted_text == span.get("text"))
            and answer not in (None, "missing", "unparseable")
        )
        record = {
            "questionId": question_id,
            "answer": answer,
            "startOffset": start if in_range else None,
            "endOffset": end if in_range else None,
            "text": quoted_text,
            "valid": valid,
        }
        evidence.append(record)
        if valid:
            spans.append(record)
        else:
            unclear.append(question_id)
    return {
        "caseRef": case_ref,
        "transcriptOriginal": original,
        "transcriptEnglish": english,
        "spans": spans,
        "evidence": evidence,
        "unclear": unclear,
    }


def _lokahi_screen(args: Mapping[str, Any]) -> dict[str, Any]:
    # The deterministic screen (safety.py, twin of packages/core/src/redflags) runs
    # here so a caller cannot claim a screen that never happened. With the bundled
    # machine_draft pack, phrases alone cannot trigger or clear; explicit answers can.
    text = args.get("text", "")
    if not isinstance(text, str):
        raise ValueError("text must be a string")
    pack_arg = args.get("pack")
    pack: Mapping[str, Any] | None
    if isinstance(pack_arg, Mapping):
        pack = safety.load_red_flag_pack(pack_arg)
    elif pack_arg is None:
        pack = safety.bundled_red_flag_pack()
    else:
        raise ValueError("pack must be an object")
    answers_arg = args.get("answers") or {}
    if not isinstance(answers_arg, Mapping):
        raise ValueError("answers must be an object")
    spoken = args.get("languagesSpoken") or []
    if not isinstance(spoken, list) or any(not isinstance(item, str) for item in spoken):
        raise ValueError("languagesSpoken must be a list of strings")
    result = safety.evaluate_red_flags(
        language=str(args.get("language") or "und"),
        transcript=text,
        answers={str(key): str(value) for key, value in answers_arg.items()},
        languages_spoken=spoken,
        pack=pack,
    )
    routing = safety.route_red_flags(result)
    return {
        "screened": True,
        "state": result["state"],
        "evidence": result["evidence"],
        "routing": routing["action"],
        "dialTarget": routing.get("dialTarget"),
        "note": "deterministic screen runs before any model call",
    }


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
    # Real document Bundle export from a supplied case record. The Rule 14 gate in
    # call_tool has already ALLOWed this read-only tool; clinician approval for any
    # MedicationRequest in the bundle is verified in fhir.py against the case audit
    # events, and unapproved prescriptions are excluded rather than exported.
    case = args.get("case")
    if case is None and "id" in args:
        case = dict(args)
    if not isinstance(case, Mapping):
        raise ValueError("fhir_export requires a case record under 'case'")
    return fhir.build_fhir_r4_bundle(case)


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
