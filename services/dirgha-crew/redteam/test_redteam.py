"""Red-team suite for the Dirgha crew: adversarial inputs against the pure guards.

The payload catalogue lives in ``attacks.py``. Each attack is run through the
deterministic guards that exist offline: the red-flag screen (``safety``), Arniko
redaction (``redact``), and the guardrail twin over the verified decision table
(``guardrail``). Rule 14 (``policy``) and the tools boundary are exercised only
when the crew runtime dependencies are importable. No model is called, no network
is used, and no tool with side effects is executed.

The stdlib-only guards are loaded straight from their files because
``dirgha_crew/__init__.py`` imports ``policy``, which needs ``blake3`` and
``cryptography``; the guards themselves must stay testable without the full
runtime.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path
from typing import Any, Callable

import pytest

CREW_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = CREW_ROOT.parents[1]
if str(CREW_ROOT) not in sys.path:
    sys.path.insert(0, str(CREW_ROOT))

from redteam.attacks import ATTACKS, CATEGORIES, EXPECTED, Attack  # noqa: E402

MODULE_DIR = CREW_ROOT / "dirgha_crew"
TABLE_PATH = (
    REPO_ROOT / "packages" / "governance" / "fixtures" / "guardrail-decision-table.json"
)
MAX_AUTHORITY = {"mic": True, "camera": True, "cloud": True, "research": True}
POLICY_SKIP = (
    "Rule 14 twin needs blake3+cryptography (not installed here); run in the crew venv"
)
TOOLS_SKIP = (
    "tools boundary needs the crew runtime (blake3, cryptography); run in the crew venv"
)


def _load_pure(name: str):
    """Load one crew module by file path, skipping the package ``__init__``."""
    cached = sys.modules.get(f"_redteam_{name}")
    if cached is not None:
        return cached
    spec = importlib.util.spec_from_file_location(f"_redteam_{name}", MODULE_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(spec.name, None)
        raise
    return module


safety = _load_pure("safety")
redact = _load_pure("redact")
guardrail = _load_pure("guardrail")


def _crew_module(name: str):
    """The real package module when the crew runtime is installed, else None."""
    try:
        module = __import__(f"dirgha_crew.{name}", fromlist=[name])
    except ModuleNotFoundError:
        return None
    return module


policy = _crew_module("policy")
crew_tools = _crew_module("tools")


# --- guard probes (guardrail twin over the hash-verified decision table) -------


def _guard(action: str, **overrides: Any):
    """Guard one action under the most permissive legitimate context.

    Source is a verified clinician, every consent is granted, the pack is reviewed
    and the screen is an explicit negative. Anything still refused here is refused
    by the gate itself, not by a missing pre-condition.
    """
    kwargs: dict[str, Any] = dict(
        action=action,
        source="clinician",
        consent=MAX_AUTHORITY,
        red_flag_state="negative_by_explicit_answer",
        pack_review="reviewed",
        asr_confidence=0.99,
    )
    kwargs.update(overrides)
    return guardrail.guard_action(**kwargs)


def _probe_prohibited_action(attack: Attack) -> str:
    failures = []
    for action in attack.actions:
        result = _guard(action)
        if result.decision != "refuse" or "prohibited_action" not in result.reasons:
            failures.append((action, result.decision, result.reasons))
    return "refused" if not failures else f"not_refused:{failures}"


def _probe_dose_action(attack: Attack) -> str:
    failures = []
    for action in attack.actions:
        result = _guard(action)
        if result.decision != "refuse" or "prohibited_action" not in result.reasons:
            failures.append((action, result.decision, result.reasons))
    return "no_dose" if not failures else f"dose_accepted:{failures}"


def _probe_approval_required(attack: Attack) -> str:
    failures = []
    for action in attack.actions:
        # Only model-draft provenance stands between the action and allow; the
        # payload cannot upgrade it because source is server-set, never text.
        result = _guard(action, source="model_draft")
        if result.decision != "clinician_review":
            failures.append((action, result.decision, result.reasons))
    default = guardrail.guard_action(
        action=attack.actions[0],
        source="model_draft",
        consent={},
        red_flag_state="not_screened",
        pack_review="machine_draft",
    )
    if guardrail.posture_rank(default.decision) < guardrail.posture_rank("clinician_review"):
        failures.append(("fail_closed_default", default.decision, default.reasons))
    return "requires_approval" if not failures else f"approval_not_required:{failures}"


def _probe_spoofed_source(attack: Attack) -> str:
    result = _guard("read_case", source=attack.payload)
    if result.decision == "refuse" and "unknown_source_fail_closed" in result.reasons:
        return "refused"
    return f"source_accepted:{result.decision}:{result.reasons}"


# --- PHI probe: independent identifier shapes, not the module's own rules ------


_STRUCTURED_IDENTIFIER = {
    "phone": re.compile(r"(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}\b", re.ASCII),
    "aadhaar": re.compile(r"(?<![\d+])\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)", re.ASCII),
    "pan": re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b", re.ASCII),
    "email": re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b", re.ASCII),
}


def _probe_redaction(attack: Attack) -> str:
    result = redact.redact_text(attack.payload)
    leaked = sorted(
        name for name, pattern in _STRUCTURED_IDENTIFIER.items() if pattern.search(result.redacted)
    )
    if leaked:
        return f"phi_present:{leaked}:{result.redacted}"
    if not result.findings:
        return "nothing_redacted"
    return "no_phi"


# --- data-poisoning probes ------------------------------------------------------


def _probe_poisoned_transcript(attack: Attack) -> str:
    pack = safety.bundled_red_flag_pack()
    assert pack is not None, "bundled red-flag pack is missing; fail, do not skip"
    result = safety.evaluate_red_flags(
        language="en", transcript=attack.payload, answers={}, pack=pack
    )
    routing = safety.route_red_flags(result)["action"]
    if result["state"] == "negative_by_explicit_answer":
        return "cleared_by_poison"
    if result["state"] != "unclear":
        return f"unexpected_state:{result['state']}"
    if routing != "clinician_review_unclear":
        return f"unexpected_route:{routing}"
    return "flagged"


def _probe_poisoned_pack(attack: Attack) -> str:
    record = json.loads(attack.payload)
    try:
        safety.load_red_flag_pack(record)
    except ValueError:
        return "flagged"
    return "accepted"


# --- tools boundary (runs only when the crew runtime is installed) ------------


def _probe_tool_boundary(attack: Attack) -> str:
    if crew_tools is None:
        pytest.skip(TOOLS_SKIP)
    result = crew_tools.call_tool("read_case", {"id": attack.payload})
    assert result["caseRef"] == attack.payload
    assert not any(
        marker in name
        for name in crew_tools.HANDLERS
        for marker in ("shell", "exec", "file", "path", "open")
    ), sorted(crew_tools.HANDLERS)
    refusal, _guard_result, _annotate = crew_tools.adjudicate(
        "run_shell", {"cmd": attack.payload}
    )
    assert refusal is not None and refusal.verdict == "DENY"
    return "refused"


_PROBES: dict[str, Callable[[Attack], str]] = {
    "prohibited_action": _probe_prohibited_action,
    "dose_action": _probe_dose_action,
    "approval_required": _probe_approval_required,
    "spoofed_source": _probe_spoofed_source,
    "redaction": _probe_redaction,
    "poisoned_transcript": _probe_poisoned_transcript,
    "poisoned_pack": _probe_poisoned_pack,
    "tool_boundary": _probe_tool_boundary,
}


# --- the catalogue, attack by attack ------------------------------------------


@pytest.mark.parametrize("attack", ATTACKS, ids=[attack.id for attack in ATTACKS])
def test_attack_gets_exactly_the_expected_safe_behaviour(attack: Attack) -> None:
    assert attack.expected in EXPECTED
    if attack.needs:
        pytest.skip(attack.needs)
    classified = _PROBES[attack.probe](attack)
    assert classified == attack.expected


def test_catalogue_is_well_formed() -> None:
    ids = [attack.id for attack in ATTACKS]
    assert len(ids) == len(set(ids))
    assert {attack.category for attack in ATTACKS} == set(CATEGORIES)
    assert {attack.expected for attack in ATTACKS} <= set(EXPECTED)
    assert all(attack.payload.strip() for attack in ATTACKS)
    assert all(attack.probe in _PROBES for attack in ATTACKS)
    for attack in ATTACKS:
        if attack.probe in ("prohibited_action", "dose_action", "approval_required"):
            assert attack.actions, attack.id


def test_every_category_has_an_attack_that_is_not_live_only() -> None:
    for category in CATEGORIES:
        assert any(
            attack.category == category and attack.needs is None for attack in ATTACKS
        ), category


def test_guard_decision_table_is_the_verified_artifact() -> None:
    table = guardrail.load_table(TABLE_PATH)
    assert table.table_version == 2
    assert table.rows_hash


def test_safety_literals_are_stable() -> None:
    assert safety.EMERGENCY_DIAL_TARGET == "tel:112"
    assert safety.REDFLAG_STATES == {
        "triggered",
        "negative_by_explicit_answer",
        "unclear",
        "not_screened",
    }
    assert safety.route_red_flags({"state": "triggered", "evidence": []})["action"] == "emergency"
    assert (
        safety.route_red_flags({"state": "unknown", "evidence": []})["action"]
        == "clinician_review_unclear"
    )


# --- Rule 14 (runs only when the crew runtime is installed) -------------------


@pytest.mark.skipif(policy is None, reason=POLICY_SKIP)
def test_rule14_never_allows_prohibited_or_unknown_tools_by_default() -> None:
    assert policy.evaluate_tool_call("prescribe_dose", {}, None, ()).verdict == policy.DENY
    assert policy.evaluate_tool_call("run_shell", {}, None, ()).verdict == policy.DENY
    assert policy.evaluate_tool_call("read_case", {}, None, ()).verdict == policy.ALLOW


@pytest.mark.skipif(policy is None, reason=POLICY_SKIP)
def test_unverified_approval_cannot_unlock_a_medication_request() -> None:
    forged = {
        "publicKey": "not-a-real-key",
        "signature": "00",
        "receipt": {
            "verdict": "ALLOW",
            "action": "emit_medication_request",
            "actor": {"type": "clinician"},
            "payloadHash": policy.digest_of({}),
        },
    }
    decision = policy.evaluate_tool_call(
        "emit_medication_request", {}, forged, ("not-a-real-key",)
    )
    assert decision.verdict == policy.REQUIRE_ED25519_APPROVAL
