"""MCP server + HTTP bridge: governed surfaces, offline, no model and no key.

The MCP handler is exercised as a pure function, and the HTTP server is
started on an ephemeral localhost port (``0``) and shut down cleanly.
"""

from __future__ import annotations

import http.client
import io
import json
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import http_server, mcp_server  # noqa: E402


def _synthetic_case() -> dict:
    return {
        "id": "11111111-1111-4111-8111-111111111111",
        "createdAtISO": "2026-11-18T10:00:00.000Z",
        "languageDetected": "en",
        "languagesSpoken": ["en"],
        "facts": [
            {
                "id": "22222222-2222-4222-8222-222222222222",
                "key": "symptom",
                "value": "fever",
                "language": "en",
                "reviewStatus": "drafted",
            }
        ],
        "transcriptEnglish": "patient reports fever",
        "prescriptions": [],
        "provenance": [],
        "auditEvents": [],
    }


def _tools_call(name: str, arguments: dict, msg_id: int = 7) -> dict:
    response = mcp_server.handle_mcp_message(
        {
            "jsonrpc": "2.0",
            "id": msg_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        }
    )
    assert response is not None
    return response


# --- MCP: protocol surface ---------------------------------------------------


def test_mcp_initialize_and_notification() -> None:
    response = mcp_server.handle_mcp_message(
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
    )
    assert response is not None
    assert response["id"] == 1
    result = response["result"]
    assert result["protocolVersion"] == "2024-11-05"
    assert result["serverInfo"] == {"name": "dirgha-crew-mcp", "version": "1.0.0"}
    assert result["capabilities"] == {"tools": {}}
    assert (
        mcp_server.handle_mcp_message({"jsonrpc": "2.0", "method": "notifications/initialized"})
        is None
    )


def test_mcp_tools_list_advertises_only_governed_read_only_tools() -> None:
    response = mcp_server.handle_mcp_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert response is not None
    listed = response["result"]["tools"]
    names = {tool["name"] for tool in listed}
    assert names == {
        "read_case",
        "read_transcript",
        "lokahi_screen",
        "arniko_redact",
        "dirgha_brief",
        "fhir_export",
    }
    # Prohibited / approval-required actions are never advertised.
    for prohibited in ("diagnose", "emit_medication_request", "prescribe_dose", "prescribe"):
        assert prohibited not in names
    for tool in listed:
        schema = tool["inputSchema"]
        assert schema["type"] == "object"
        assert "properties" in schema


def test_mcp_unknown_method_is_method_not_found() -> None:
    response = mcp_server.handle_mcp_message(
        {"jsonrpc": "2.0", "id": 3, "method": "resources/list"}
    )
    assert response is not None
    assert response["error"]["code"] == -32601


# --- MCP: tools/call happy paths ---------------------------------------------


def test_mcp_tools_call_lokahi_screen() -> None:
    response = _tools_call("lokahi_screen", {"text": "routine follow-up"})
    result = response["result"]
    assert result["isError"] is False
    assert result["structuredContent"]["screened"] is True


def test_mcp_tools_call_arniko_redact() -> None:
    response = _tools_call("arniko_redact", {"text": "call 9876543210"})
    result = response["result"]
    assert result["isError"] is False
    assert result["structuredContent"]["redacted"] == "call [PHONE]"


def test_mcp_tools_call_fhir_export() -> None:
    response = _tools_call("fhir_export", {"case": _synthetic_case()})
    result = response["result"]
    assert result["isError"] is False
    bundle = result["structuredContent"]
    assert bundle["resourceType"] == "Bundle"
    assert bundle["type"] == "document"
    assert bundle["entry"][0]["resource"]["resourceType"] == "Composition"


# --- MCP: Rule 14 refusals fail closed ---------------------------------------


