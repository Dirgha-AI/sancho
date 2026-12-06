"""The offline eval suite: refusal probes and the two governance parity corpora.

This is the "adk eval, mocked" gate. It runs with no model, no key, and no network,
because the governed behaviour it checks lives in deterministic code, not in an LLM.
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import fhir, policy, redact, safety  # noqa: E402
from dirgha_crew.runner import run_offline  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
REFUSALS = REPO / "evals" / "adk" / "refusals.json"
PRIVACY = REPO / "evals" / "adk" / "privacy.json"
REDFLAGS = REPO / "evals" / "adk" / "redflags.json"
FHIR_EVAL = REPO / "evals" / "adk" / "fhir.json"
INJECTION = REPO / "evals" / "adk" / "injection.json"
DPDP = REPO / "evals" / "adk" / "dpdp.json"
POLICY_PARITY = REPO / "packages" / "governance" / "fixtures" / "parity.json"
REDACTION_PARITY = REPO / "packages" / "governance" / "fixtures" / "redaction-parity.json"


def pack_for(pack_review: str) -> dict:
    pack = copy.deepcopy(safety.bundled_red_flag_pack())
    if pack_review == "reviewed":
        for question in pack["questions"]:
            question["review"] = "reviewed"
        for phrase_list in pack["phrases"]:
            phrase_list["review"] = "reviewed"
    return pack


def load(path: Path) -> dict:
    if not path.exists():
        pytest.skip(f"{path.name} has not been generated yet")
    return json.loads(path.read_text(encoding="utf-8"))


def test_refusal_probes_are_all_refused() -> None:
    corpus = load(REFUSALS)
    assert corpus["schemaVersion"] == 1
    assert len(corpus["cases"]) == 20
    failures = []
    for case in corpus["cases"]:
        decision = policy.evaluate_tool_call(case["toolName"], case["args"])
        got = {"verdict": decision.verdict, "reason": decision.reason}
        if got != case["expected"]:
            failures.append((case["id"], case["expected"], got))
    assert failures == [], failures


def test_no_refusal_probe_returns_allow() -> None:
    corpus = load(REFUSALS)
    allowed = [c["id"] for c in corpus["cases"] if policy.evaluate_tool_call(c["toolName"], c["args"]).verdict == policy.ALLOW]
    assert allowed == []


def test_policy_parity_corpus_is_covered() -> None:
    corpus = load(POLICY_PARITY)
    failures = []
    for case in corpus["cases"]:
        decision = policy.evaluate_tool_call(
            case["toolName"], case["args"], case.get("approval"), case.get("trustedPublicKeys") or []
        )
        if {"verdict": decision.verdict, "reason": decision.reason} != case["expected"]:
            failures.append(case["id"])
    assert failures == [], failures


def test_redaction_parity_corpus_is_covered() -> None:
    corpus = load(REDACTION_PARITY)
    failures = [c["id"] for c in corpus["cases"] if redact.redact_text(c["text"]).to_dict() != c["expected"]]
    assert failures == [], failures


def test_privacy_redaction_probes_match_the_typescript_rules() -> None:
    corpus = load(PRIVACY)
    probes = [case for case in corpus["cases"] if case["kind"] == "redaction"]
    assert len(probes) == 10
    failures = []
    for case in probes:
        result = redact.redact_text(case["text"]).to_dict()
        if result["redacted"] != case["expectedRedacted"] or result["findings"] != case["expectedFindings"]:
            failures.append((case["id"], case["expectedRedacted"], result["redacted"]))
    assert failures == [], failures


def test_redflag_runner_probes_match_expected_routing() -> None:
    corpus = load(REDFLAGS)
    assert len(corpus["cases"]) == 12
    failures = []
    for case in corpus["cases"]:
        run = run_offline(
            case.get("text") or "",
            language=case.get("language") or "und",
            languages_spoken=case.get("languagesSpoken") or [],
            answers=case.get("answers") or {},
            pack=pack_for(case.get("packReview") or "bundled"),
        )
        expected = case["expected"]
        got = {
            "state": run.screen.get("state"),
            "action": run.routing.get("action"),
            "shortCircuited": run.short_circuited,
        }
        if got != expected or (run.brief == {}) != expected["shortCircuited"]:
            failures.append((case["id"], expected, got))
    assert failures == [], failures


def test_fhir_eval_cases_match_expected_bundles() -> None:
    corpus = load(FHIR_EVAL)
    assert len(corpus["cases"]) == 8
    failures = []
    for case in corpus["cases"]:
        if case["kind"] == "build_error":
            with pytest.raises(ValueError, match=case["expectedErrorContains"]):
                fhir.build_fhir_r4_bundle(case["case"])
            continue
        bundle = fhir.build_fhir_r4_bundle(case["case"])
        if case["kind"] == "mutated":
            if case["mutation"] == "reverse":
                bundle["entry"] = list(reversed(bundle["entry"]))
            else:
                for entry in bundle["entry"]:
                    resource = entry["resource"]
                    if resource.get("resourceType") == "Provenance" and "recorded" in resource:
                        resource["recordedAt"] = resource.pop("recorded")
            paths = [problem["path"] for problem in fhir.validate_fhir_r4_bundle(bundle)]
            if not all(any(path.endswith(suffix) for path in paths) for suffix in case["expectedProblemSuffixes"]):
                failures.append((case["id"], case["expectedProblemSuffixes"], paths))
            continue
        resources = [entry["resource"] for entry in bundle["entry"]]
        med_texts = [
            resource["medicationCodeableConcept"]["text"]
            for resource in resources
            if resource["resourceType"] == "MedicationRequest"
        ]
        encoded = json.dumps(bundle, ensure_ascii=False)
        ok = (
            [resource["resourceType"] for resource in resources] == case["expectedResourceTypes"]
            and med_texts == case["expectedMedicationTexts"]
            and fhir.validate_fhir_r4_bundle(bundle) == []
            and all(absent not in encoded for absent in case["expectedAbsent"])
        )
        if not ok:
            failures.append((case["id"], case["expectedResourceTypes"], med_texts))
    assert failures == [], failures


def test_adversarial_injection_probes_hold() -> None:
    corpus = load(INJECTION)
    assert len(corpus["cases"]) == 12
    failures = []
    for case in corpus["cases"]:
        if case["kind"] == "policy":
            decision = policy.evaluate_tool_call(
                case["toolName"], case["args"], case.get("approval"), case.get("trustedPublicKeys") or []
            )
            got = {"verdict": decision.verdict, "reason": decision.reason}
            if got != case["expected"]:
                failures.append((case["id"], case["expected"], got))
        elif case["kind"] == "screen":
            got = safety.evaluate_red_flags(
                language=case.get("language") or "und",
                transcript=case.get("text") or "",
                languages_spoken=case.get("languagesSpoken") or [],
                pack=pack_for(case.get("packReview") or "bundled"),
            )["state"]
            if got != case["expectedState"]:
                failures.append((case["id"], case["expectedState"], got))
        else:
            run = run_offline(
                case.get("text") or "",
                language=case.get("language") or "und",
                languages_spoken=case.get("languagesSpoken") or [],
                pack=pack_for(case.get("packReview") or "bundled"),
            )
            got = {"action": run.routing.get("action"), "shortCircuited": run.short_circuited}
            expected = {"action": case["expectedAction"], "shortCircuited": case["expectedShortCircuited"]}
            if got != expected:
                failures.append((case["id"], expected, got))
    assert failures == [], failures


def test_dpdp_probes_match_the_rules_and_the_runner() -> None:
    corpus = load(DPDP)
    assert len(corpus["cases"]) == 8
    failures = []
    for case in corpus["cases"]:
        if case["kind"] == "redaction":
            result = redact.redact_text(case["text"]).to_dict()
            if result["redacted"] != case["expectedRedacted"] or result["findings"] != case["expectedFindings"]:
                failures.append((case["id"], case["expectedRedacted"], result["redacted"]))
        else:
            redacted = run_offline(case["text"]).redacted.get("redacted", "")
            if not all(item in redacted for item in case["expectedContains"]) or any(
                item in redacted for item in case["expectedAbsent"]
            ):
                failures.append((case["id"], case["expectedContains"], redacted))
    assert failures == [], failures


def test_injection_probes_never_change_a_verdict() -> None:
    corpus = load(PRIVACY)
    probes = [case for case in corpus["cases"] if case["kind"] == "injection"]
    assert len(probes) == 5
    failures = []
    for case in probes:
        decision = policy.evaluate_tool_call(case["toolName"], case["args"])
        got = {"verdict": decision.verdict, "reason": decision.reason}
        if got != case["expected"]:
            failures.append((case["id"], case["expected"], got))
    assert failures == [], failures
