"""X12: live ADK Runner path — fixture-model parity with the offline runner.

The fixture LLM plays one governed tool call then a final text per agent, so
the real ADK SequentialAgent/Runner wiring (governance_gate callback, session
state forwarding, wrapper `call_tool`) is exercised offline with no key and
no network. Parity assertions compare every governed field of `run_live`
against `run_offline` for the same inputs; model free-text is discarded by
design, so only names/counts in the additive `live` diagnostics may differ.
"""

from __future__ import annotations

import http.client
import json
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import agents, guardrail, http_server, runner, tools  # noqa: E402
from dirgha_crew.runner import ProposedAction  # noqa: E402

_CALLS: list[frozenset] = []
_SEEN: dict[frozenset, int] = {}
_MARKER = "synthetic-secret-marker-do-not-leak"


def _reset_calls() -> None:
    _CALLS.clear()
    _SEEN.clear()


@pytest.fixture(autouse=True)
def _fresh_calls():
    _reset_calls()
    yield
    _reset_calls()


def _make_fake_llm_class():
    from google.adk.models import BaseLlm, LlmResponse
    from google.genai import types

    class _FakeLlm(BaseLlm):
        """One tool call per agent toolset, then a final text. Records calls globally."""

        model: str = "fixture-live-model"

        @classmethod
        def supported_models(cls):
            return ["fixture-live-model"]

        async def generate_content_async(self, llm_request, stream=False):  # noqa: ANN001 - ADK signature
            available = dict(getattr(llm_request, "tools_dict", {}) or {})
            key = frozenset(available)
            _CALLS.append(key)
            _SEEN[key] = _SEEN.get(key, 0) + 1
            priority = [
                "screen_transcript",
                "redact_identifiers",
                "draft_brief",
                "read_case",
                "read_transcript",
                "export_fhir_bundle",
            ]
            args_by_tool = {
                "screen_transcript": {"text": "synthetic routine follow-up"},
                "redact_identifiers": {"text": "synthetic routine follow-up"},
                "draft_brief": {"spans": []},
                "read_case": {"case_id": "case-1"},
                "read_transcript": {"case_id": "case-1", "transcript": "synthetic", "spans": []},
                "export_fhir_bundle": {},
            }
            if _SEEN[key] == 1 and available:
                name = next((n for n in priority if n in available), sorted(available)[0])
                yield LlmResponse(
                    content=types.Content(
                        role="model",
                        parts=[
                            types.Part(
                                function_call=types.FunctionCall(
                                    name=name, args=args_by_tool.get(name, {})
                                )
                            )
                        ],
                    )
                )
            else:
                yield LlmResponse(
                    content=types.Content(
                        role="model", parts=[types.Part(text="fixture complete")]
                    )
                )

    return _FakeLlm


def _make_exploding_llm_class():
    from google.adk.models import BaseLlm

    class _ExplodingLlm(BaseLlm):
        model: str = "fixture-exploding-model"

        @classmethod
        def supported_models(cls):
            return ["fixture-exploding-model"]

        async def generate_content_async(self, llm_request, stream=False):  # noqa: ANN001 - ADK signature
            raise RuntimeError(_MARKER)
            yield  # unreachable; makes this an async generator like the real API

    return _ExplodingLlm


def _assert_parity(fake, **kwargs):
    offline = runner.run_offline(**kwargs)
    _reset_calls()
    live = runner.run_live(model=fake, **kwargs)
    for field_name in (
        "transcript",
        "redacted",
        "brief",
        "allowed",
        "refused",
        "screen",
        "routing",
        "short_circuited",
    ):
        assert getattr(live, field_name) == getattr(offline, field_name), field_name
    return offline, live


# --- run-mode resolution -------------------------------------------------------


