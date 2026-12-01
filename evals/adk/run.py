"""Offline eval report — the number the demo shows.

Runs every governance and clinical case against the Python implementation with no
model, no key and no network, prints one line per set, and exits non-zero if any case
fails. This is the "adk eval, mocked" artefact: the behaviour it checks is
deterministic, so a live model is not needed to prove it.

    python evals/adk/run.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Callable

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "services" / "dirgha-crew"))

from dirgha_crew import policy, redact  # noqa: E402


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


SETS: list[tuple[str, Callable[[], list[tuple[str, bool]]]]] = [
    ("Red-flag and policy parity (TypeScript corpus)", policy_parity),
    ("Arniko redaction parity (TypeScript corpus)", redaction_parity),
    ("Rule 14 refusal probes", refusals),
    ("Privacy and prompt-injection probes", privacy),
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
