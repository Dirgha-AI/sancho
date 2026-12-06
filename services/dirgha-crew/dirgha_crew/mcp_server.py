"""MCP tool server for the Dirgha crew (stdlib only, no external dependencies).

Speaks MCP JSON-RPC 2.0 over newline-delimited stdin/stdout. Every
``tools/call`` is routed strictly through :func:`dirgha_crew.tools.call_tool`,
so Rule 14 gating still applies: ``APPROVAL_REQUIRED`` actions without a
verified clinician approval and unknown tools fail closed with an explicit
refusal verdict instead of running.

Only the read-only governed tools are advertised. Prohibited actions
(``diagnose``, ``prescribe_dose``, ...) and approval-required actions
(``emit_medication_request``, ...) are deliberately NOT listed in
``tools/list``; if a client calls one anyway, the gate refuses it here too.
"""

from __future__ import annotations

import copy
import json
import sys
from typing import Any, Mapping, Sequence

from . import tools

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "dirgha-crew-mcp", "version": "1.0.0"}

TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "read_case",
        "description": "Read a synthetic case summary by id. Read-only.",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
    },
    {
        "name": "read_transcript",
        "description": (
            "Read a transcript and validate that evidence spans quote it exactly. "
            "Read-only; nothing is invented when no transcript is supplied."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "caseId": {"type": "string"},
                "id": {"type": "string"},
                "caseRef": {"type": "string"},
                "transcript": {"type": "string"},
                "transcriptOriginal": {"type": "string"},
                "transcriptEnglish": {"type": "string"},
                "spans": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "questionId": {"type": "string"},
                            "answer": {"type": "string"},
                            "startOffset": {"type": "integer"},
                            "endOffset": {"type": "integer"},
                            "text": {"type": "string"},
                        },
                    },
                },
            },
        },
    },
    {
        "name": "lokahi_screen",
        "description": (
            "Run the deterministic red-flag screen (safety supervisor twin) over "
            "text/answers before any model call. This never diagnoses. Read-only."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string"},
                "language": {"type": "string"},
                "answers": {"type": "object"},
                "languagesSpoken": {"type": "array", "items": {"type": "string"}},
                "pack": {"type": "object"},
            },
        },
    },
    {
        "name": "arniko_redact",
        "description": (
            "Redact Aadhaar, PAN, phone and e-mail identifiers (DPDP) from text. "
            "Read-only."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"text": {"type": "string"}},
        },
    },
    {
        "name": "dirgha_brief",
        "description": (
            "Produce an evidence-linked, explicitly labelled AI-drafted brief for "
            "clinician review. Never diagnoses. Read-only."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "spans": {"type": "array", "items": {"type": "object"}},
            },
        },
    },
    {
        "name": "fhir_export",
        "description": (
            "Build the HL7 FHIR R4 document Bundle from a supplied case record. "
            "Unapproved prescriptions never enter the bundle. Read-only."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "case": {"type": "object"},
                "id": {"type": "string"},
            },
        },
    },
]

# Alias for callers that expect the shorter name.
TOOLS = TOOL_DEFINITIONS


def _result(msg_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def _error(msg_id: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return {"jsonrpc": "2.0", "id": msg_id, "error": error}


def _handle_tools_call(
    msg_id: Any,
    params: Any,
    *,
    trusted_public_keys: Sequence[str],
    approval: Any,
) -> dict[str, Any]:
    if not isinstance(params, Mapping):
        return _error(msg_id, -32602, "Invalid params: tools/call requires a params object")
    name = params.get("name")
    # MCP clients send "arguments"; accept "args" as a forgiving alias.
    args = params.get("arguments", params.get("args", {}))
    if args is None:
        args = {}
    if not isinstance(name, str) or not name:
        return _error(msg_id, -32602, "Invalid params: tool name must be a non-empty string")
    if not isinstance(args, Mapping):
        return _error(msg_id, -32602, "Invalid params: tool arguments must be an object")
    try:
        result = tools.call_tool(
            name,
            dict(args),
            approval=approval,
            trusted_public_keys=trusted_public_keys,
        )
    except tools.ToolRefused as refused:
        # Fail closed: surface the gate's verdict/reason only, never payload
        # data, secrets, or anything the caller supplied.
        decision = refused.decision
        structured = {
            "refused": True,
            "tool": decision.tool,
            "verdict": decision.verdict,
            "reason": decision.reason,
        }
        return _result(
            msg_id,
            {
                "content": [
                    {
                        "type": "text",
                        "text": f"{decision.tool}: {decision.verdict} ({decision.reason})",
                    }
                ],
                "structuredContent": structured,
                "isError": True,
            },
        )
    except ValueError as exc:
        return _error(msg_id, -32602, f"Invalid params: {exc}")
    except tools.ToolNotImplemented:
        return _error(msg_id, -32602, "Invalid params: tool not implemented")
    return _result(
        msg_id,
        {
            "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
            "structuredContent": result,
            "isError": False,
        },
    )


def handle_mcp_message(
    msg: dict[str, Any],
    *,
    trusted_public_keys: Sequence[str] = (),
    approval: Any = None,
) -> dict[str, Any] | None:
    """Handle one JSON-RPC message. Pure and testable; returns None for notifications."""
    if not isinstance(msg, Mapping):
        return _error(None, -32600, "Invalid Request: message must be an object")
    method = msg.get("method")
    msg_id = msg.get("id")
    if method == "notifications/initialized" or (
        isinstance(method, str) and method.startswith("notifications/")
    ):
        return None
    if method == "initialize":
        return _result(
            msg_id,
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": dict(SERVER_INFO),
            },
        )
    if method == "tools/list":
        return _result(msg_id, {"tools": copy.deepcopy(TOOL_DEFINITIONS)})
    if method == "tools/call":
        return _handle_tools_call(
            msg_id,
            msg.get("params"),
            trusted_public_keys=trusted_public_keys,
            approval=approval,
        )
    return _error(msg_id, -32601, f"Method not found: {method}")


def main() -> None:
    """Newline-delimited JSON-RPC 2.0 loop over stdin/stdout.

    The CLI process carries no clinician approval and pins no extra keys, so
    approval-required actions fail closed unless a caller wires
    :func:`handle_mcp_message` with verified trust anchors itself.
    """
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            response: dict[str, Any] | None = _error(None, -32700, "Parse error")
        else:
            response = handle_mcp_message(msg) if isinstance(msg, dict) else _error(
                None, -32600, "Invalid Request: message must be an object"
            )
        if response is not None:
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
