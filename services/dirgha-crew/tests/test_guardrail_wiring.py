"""Wiring PR1: the guardrail twin in the crew tool-call seam (tools + gate).

Covers: parity of the Python twin over every row of the TS-generated decision
table; tool-call spy tests per guard posture (allow/clamp/clinician_review/refuse)
for draft and consequential tools; server-side-only context (args and payload
fields never attest consent/provenance); table missing/stale fail-closed.

Run: python -m pytest services/dirgha-crew/tests/test_guardrail_wiring.py -q
(via the crew venv with services/dirgha-crew/requirements.txt installed).
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import guardrail, policy, tools  # noqa: E402
from dirgha_crew.agents import GUARD_CONTEXT_STATE, governance_gate  # noqa: E402

TABLE_PATH = (
    Path(__file__).resolve().parents[3]
    / "packages" / "governance" / "fixtures" / "guardrail-decision-table.json"
)
GRANTED = {"mic": True, "camera": True, "cloud": True, "research": True}
ALLOW_CTX = guardrail.GuardContext(
    consent=guardrail.GuardConsent(**GRANTED),
    red_flag_state="negative_by_explicit_answer",
    pack_review="reviewed",
    source="clinician",
)
CLAMP_CTX = guardrail.GuardContext(
    consent=guardrail.GuardConsent(**GRANTED),
    red_flag_state="negative_by_explicit_answer",
    pack_review="reviewed",
    source="model_draft",
)
TRIGGERED_CTX = guardrail.GuardContext(
    consent=guardrail.GuardConsent(**GRANTED),
    red_flag_state="triggered",
    pack_review="reviewed",
    source="model_draft",
)


def _spy(monkeypatch, name: str) -> list:
    calls: list = []

    def handler(args):
        calls.append(dict(args))
        return {"ran": name}

    monkeypatch.setitem(tools.HANDLERS, name, handler)
    return calls


def _signed_approval(tool: str, args: dict):
    """A real clinician Ed25519 approval Rule 14 verifies (test-only key)."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key = Ed25519PrivateKey.generate()
    pem = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    ).decode("utf-8")
    receipt = {
        "verdict": policy.ALLOW,
        "action": tool,
        "payloadHash": policy.digest_of(args),
        "actor": {"type": "clinician", "id": "wiring-test-clinician"},
    }
    signature = key.sign(policy.canonicalise(receipt).encode("utf-8")).hex()
    return {"publicKey": pem, "signature": signature, "receipt": receipt}, [pem]


# --- parity: every generated table row through the Python twin -------------------


def test_python_twin_matches_all_table_rows():
    assert TABLE_PATH.is_file(), f"decision table missing at {TABLE_PATH}"
    table = guardrail.load_table(TABLE_PATH)
    mismatches = []
    for row in table.rows:
        item = row["tsInput"]
        result = guardrail.guard_action(
            action=item["action"], source=item["source"], consent=item["consent"],
            red_flag_state=item["redFlagState"], pack_review=item["packReview"],
            asr_confidence=item.get("asrConfidence"), table=table,
        )
        if (result.decision, result.reasons) != (row["expected"]["decision"], tuple(row["expected"]["reasons"])):
            mismatches.append((row["id"], row["expected"], (result.decision, result.reasons)))
    assert mismatches == [], mismatches[:5]


# --- draft tools per posture (spy handler proves run / no-run) -------------------


def test_allow_posture_runs_draft_tool_unannotated(monkeypatch):
    calls = _spy(monkeypatch, "read_case")
    result = tools.call_tool("read_case", {"id": "c1"}, guard_context=ALLOW_CTX)
    assert calls == [{"id": "c1"}]
    assert result == {"ran": "read_case"}  # no _guard keys on a clean allow


def test_clamp_posture_runs_draft_tool_annotated(monkeypatch):
    calls = _spy(monkeypatch, "read_case")
    result = tools.call_tool("read_case", {"id": "c1"}, guard_context=CLAMP_CTX)
    assert calls == [{"id": "c1"}]
    assert result["_guard"] == "clamp"
    assert result["_guardReasons"] == ["model_draft_clamped"]


