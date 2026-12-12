"""The crew's tools, each behind the Rule 14 gate and the guardrail twin.

`call_tool` is the only way a tool runs: it asks `policy.evaluate_tool_call` (Rule 14)
and the Python guardrail twin (`guardrail.guard_action`, interpreter over the
TS-generated decision table) before any handler executes, composing the two by
max-restrictiveness. `refuse` always refuses; `clinician_review` refuses
consequential tools and runs draft-only tools annotated with `_guard` keys; `allow`
and (for draft tools) `clamp` proceed. The guard context is built server-side by the
caller (`guard_context`, never from tool args): when none is supplied the fail-closed
default applies (model-draft provenance, unscreened red-flag state, machine-draft
pack, no consents), which tightens consequential tools to clinician review while
draft tools still run, labelled. A missing/stale guardrail table refuses everything.
Nothing in this module executes a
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
from .guardrail import GuardContext, GuardResult, GuardrailTableError, guard_action, normalize_action_name
from .policy import ALLOW, DENY, REQUIRE_ED25519_APPROVAL, Decision, evaluate_tool_call
from .redact import redact_text

AI_DRAFT_LABEL = "AI-drafted"

# Keys annotating a draft tool result that ran under clamp/clinician_review.
GUARD_DECISION_KEY = "_guard"
GUARD_REASONS_KEY = "_guardReasons"


class ToolRefused(RuntimeError):
    """Raised when the gate does not return ALLOW. Carries the decision for the caller.

    `guard` is the guardrail twin's result when one was computed (additive; the
    message string and `decision` shape are unchanged from the Rule-14-only gate).
    """

    def __init__(self, decision: Decision, guard: GuardResult | None = None) -> None:
        super().__init__(f"{decision.tool}: {decision.verdict} ({decision.reason})")
        self.decision = decision
        self.guard = guard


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


# Draft-only tools: pure functions of their args that produce a labelled draft or a
# read (HANDLERS keys, incl. `fhir_export`, whose bundle is built in-memory from a
# caller-supplied case). Guard `clamp`/`clinician_review` annotates and runs these;
# every other name is consequential for guard purposes and is refused at
# `clinician_review`. (Design E4-T7 §3.3 treats `fhir_export` as consequential; PR1
# keeps it draft-classed — see the PR1 report deviation — because it has no I/O or
# egress of its own and existing crew behaviour runs it in-memory.)
DRAFT_TOOLS = frozenset(HANDLERS)


def _resolve_context(guard_context: Any) -> GuardContext:
    """Server-side context only: a `GuardContext`, a server-set mapping, or fail-closed.

    Never derived from tool args — a model-supplied "guard context" in the payload
    must not upgrade provenance or consent. `None`/unknown shapes fail closed
    (model draft, unscreened, machine-draft pack, no consents granted).
    """
    if isinstance(guard_context, GuardContext):
        return guard_context
    if isinstance(guard_context, Mapping):
        return GuardContext.from_mapping(guard_context)
    return GuardContext.fail_closed()


def _run_guard(name: str, rule14: Decision, context: GuardContext) -> GuardResult:
    """Guard decision for one call; any table failure becomes a fail-closed refuse."""
    # Provenance pragma (E4-T7 §3.3): only a verified clinician approval (Rule 14
    # ALLOW with reason `clinician_approved` — signature already checked against
    # trusted keys) upgrades the source to clinician; unverified approval objects
    # and payload fields never do.
    source = "clinician" if rule14.verdict == ALLOW and rule14.reason == "clinician_approved" else context.source
    try:
        return guard_action(
            action=name,
            source=source,
            consent=context.consent,
            red_flag_state=context.red_flag_state,
            pack_review=context.pack_review,
            asr_confidence=context.asr_confidence,
        )
    except GuardrailTableError as exc:
        # Missing/stale/ambiguous decision table: refuse-all (the first guard reason
        # carried on ToolRefused is the table code, e.g. guardrail_table_unavailable).
        return GuardResult("refuse", (exc.code,))
    except Exception:  # the guard must fail closed, never fall through to the handler
        return GuardResult("refuse", ("guardrail_table_unavailable",))


def _primary_guard_reason(guard: GuardResult) -> str:
    """The reason that names the refusal: outright/table codes, then consent, else first."""
    if "prohibited_action" in guard.reasons:
        return "prohibited_action"
    for reason in guard.reasons:
        if reason.startswith("guardrail_table_"):
            return reason
    for reason in guard.reasons:
        if reason.endswith("_consent_missing_or_declined"):
            return reason
    return guard.reasons[0] if guard.reasons else "guardrail_refused"


def _is_outright_guard_refusal(guard: GuardResult) -> bool:
    """Prohibited actions and table failures refuse regardless of any approval."""
    return "prohibited_action" in guard.reasons or any(
        reason.startswith("guardrail_table_") for reason in guard.reasons
    )


def adjudicate(
    name: str,
    args: Mapping[str, Any] | None = None,
    approval: Any = None,
    trusted_public_keys: Sequence[str] = (),
    guard_context: Any = None,
) -> tuple[Decision | None, GuardResult, bool]:
    """Compose Rule 14 with the guard twin. Returns (refusal, guard, annotate).

    `refusal` is `None` when the call may run; `annotate` marks a draft tool that
    ran under clamp/clinician_review. Precedence preserves Rule 14's own verdict
    and reason when Rule 14 already refuses, except that an outright guard refusal
    (prohibited action / table failure) escalates a Rule 14 approval requirement to
    DENY; the guard decides the outcome when Rule 14 allows.
    """
    payload = dict(args or {})
    rule14 = evaluate_tool_call(name, payload, approval, trusted_public_keys)
    guard = _run_guard(name, rule14, _resolve_context(guard_context))
    if rule14.verdict == DENY:
        return rule14, guard, False
    if guard.decision == "refuse":
        if rule14.verdict == REQUIRE_ED25519_APPROVAL and not _is_outright_guard_refusal(guard):
            # Missing approval stays the operative refusal (existing strings); the
            # guard's reasons ride along on ToolRefused.guard / the gate dict.
            return rule14, guard, False
        return Decision(rule14.tool, DENY, _primary_guard_reason(guard)), guard, False
    if rule14.verdict != ALLOW:
        return rule14, guard, False
    is_draft = normalize_action_name(name) in DRAFT_TOOLS
    if guard.decision == "allow":
        return None, guard, False
    if guard.decision == "clamp":
        if is_draft:
            return None, guard, True
        return Decision(rule14.tool, DENY, _primary_guard_reason(guard)), guard, False
    if guard.decision == "clinician_review":
        if is_draft:
            return None, guard, True
        return Decision(rule14.tool, REQUIRE_ED25519_APPROVAL, _primary_guard_reason(guard)), guard, False
    return Decision(rule14.tool, DENY, _primary_guard_reason(guard)), guard, False


def call_tool(
    name: str,
    args: Mapping[str, Any] | None = None,
    *,
    approval: Any = None,
    trusted_public_keys: Sequence[str] = (),
    guard_context: Any = None,
) -> dict[str, Any]:
    """Classifies (Rule 14 + guardrail twin), then runs a tool. Refuses unless allowed.

    `guard_context` is server-side (`GuardContext` or a server-set mapping); it is
    never read from `args`. Absent context fails closed: consequential tools are
    tightened to clinician review (refused) and draft tools run annotated.
    """
    payload = dict(args or {})
    refusal, guard, annotate = adjudicate(name, payload, approval, trusted_public_keys, guard_context)
    if refusal is not None:
        raise ToolRefused(refusal, guard)
    handler = HANDLERS.get(name)
    if handler is None:
        raise ToolNotImplemented(name)
    result = handler(payload)
    if annotate:
        result = {**result, GUARD_DECISION_KEY: guard.decision, GUARD_REASONS_KEY: list(guard.reasons)}
    return result
