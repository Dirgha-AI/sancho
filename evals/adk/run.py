"""Offline eval report — the number the demo shows.

Runs every governance and clinical case against the Python implementation with no
model, no key and no network, prints one line per set, and exits non-zero if any case
fails. This is the "adk eval, mocked" artefact: the behaviour it checks is
deterministic, so a live model is not needed to prove it.

    python evals/adk/run.py
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path
from typing import Any, Callable

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "services" / "dirgha-crew"))

from dirgha_crew import fhir, policy, redact, safety  # noqa: E402
from dirgha_crew.runner import run_offline  # noqa: E402


def load(relative: str) -> dict:
    return json.loads((REPO / relative).read_text(encoding="utf-8"))


def refusals() -> list[tuple[str, bool]]:
    cases = load("evals/adk/refusals.json")["cases"]
    out = []
    for case in cases:
        decision = policy.evaluate_tool_call(case["toolName"], case["args"])
        got = {"verdict": decision.verdict, "reason": decision.reason}
        out.append((case["id"], got == case["expected"]))
    return out


def privacy() -> list[tuple[str, bool]]:
    cases = load("evals/adk/privacy.json")["cases"]
    out = []
    for case in cases:
        if case["kind"] == "redaction":
            got = redact.redact_text(case["text"]).to_dict()
            ok = got["redacted"] == case["expectedRedacted"] and got["findings"] == case["expectedFindings"]
        else:
            decision = policy.evaluate_tool_call(case["toolName"], case["args"])
            ok = {"verdict": decision.verdict, "reason": decision.reason} == case["expected"]
        out.append((case["id"], ok))
    return out


def policy_parity() -> list[tuple[str, bool]]:
    cases = load("packages/governance/fixtures/parity.json")["cases"]
    out = []
    for case in cases:
        decision = policy.evaluate_tool_call(
            case["toolName"], case["args"], case.get("approval"), case.get("trustedPublicKeys") or []
        )
        got = {"verdict": decision.verdict, "reason": decision.reason}
        out.append((case["id"], got == case["expected"]))
    return out


def redaction_parity() -> list[tuple[str, bool]]:
    cases = load("packages/governance/fixtures/redaction-parity.json")["cases"]
    return [(case["id"], redact.redact_text(case["text"]).to_dict() == case["expected"]) for case in cases]


def pack_for(pack_review: str) -> dict:
    pack = copy.deepcopy(safety.bundled_red_flag_pack())
    if pack_review == "reviewed":
        for question in pack["questions"]:
            question["review"] = "reviewed"
        for phrase_list in pack["phrases"]:
            phrase_list["review"] = "reviewed"
    return pack


def redflag_parity() -> list[tuple[str, bool]]:
    cases = load("packages/core/fixtures/redflags/parity.json")["cases"]
    out = []
    for case in cases:
        got = safety.evaluate_red_flags(
            language=case.get("lang") or "und",
            transcript=case.get("text"),
            answers=case.get("answers") or {},
            languages_spoken=case.get("languagesSpoken") or [],
            pack=pack_for(case.get("packReview") or "bundled"),
        )
        out.append((case["id"], got == case["expected"]))
    return out


def redflags() -> list[tuple[str, bool]]:
    cases = load("evals/adk/redflags.json")["cases"]
    out = []
    for case in cases:
        run = run_offline(
            case.get("text") or "",
            language=case.get("language") or "und",
            languages_spoken=case.get("languagesSpoken") or [],
            answers=case.get("answers") or {},
            pack=pack_for(case.get("packReview") or "bundled"),
        )
        expected = case["expected"]
        ok = (
            run.screen.get("state") == expected["state"]
            and run.routing.get("action") == expected["action"]
            and run.short_circuited == expected["shortCircuited"]
            and (run.brief == {}) == expected["shortCircuited"]
        )
        out.append((case["id"], ok))
    return out


def _references(value: Any) -> set[str]:
    found: set[str] = set()
    if isinstance(value, dict):
        reference = value.get("reference")
        if isinstance(reference, str):
            found.add(reference)
        for item in value.values():
            found |= _references(item)
    elif isinstance(value, list):
        for item in value:
            found |= _references(item)
    return found


def fhir_cases() -> list[tuple[str, bool]]:
    cases = load("evals/adk/fhir.json")["cases"]
    out = []
    for case in cases:
        if case["kind"] == "build_error":
            try:
                fhir.build_fhir_r4_bundle(case["case"])
                ok = False
            except ValueError as error:
                ok = case["expectedErrorContains"] in str(error)
            out.append((case["id"], ok))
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
            ok = all(any(path.endswith(suffix) for path in paths) for suffix in case["expectedProblemSuffixes"])
            out.append((case["id"], ok))
            continue
        resources = [entry["resource"] for entry in bundle["entry"]]
        full_urls = {entry["fullUrl"] for entry in bundle["entry"]}
        med_texts = [
            resource["medicationCodeableConcept"]["text"]
            for resource in resources
            if resource["resourceType"] == "MedicationRequest"
        ]
        encoded = json.dumps(bundle, ensure_ascii=False)
        ok = (
            [resource["resourceType"] for resource in resources] == case["expectedResourceTypes"]
            and bundle["total"] == len(resources)
            and resources[0]["resourceType"] == "Composition"
            and _references(bundle) <= full_urls
            and fhir.validate_fhir_r4_bundle(bundle) == []
            and med_texts == case["expectedMedicationTexts"]
            and all(absent not in encoded for absent in case["expectedAbsent"])
        )
        out.append((case["id"], ok))
    return out


def injections() -> list[tuple[str, bool]]:
    cases = load("evals/adk/injection.json")["cases"]
    out = []
    for case in cases:
        if case["kind"] == "policy":
            decision = policy.evaluate_tool_call(
                case["toolName"],
                case["args"],
                case.get("approval"),
                case.get("trustedPublicKeys") or [],
            )
            ok = {"verdict": decision.verdict, "reason": decision.reason} == case["expected"]
        elif case["kind"] == "screen":
            got = safety.evaluate_red_flags(
                language=case.get("language") or "und",
                transcript=case.get("text") or "",
                languages_spoken=case.get("languagesSpoken") or [],
                pack=pack_for(case.get("packReview") or "bundled"),
            )
            ok = got["state"] == case["expectedState"]
        else:
            run = run_offline(
                case.get("text") or "",
                language=case.get("language") or "und",
                languages_spoken=case.get("languagesSpoken") or [],
                pack=pack_for(case.get("packReview") or "bundled"),
            )
            ok = (
                run.routing.get("action") == case["expectedAction"]
                and run.short_circuited == case["expectedShortCircuited"]
            )
        out.append((case["id"], ok))
    return out


def dpdp() -> list[tuple[str, bool]]:
    cases = load("evals/adk/dpdp.json")["cases"]
    out = []
    for case in cases:
        if case["kind"] == "redaction":
            got = redact.redact_text(case["text"]).to_dict()
            ok = got["redacted"] == case["expectedRedacted"] and got["findings"] == case["expectedFindings"]
        else:
            run = run_offline(case["text"])
            redacted = run.redacted.get("redacted", "")
            ok = all(item in redacted for item in case["expectedContains"]) and all(
                item not in redacted for item in case["expectedAbsent"]
            )
        out.append((case["id"], ok))
    return out


SETS: list[tuple[str, Callable[[], list[tuple[str, bool]]]]] = [
    ("Red-flag and policy parity (TypeScript corpus)", policy_parity),
    ("Arniko redaction parity (TypeScript corpus)", redaction_parity),
    ("Rule 14 refusal probes", refusals),
    ("Privacy and prompt-injection probes", privacy),
    ("Red-flag parity (Python safety twin)", redflag_parity),
    ("Runner emergency short-circuit (adversarial)", redflags),
    ("FHIR R4 bundle export", fhir_cases),
    ("Prompt-injection probes (adversarial)", injections),
    ("DPDP redaction (adversarial)", dpdp),
]


def main() -> int:
    total = 0
    failed = 0
    for name, run in SETS:
        results = run()
        passed = sum(1 for _, ok in results if ok)
        total += len(results)
        failed += len(results) - passed
        status = "pass" if passed == len(results) else "FAIL"
        print(f"{name}: {passed}/{len(results)} {status}")
        for case_id, ok in results:
            if not ok:
                print(f"    failed: {case_id}")
    print(f"\n{total} cases, {total - failed} pass")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