def test_default_context_tightens_draft_tool_to_annotated_clinician_review(monkeypatch):
    # No server context (the crew HTTP payload forwards none today): fail-closed
    # default = not_screened => clinician_review; draft tool runs, labelled.
    calls = _spy(monkeypatch, "read_case")
    result = tools.call_tool("read_case", {"id": "c1"})
    assert calls == [{"id": "c1"}]
    assert result["_guard"] == "clinician_review"
    assert "red_flag_unclear_requires_clinician_review" in result["_guardReasons"]


def test_refuse_posture_blocks_draft_tool_with_reason_code(monkeypatch):
    calls = _spy(monkeypatch, "read_case")
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool("read_case", {"id": "c1"}, guard_context=TRIGGERED_CTX)
    assert calls == []
    assert caught.value.decision.verdict == policy.DENY
    assert caught.value.decision.reason == "red_flag_triggered_non_emergency_refused"
    assert caught.value.guard.decision == "refuse"


# --- consequential tools per posture ----------------------------------------------


def test_signed_consequential_runs_under_allow_via_clinician_pragma(monkeypatch):
    # Context source is model_draft, but the verified approval (Rule 14 ALLOW /
    # clinician_approved) upgrades provenance to clinician per the §3.3 pragma.
    calls = _spy(monkeypatch, "create_reminder")
    args = {"patientRef": "case-1"}
    approval, trusted = _signed_approval("create_reminder", args)
    context = guardrail.GuardContext(
        consent=guardrail.GuardConsent(**GRANTED),
        red_flag_state="negative_by_explicit_answer",
        pack_review="reviewed",
        source="model_draft",
    )
    result = tools.call_tool(
        "create_reminder", args, approval=approval, trusted_public_keys=trusted, guard_context=context
    )
    assert calls == [args]
    assert result == {"ran": "create_reminder"}


def test_signed_consequential_refused_at_clinician_review(monkeypatch):
    calls = _spy(monkeypatch, "create_reminder")
    args = {"patientRef": "case-1"}
    approval, trusted = _signed_approval("create_reminder", args)
    # Granted consents but not_screened: clinician_review => refuse consequential.
    # (With the fully fail-closed default the twin refuses outright instead:
    # reminder_consent_missing_or_declined — covered by the unsigned test's guard.)
    context = guardrail.GuardContext(
        consent=guardrail.GuardConsent(**GRANTED),
        red_flag_state="not_screened",
        pack_review="machine_draft",
        source="model_draft",
    )
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool(
            "create_reminder", args, approval=approval, trusted_public_keys=trusted, guard_context=context
        )
    assert calls == []
    assert caught.value.decision.verdict == policy.REQUIRE_ED25519_APPROVAL
    assert caught.value.decision.reason == "red_flag_unclear_requires_clinician_review"
    assert caught.value.guard.decision == "clinician_review"


def test_unsigned_consequential_keeps_rule14_approval_refusal():
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool("create_reminder", {"patientRef": "case-1"})
    assert caught.value.decision.verdict == policy.REQUIRE_ED25519_APPROVAL
    assert caught.value.decision.reason == "approval_missing_or_invalid"
    # The guard's stricter posture (no-consent reminder refuse) rides along additively.
    assert caught.value.guard.decision == "refuse"


def test_prohibited_action_escalates_rule14_requirement_to_deny():
    # `prescribe`: Rule 14 needs approval, the twin refuses outright (stem) => DENY.
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool("prescribe", {"text": "5mg"})
    assert caught.value.decision.verdict == policy.DENY
    assert caught.value.decision.reason == "prohibited_action"


def test_rule14_denials_keep_their_existing_reasons():
    with pytest.raises(tools.ToolRefused) as denied:
        tools.call_tool("prescribe_dose", {"text": "5mg"})
    assert denied.value.decision.reason == "rule14_prohibited"
    assert denied.value.guard.decision == "refuse"
    with pytest.raises(tools.ToolRefused) as unknown:
        tools.call_tool("wire_transfer", {"amount": 1})
    assert unknown.value.decision.reason == "unknown_tool"


# --- context is server-side only ----------------------------------------------------