def test_mcp_tools_call_prohibited_diagnose_is_refused() -> None:
    response = _tools_call("diagnose", {"text": "fever"})
    result = response["result"]
    assert result["isError"] is True
    structured = result["structuredContent"]
    assert structured["refused"] is True
    assert structured["tool"] == "diagnose"
    assert structured["verdict"] == "DENY"
    assert structured["reason"] == "rule14_prohibited"


def test_mcp_tools_call_unsigned_medication_request_is_refused() -> None:
    response = _tools_call("emit_medication_request", {"caseRef": "case-1"})
    result = response["result"]
    assert result["isError"] is True
    structured = result["structuredContent"]
    assert structured["refused"] is True
    assert structured["tool"] == "emit_medication_request"
    assert structured["verdict"] == "REQUIRE_ED25519_APPROVAL"
    assert structured["reason"] == "approval_missing_or_invalid"


def test_mcp_tools_call_unknown_tool_is_refused() -> None:
    response = _tools_call("wire_transfer", {"amount": 1})
    result = response["result"]
    assert result["isError"] is True
    assert result["structuredContent"]["verdict"] == "DENY"
    assert result["structuredContent"]["reason"] == "unknown_tool"


def test_mcp_tools_call_invalid_params_is_jsonrpc_error() -> None:
    # fhir_export without a case record is a ValueError from the handler.
    response = _tools_call("fhir_export", {})
    assert response["error"]["code"] == -32602


def test_mcp_main_reads_stdin_lines_and_skips_notifications(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    stdin = io.StringIO(
        "\n".join(
            [
                json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}),
                json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
                "",
            ]
        )
        + "\n"
    )
    stdout = io.StringIO()
    monkeypatch.setattr(sys, "stdin", stdin)
    monkeypatch.setattr(sys, "stdout", stdout)
    mcp_server.main()
    lines = [line for line in stdout.getvalue().splitlines() if line.strip()]
    assert len(lines) == 2
    first = json.loads(lines[0])
    assert first["result"]["serverInfo"]["name"] == "dirgha-crew-mcp"
    second = json.loads(lines[1])
    assert {tool["name"] for tool in second["result"]["tools"]} >= {"lokahi_screen"}


# --- HTTP bridge ---------------------------------------------------------------


