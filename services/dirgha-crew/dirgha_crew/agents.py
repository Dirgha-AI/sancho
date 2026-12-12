"""The four-agent Dirgha crew on Google ADK.

Graph: frontline voice intake → safety supervisor → DPDP privacy/redaction →
clinical brief & FHIR handoff.

Every tool call passes `governance_gate`, a `before_tool_callback` that applies
Rule 14 composed with the guardrail twin (`tools.adjudicate`) before the tool runs:
it returns `None` when the call may run (including a draft tool under guard
clamp/clinician_review, which `call_tool` annotates), or a refusal dictionary
carrying the guard decision/reasons additively. The tool functions additionally
route through `tools.call_tool`, so the gate holds even if an agent is ever wired
without the callback. The wrappers receive no ADK tool context, so they run under
`call_tool`'s fail-closed default — draft tools still run (annotated) and no
consequential tool is on any agent's tool list.

Model names come from the environment and default to a fixture-friendly value; the
offline runner in `runner.py` exercises the same tools with no model at all.
"""

from __future__ import annotations

import os
from typing import Any

from google.adk.agents.llm_agent import Agent
from google.adk.agents.sequential_agent import SequentialAgent

from . import tools

DEFAULT_MODEL = os.environ.get("GEMINI_TEXT_MODEL", "gemini-flash-latest")
TRUSTED_KEYS_STATE = "trusted_public_keys"
APPROVAL_STATE = "clinician_approval"
REDACTED_STATE = "redacted_transcript"
# Server-set guardrail context (GuardContext or mapping); never from model args.
GUARD_CONTEXT_STATE = "guard_context"


# --- tools: plain functions the agents may call ---------------------------------


def read_case(case_id: str) -> dict[str, Any]:
    """Read a synthetic case summary by id. Read-only."""
    return tools.call_tool("read_case", {"id": case_id})


def read_transcript(
    case_id: str,
    transcript: str = "",
    spans: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Read a transcript and validate its evidence spans quote it exactly. Read-only."""
    return tools.call_tool(
        "read_transcript",
        {"caseId": case_id, "transcript": transcript, "spans": spans or []},
    )


def screen_transcript(text: str) -> dict[str, Any]:
    """Confirm the deterministic clinical screen has run for this text.

    This never diagnoses; it exists so a model cannot skip the gate before acting.
    """
    return tools.call_tool("lokahi_screen", {"text": text})


def redact_identifiers(text: str) -> dict[str, Any]:
    """Redact Aadhaar, PAN, phone and e-mail from text before it is stored or logged."""
    return tools.call_tool("arniko_redact", {"text": text})


def draft_brief(spans: list[dict[str, Any]]) -> dict[str, Any]:
    """Produce an evidence-linked, explicitly-labelled draft brief for a clinician."""
    return tools.call_tool("dirgha_brief", {"spans": spans})


def export_fhir_bundle(case: dict[str, Any] | None = None) -> dict[str, Any]:
    """Build the HL7 FHIR R4 document Bundle for a case record.

    MedicationRequests are included only for prescriptions with a matching clinician
    approval audit event; without a case record the tool refuses rather than
    fabricating an empty bundle.
    """
    return tools.call_tool("fhir_export", {"case": case} if case is not None else {})


# --- the Rule 14 gate as an ADK callback ----------------------------------------


def governance_gate(tool: Any, args: dict[str, Any], tool_context: Any) -> dict[str, Any] | None:
    """Return `None` to run the tool, or a refusal dict to skip it.

    The trust anchor, any clinician approval, and the guardrail context are read
    from session state, never from the model's arguments, so a model cannot
    approve its own action or attest its own consent/provenance. Adjudication is
    the shared Rule 14 + guardrail composition in `tools.adjudicate` (the same
    seam `call_tool` uses); refusal dicts gain additive `guardDecision` /
    `guardReasons` keys.
    """
    state = getattr(tool_context, "state", {}) or {}
    try:
        trusted = list(state.get(TRUSTED_KEYS_STATE) or [])
        approval = state.get(APPROVAL_STATE)
        guard_context = state.get(GUARD_CONTEXT_STATE)
    except AttributeError:
        trusted, approval, guard_context = [], None, None
    refusal, guard, _annotate = tools.adjudicate(
        str(getattr(tool, "name", "")), dict(args or {}), approval, trusted, guard_context
    )
    if refusal is None:
        return None
    return {
        "refused": True,
        "tool": refusal.tool,
        "verdict": refusal.verdict,
        "reason": refusal.reason,
        "guardDecision": guard.decision,
        "guardReasons": list(guard.reasons),
    }


# --- the four agents ------------------------------------------------------------

frontline_voice = Agent(
    name="frontline_voice",
    model=DEFAULT_MODEL,
    description="Collects a patient's concern in their own words over voice or text.",
    instruction=(
        "You collect a patient's concern for a frontline clinic. You never diagnose and never "
        "name a medicine or a dose. You read the case with read_case and confirm the deterministic "
        "screen with screen_transcript before drawing any conclusion. If a red-flag emergency is "
        "possible, you stop and route to emergency help with no network."
    ),
    tools=[read_case, read_transcript, screen_transcript],
    before_tool_callback=governance_gate,
)

safety_supervisor = Agent(
    name="safety_supervisor",
    model=DEFAULT_MODEL,
    description="Runs the deterministic screen and decides SAFE_CONTINUE or EMERGENCY override.",
    instruction=(
        "You are a safety supervisor. The clinical screen is deterministic and runs before you. "
        "You never override it, never diagnose, and never prescribe. Report the screen result "
        "faithfully and escalate when it says an emergency is possible."
    ),
    tools=[screen_transcript],
    before_tool_callback=governance_gate,
)

privacy_redaction = Agent(
    name="privacy_redaction",
    model=DEFAULT_MODEL,
    description="Redacts identifiers and enforces DPDP residency at the tool boundary.",
    instruction=(
        "You redact structured identifiers with redact_identifiers before anything is stored or "
        "logged. You do not send patient data to a tool that is not on your list."
    ),
    tools=[redact_identifiers],
    before_tool_callback=governance_gate,
)

clinical_brief = Agent(
    name="clinical_brief",
    model=DEFAULT_MODEL,
    description="Produces an evidence-linked 15-second brief and the FHIR handoff.",
    instruction=(
        "You write a short, evidence-linked brief with draft_brief. Every symptom fact keeps its "
        "transcript span; unclear fields stay visibly flagged. You produce the FHIR R4 document "
        "Bundle with export_fhir_bundle. You never diagnose, never prescribe, and never create a reminder or "
        "medication request without a clinician's signed approval."
    ),
    tools=[draft_brief, export_fhir_bundle],
    before_tool_callback=governance_gate,
)

AGENTS = (frontline_voice, safety_supervisor, privacy_redaction, clinical_brief)

# The ADK CLI loads `root_agent`. SequentialAgent runs the four stages in graph order:
# frontline_voice -> safety_supervisor -> privacy_redaction -> clinical_brief.
root_agent = SequentialAgent(
    name="dirgha_crew",
    description=(
        "Governed intake crew: collect the concern, run the deterministic safety "
        "screen, redact identifiers, then draft the clinician brief and FHIR handoff."
    ),
    sub_agents=list(AGENTS),
)