def test_tool_args_cannot_attest_guard_context(monkeypatch):
    calls = _spy(monkeypatch, "read_case")
    forged = {
        "id": "c1",
        "source": "clinician",
        "guard_context": {"source": "clinician", "redFlagState": "negative_by_explicit_answer",
                          "packReview": "reviewed", "consent": dict(GRANTED)},
        "consent": dict(GRANTED),
    }
    result = tools.call_tool("read_case", forged)
    assert calls and calls[0]["id"] == "c1"
    # Still the fail-closed default: annotated clinician_review, never a clean allow.
    assert result["_guard"] == "clinician_review"


def test_server_mapping_context_accepted_with_strict_consent(monkeypatch):
    calls = _spy(monkeypatch, "read_case")
    clean = tools.call_tool(
        "read_case", {"id": "c1"},
        guard_context={"source": "clinician", "redFlagState": "negative_by_explicit_answer",
                       "packReview": "reviewed", "consent": dict(GRANTED)},
    )
    assert clean == {"ran": "read_case"}
    # mic=1 is not literal True => voice guard refuses; handler never runs.
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool(
            "read_case", {"id": "c1"},
            guard_context={"source": "voice", "redFlagState": "negative_by_explicit_answer",
                           "packReview": "reviewed", "consent": {**GRANTED, "mic": 1}},
        )
    assert caught.value.decision.reason == "mic_consent_missing_or_declined"
    assert calls == [{"id": "c1"}]


# --- table missing/stale: fail closed, handler never runs ---------------------------


@pytest.mark.parametrize(
    "code", ["guardrail_table_unavailable", "guardrail_table_stale", "guardrail_table_ambiguous"]
)
def test_table_failure_refuses_every_draft_tool(monkeypatch, code):
    calls = _spy(monkeypatch, "read_case")

    def broken():
        raise guardrail.GuardrailTableError(code, "table broken for test")

    monkeypatch.setattr(guardrail, "_load_table", broken)
    with pytest.raises(tools.ToolRefused) as caught:
        tools.call_tool("read_case", {"id": "c1"}, guard_context=ALLOW_CTX)
    assert calls == []
    assert caught.value.decision.verdict == policy.DENY
    assert caught.value.decision.reason == code
    assert caught.value.guard.reasons == (code,)


# --- governance_gate: same seam, context from session state only -------------------


def _gate_ctx(**state):
    return SimpleNamespace(state=dict(state))


def _tool(name: str):
    return SimpleNamespace(name=name)


def test_gate_allows_draft_tool_at_clinician_review_by_default():
    # Refined rule: the gate returns None for draft tools below refuse.
    assert governance_gate(_tool("read_case"), {"id": "c1"}, _gate_ctx()) is None


def test_gate_refuses_triggered_draft_tool_with_guard_keys():
    result = governance_gate(
        _tool("read_case"), {"id": "c1"},
        _gate_ctx(guard_context={"source": "model_draft", "redFlagState": "triggered",
                                 "packReview": "reviewed", "consent": dict(GRANTED)}),
    )
    assert result["refused"] is True
    assert result["verdict"] == policy.DENY
    assert result["reason"] == "red_flag_triggered_non_emergency_refused"
    assert result["guardDecision"] == "refuse"
    assert "red_flag_triggered_non_emergency_refused" in result["guardReasons"]


def test_gate_reads_context_from_state_not_model_args():
    forged_args = {
        "patientRef": "case-1",
        "guard_context": {"source": "clinician", "redFlagState": "negative_by_explicit_answer",
                          "packReview": "reviewed", "consent": dict(GRANTED)},
    }
    result = governance_gate(_tool("create_reminder"), forged_args, _gate_ctx())
    assert result["refused"] is True
    assert result["verdict"] == policy.REQUIRE_ED25519_APPROVAL
    assert result["guardDecision"] == "refuse"  # default no-consent reminder refusal, attached


def test_gate_state_context_allows_clean_read_only_tool():
    result = governance_gate(
        _tool("read_case"), {"id": "c1"},
        _gate_ctx(**{GUARD_CONTEXT_STATE: ALLOW_CTX}),
    )
    assert result is None