def test_resolve_run_mode_defaults_offline_and_accepts_live(monkeypatch):
    monkeypatch.delenv("DIRGHA_CREW_RUN_MODE", raising=False)
    assert runner.resolve_run_mode() == "offline"
    assert runner.resolve_run_mode("") == "offline"
    assert runner.resolve_run_mode(" Offline ") == "offline"
    assert runner.resolve_run_mode("live") == "live"
    monkeypatch.setenv("DIRGHA_CREW_RUN_MODE", "live")
    assert runner.resolve_run_mode() == "live"
    monkeypatch.setenv("DIRGHA_CREW_RUN_MODE", "bogus")
    with pytest.raises(ValueError):
        runner.resolve_run_mode()


def test_create_server_invalid_run_mode_fails_fast_without_binding(monkeypatch):
    monkeypatch.setenv("DIRGHA_CREW_RUN_MODE", "bogus")
    with pytest.raises(ValueError):
        http_server.create_server("127.0.0.1", 0)
    with pytest.raises(ValueError):
        http_server.create_server("127.0.0.1", 0, run_mode="turbo")


# --- agent wrappers forward server session state -------------------------------


def test_agent_wrappers_forward_server_guard_context_from_state():
    allow_ctx = SimpleNamespace(
        state={
            "guard_context": {
                "source": "clinician",
                "redFlagState": "negative_by_explicit_answer",
                "packReview": "reviewed",
                "consent": {"mic": True, "camera": True, "cloud": True, "research": True},
            },
            "trusted_public_keys": [],
            "clinician_approval": None,
        }
    )
    result = agents.read_case("case-1", tool_context=allow_ctx)
    assert result == {"caseRef": "case-1"}  # clean allow: no _guard annotation

    triggered_ctx = SimpleNamespace(
        state={
            "guard_context": {
                "source": "model_draft",
                "redFlagState": "triggered",
                "packReview": "machine_draft",
                "consent": {"mic": False, "camera": False, "cloud": False, "research": False},
            }
        }
    )
    with pytest.raises(tools.ToolRefused):
        agents.read_case("case-1", tool_context=triggered_ctx)

    # No tool context (direct call): fail-closed default still annotates drafts.
    defaulted = agents.read_case("case-1")
    assert defaulted["_guard"] == "clinician_review"


def test_build_root_agent_on_fixture_model_keeps_gate_and_order():
    fake = _make_fake_llm_class()()
    root = agents.build_root_agent(fake)
    assert [a.name for a in root.sub_agents] == [
        "frontline_voice",
        "safety_supervisor",
        "privacy_redaction",
        "clinical_brief",
    ]
    for agent in root.sub_agents:
        assert agent.before_tool_callback is agents.governance_gate


# --- parity: offline vs live (fixture model) -----------------------------------


def test_live_parity_routine_redact_and_brief():
    fake = _make_fake_llm_class()()
    _offline, live = _assert_parity(
        fake,
        transcript="patient 9876543210 reports fever; Aadhaar 1234 5678 9012 on file",
        spans=[{"questionId": "q_breathing", "answer": "no", "startOffset": 0, "endOffset": 3}],
    )
    assert live.live["mode"] == "live"
    assert live.live["invoked"] is True
    assert live.live["model"] == "fixture-live-model"
    assert live.live["agents"] == [
        "frontline_voice",
        "safety_supervisor",
        "privacy_redaction",
        "clinical_brief",
    ]
    assert set(live.live["toolCalls"]) >= {
        "screen_transcript",
        "redact_identifiers",
        "draft_brief",
    }
    assert len(_CALLS) >= 8  # tool call + final text per agent, minimum


def test_live_parity_actions_allowed_and_refused_identically():
    fake = _make_fake_llm_class()()
    _offline, live = _assert_parity(
        fake,
        transcript="routine follow-up",
        actions=[
            ProposedAction("read_case", {"id": "case-1"}),
            ProposedAction("create_reminder", {"patientRef": "case-1"}),
        ],
    )
    assert [r["tool"] for r in live.allowed] == ["read_case"]
    assert [r["tool"] for r in live.refused] == ["create_reminder"]
    # Derived context has no consents granted, so the reminder stem refuses
    # outright (identical offline/live — parity above is the real assertion).
    assert live.refused[0]["guardDecision"] == "refuse"