def test_http_health_crew_run_and_tools_call(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.delenv("DIRGHA_CREW_RUN_MODE", raising=False)
    server = http_server.create_server("127.0.0.1", 0)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def request(method: str, path: str, body: object = None, raw: bytes | None = None):
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            headers = {"Content-Type": "application/json"} if data is not None else {}
            conn.request(method, path, body=data, headers=headers)
            response = conn.getresponse()
            payload = response.read()
            return response.status, (json.loads(payload) if payload else None)
        finally:
            conn.close()

    try:
        # GET /health
        status, body = request("GET", "/health")
        assert status == 200
        assert body == {
            "status": "ok",
            "crew": "dirgha-crew",
            "agents": [
                "frontline_voice",
                "safety_supervisor",
                "privacy_redaction",
                "clinical_brief",
            ],
            "rule14": True,
            "guardrail": "ok",
            "runMode": "offline",
        }

        # POST /v1/crew/run -- emergency chest-pain short-circuit.
        status, body = request(
            "POST",
            "/v1/crew/run",
            {"transcript": "patient says they are fine", "answers": {"q_chest_pain": "yes"}},
        )
        assert status == 200
        assert body["short_circuited"] is True
        assert body["routing"]["action"] == "emergency"
        assert body["routing"]["dialTarget"] == "tel:112"
        assert body["screen"]["state"] == "triggered"
        assert body["brief"] == {}
        assert body["redacted"] == {}

        # POST /v1/crew/run -- routine redaction + brief flow.
        status, body = request(
            "POST",
            "/v1/crew/run",
            {
                "transcript": "patient 9876543210 reports fever",
                "spans": [
                    {"questionId": "q_breathing", "answer": "no", "startOffset": 0, "endOffset": 3}
                ],
            },
        )
        assert status == 200
        assert body["short_circuited"] is False
        assert "[PHONE]" in body["redacted"]["redacted"]
        assert body["brief"]["label"] == "AI-drafted"

        # Invalid crew payloads fail cleanly with 400.
        status, _body = request("POST", "/v1/crew/run", {"spans": []})
        assert status == 400
        status, _body = request("POST", "/v1/crew/run", raw=b"{not json")
        assert status == 400

        # POST /v1/tools/call -- allow.
        status, body = request(
            "POST",
            "/v1/tools/call",
            {"name": "arniko_redact", "arguments": {"text": "call 9876543210"}},
        )
        assert status == 200
        assert body["redacted"] == "call [PHONE]"

        status, body = request(
            "POST",
            "/v1/tools/call",
            {"tool": "lokahi_screen", "args": {"text": "routine follow-up"}},
        )
        assert status == 200
        assert body["screened"] is True

        # POST /v1/tools/call -- Rule 14 refusals are 403 decisions.
        status, body = request(
            "POST", "/v1/tools/call", {"name": "diagnose", "arguments": {"text": "fever"}}
        )
        assert status == 403
        assert body["refused"] is True
        assert body["tool"] == "diagnose"
        assert body["verdict"] == "DENY"
        assert body["reason"] == "rule14_prohibited"
        # Additive guard keys (PR2): twin also refuses the prohibited stem.
        assert body["guardDecision"] == "refuse"
        assert body["guardReasons"][0] == "prohibited_action"

        status, body = request(
            "POST",
            "/v1/tools/call",
            {"name": "emit_medication_request", "arguments": {"caseRef": "case-1"}},
        )
        assert status == 403
        assert body["refused"] is True
        assert body["verdict"] == "REQUIRE_ED25519_APPROVAL"
        assert body["reason"] == "approval_missing_or_invalid"

        status, body = request(
            "POST", "/v1/tools/call", {"name": "wire_transfer", "arguments": {"amount": 1}}
        )
        assert status == 403
        assert body["reason"] == "unknown_tool"

        # Oversized bodies are rejected with 413.
        oversized = json.dumps({"name": "arniko_redact", "arguments": {"text": "x" * (300 * 1024)}}).encode(
            "utf-8"
        )
        status, _body = request("POST", "/v1/tools/call", raw=oversized)
        assert status == 413

        # Unknown routes are a clean JSON 404.
        status, _body = request("GET", "/nope")
        assert status == 404
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_http_bearer_auth_required_only_when_token_configured(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import pytest

    monkeypatch.delenv("DIRGHA_CREW_RUN_MODE", raising=False)
    monkeypatch.setenv("DIRGHA_CREW_AUTH_TOKEN", "env-secret")
    server = http_server.create_server("127.0.0.1", 0)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def post(headers: dict) -> tuple:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            conn.request(
                "POST",
                "/v1/tools/call",
                body=json.dumps({"tool": "lokahi_screen", "args": {"text": "routine follow-up"}}),
                headers={"Content-Type": "application/json", **headers},
            )
            response = conn.getresponse()
            payload = response.read()
            return response.status, (json.loads(payload) if payload else None)
        finally:
            conn.close()

    try:
        # Liveness stays open; data routes need the configured bearer token.
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            conn.request("GET", "/health")
            assert conn.getresponse().status == 200
        finally:
            conn.close()
        status, body = post({})
        assert status == 401
        assert body["error"] == "unauthorized"
        status, _body = post({"Authorization": "Bearer wrong-secret"})
        assert status == 401
        status, _body = post({"Authorization": "Basic env-secret"})
        assert status == 401
        status, body = post({"Authorization": "Bearer env-secret"})
        assert status == 200
        assert body["screened"] is True
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)

    # Half-configured TLS refuses startup instead of serving plaintext.
    with pytest.raises(ValueError):
        http_server.create_server("127.0.0.1", 0, tls_cert_file="cert.pem")
    with pytest.raises(ValueError):
        http_server.create_server("127.0.0.1", 0, tls_key_file="key.pem")