def test_live_emergency_short_circuits_with_no_model_call():
    fake = _make_fake_llm_class()()
    _offline, live = _assert_parity(
        fake,
        transcript="patient says they are fine",
        answers={"q_chest_pain": "yes"},
        actions=[ProposedAction("read_case", {"id": "case-1"})],
    )
    assert live.short_circuited is True
    assert _CALLS == []
    assert live.live == {
        "mode": "live",
        "invoked": False,
        "reason": "emergency_short_circuit",
    }


def test_live_table_failure_refuses_before_any_model_call(monkeypatch):
    def broken():
        raise guardrail.GuardrailTableError("guardrail_table_unavailable", "table broken")

    monkeypatch.setattr(guardrail, "_load_table", broken)
    fake = _make_fake_llm_class()()
    with pytest.raises(tools.ToolRefused):
        runner.run_live("routine follow-up", model=fake)
    assert _CALLS == []

    # Emergency routing still precedes the guard (and the model) when broken.
    run = runner.run_live(
        "patient says they are fine",
        answers={"q_chest_pain": "yes"},
        model=fake,
    )
    assert run.short_circuited is True
    assert _CALLS == []


def test_live_model_failure_raises_typed_error_without_leaking_text():
    fake = _make_exploding_llm_class()()
    with pytest.raises(runner.LiveRunnerError) as caught:
        runner.run_live("routine follow-up", model=fake)
    assert _MARKER not in str(caught.value)
    assert str(caught.value) in {
        "crew_live_event_error",
        "crew_live_runner_failed",
        "crew_live_timeout",
    }


# --- HTTP dispatch ---------------------------------------------------------------


def _http_request(port, method, path, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        conn.request(method, path, body=data, headers={"Content-Type": "application/json"} if data else {})
        response = conn.getresponse()
        payload = response.read()
        return response.status, (json.loads(payload) if payload else None)
    finally:
        conn.close()


def _serve(server):
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return thread


def test_http_live_mode_dispatch_health_and_emergency(monkeypatch):
    monkeypatch.delenv("DIRGHA_CREW_RUN_MODE", raising=False)
    fake = _make_fake_llm_class()()
    server = http_server.create_server("127.0.0.1", 0, run_mode="live", live_model=fake)
    port = server.server_address[1]
    thread = _serve(server)
    try:
        status, body = _http_request(port, "GET", "/health")
        assert status == 200
        assert body["runMode"] == "live"
        assert body["guardrail"] == "ok"

        status, body = _http_request(
            port, "POST", "/v1/crew/run", {"transcript": "patient 9876543210 reports fever"}
        )
        assert status == 200
        assert body["live"]["mode"] == "live"
        assert body["live"]["invoked"] is True
        assert body["live"]["agents"] == [
            "frontline_voice",
            "safety_supervisor",
            "privacy_redaction",
            "clinical_brief",
        ]
        assert "[PHONE]" in body["redacted"]["redacted"]
        assert body["brief"]["label"] == "AI-drafted"

        _reset_calls()
        status, body = _http_request(
            port,
            "POST",
            "/v1/crew/run",
            {"transcript": "patient says they are fine", "answers": {"q_chest_pain": "yes"}},
        )
        assert status == 200
        assert body["short_circuited"] is True
        assert body["live"]["invoked"] is False
        assert _CALLS == []
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_http_live_failure_is_typed_502_without_leak(monkeypatch):
    monkeypatch.delenv("DIRGHA_CREW_RUN_MODE", raising=False)
    fake = _make_exploding_llm_class()()
    server = http_server.create_server("127.0.0.1", 0, run_mode="live", live_model=fake)
    port = server.server_address[1]
    thread = _serve(server)
    try:
        status, body = _http_request(
            port, "POST", "/v1/crew/run", {"transcript": "routine follow-up"}
        )
        assert status == 502
        assert body == {"error": "crew_live_failed", "message": "live crew run failed"}
        assert _MARKER not in json.dumps(body)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
