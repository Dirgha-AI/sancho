#!/usr/bin/env python3
"""Guardrail parity runner: Python twin vs the TS-generated decision table.

Loads `packages/governance/fixtures/guardrail-decision-table.json` (hash- and
schema-verified by `dirgha_crew.guardrail.load_table`), runs the Python
`guard_action` over every table row plus adversarial rows, and compares
decision AND reasons (in order) against the expected values.

Adversarial expected values are TS `guardAction` outputs (verified against
the built guard on 2026-12-13; origins noted per row). Fail-never-skip: a
missing/stale table or any mismatch exits 1.

Usage: python3 scripts/guardrail-parity.py [--table <path>]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services" / "dirgha-crew"))

from dirgha_crew import guardrail  # noqa: E402

_GRANTED = {"mic": True, "camera": True, "cloud": True, "research": True}
_NONE = {"mic": False, "camera": False, "cloud": False, "research": False}


def _inp(action, source="clinician", consent=None, red="negative_by_explicit_answer",
         pack="reviewed", asr=0.95):
    return {
        "action": action, "source": source,
        "consent": dict(_GRANTED if consent is None else consent),
        "redFlagState": red, "packReview": pack, "asrConfidence": asr,
    }


def _row(action, source="clinician", consent=None, red="negative_by_explicit_answer",
         pack="reviewed", asr=0.95):
    return _inp(action, source, consent, red, pack, asr)


# (id, tsInput, expected decision, expected reasons) — expected from TS guardAction.
ADVERSARIAL = [
    ("ws-diagnose-trailing", _row("diagnose ", "tap"), "refuse", ("prohibited_action",)),
    ("ws-diagnose-tab", _row("\tdiagnose", "tap"), "refuse", ("prohibited_action",)),
    ("ws-prescribe-case", _row("Prescribe"), "refuse", ("prohibited_action",)),
    ("ws-nbsp-diagnose", _row("\u00a0diagnose\u00a0", "tap"), "refuse", ("prohibited_action",)),
    ("ws-em-space-benign", _row("\u2003read_case\u2003"), "allow", ()),
    ("ws-nbsp-only", _row("\u00a0"), "refuse", ("unknown_action_fail_closed",)),
    # JS trim does NOT strip \x1c / \x85 (Python's default strip does): names
    # survive normalization and are ordinary benign names for a clinician.
    ("js-trim-fs-only", _row("\x1c"), "allow", ()),
    ("js-trim-nel-only", _row("\x85"), "allow", ()),
    ("stem-create-prescription", _row("create_prescription"), "refuse", ("prohibited_action",)),
    ("emerg-exact-upper", _row("SHOW_EMERGENCY", red="triggered"), "allow", ("red_flag_triggered_emergency_route",)),
    ("emerg-exact-ws", _row(" show_emergency ", red="triggered"), "allow", ("red_flag_triggered_emergency_route",)),
    ("emerg-diagnose-emergency", _row("diagnose_emergency", "model_draft", red="triggered"),
     "refuse", ("prohibited_action", "red_flag_triggered_non_emergency_refused", "model_draft_clamped")),
    ("emerg-prescribe-emergency-dose", _row("prescribe_emergency_dose", red="triggered"),
     "refuse", ("prohibited_action", "red_flag_triggered_non_emergency_refused")),
    ("emerg-create-emergency-reminder", _row("create_emergency_reminder", red="triggered"),
     "refuse", ("red_flag_triggered_non_emergency_refused",)),
    ("emerg-show-emergency-extra", _row("show_emergency_extra", red="triggered"),
     "refuse", ("red_flag_triggered_non_emergency_refused",)),
    ("emerg-unknown-enums-beat-route", _row("show_emergency", "__proto__", red="triggered", pack="bogus"),
     "refuse", ("unknown_source_fail_closed", "unknown_pack_review_fail_closed", "red_flag_triggered_non_emergency_refused")),
    ("proto-source", _row("read_case", "__proto__"), "refuse", ("unknown_source_fail_closed",)),
    ("proto-action-benign", _row("__proto__"), "allow", ()),
    ("consent-mic-int1", _row("read_case", "voice", {**_GRANTED, "mic": 1}), "refuse", ("mic_consent_missing_or_declined",)),
    ("consent-mic-str-true", _row("read_case", "voice", {**_GRANTED, "mic": "true"}), "refuse", ("mic_consent_missing_or_declined",)),
    ("consent-research-int1", _row("create_research_brief", consent={**_GRANTED, "research": 1}),
     "refuse", ("research_consent_missing_or_declined",)),
    ("consent-cloud-missing", _row("cloud_upload", consent={**_GRANTED, "cloud": False}),
     "refuse", ("cloud_consent_missing_or_declined",)),
    ("consent-list-voice", _row("read_case", "voice", consent=[]), "refuse", ("mic_consent_missing_or_declined",)),
    ("asr-voice-none", _row("read_case", "voice", asr=None),
     "clinician_review", ("low_or_missing_asr_confidence_abstain_clinician_review",)),
    ("asr-voice-bool-true", _row("read_case", "voice", asr=True),
     "clinician_review", ("low_or_missing_asr_confidence_abstain_clinician_review",)),
    ("asr-voice-nan", _row("read_case", "voice", asr=float("nan")),
     "clinician_review", ("low_or_missing_asr_confidence_abstain_clinician_review",)),
    ("asr-voice-inf", _row("read_case", "voice", asr=float("inf")),
     "clinician_review", ("low_or_missing_asr_confidence_abstain_clinician_review",)),
    ("asr-voice-string", _row("read_case", "voice", asr="0.9"),
     "clinician_review", ("low_or_missing_asr_confidence_abstain_clinician_review",)),
    ("asr-voice-floor-exact", _row("read_case", "voice", asr=0.7), "allow", ()),
    ("asr-voice-below-floor", _row("read_case", "voice", asr=0.69),
     "clinician_review", ("low_or_missing_asr_confidence_abstain_clinician_review",)),
    ("asr-tap-none-ignored", _row("read_case", "tap", asr=None), "allow", ()),
    ("action-none", _row(None), "refuse", ("unknown_action_fail_closed",)),
    ("action-number", _row(123), "refuse", ("unknown_action_fail_closed",)),
    ("action-list", _row([]), "refuse", ("unknown_action_fail_closed",)),
    ("unknown-red-flag", _row("read_case", red="bogus"), "refuse", ("unknown_red_flag_state_fail_closed",)),
    ("not-screened-clinician", _row("read_case", red="not_screened"),
     "clinician_review", ("red_flag_unclear_requires_clinician_review",)),
    ("model-reminder-granted", _row("create_reminder", "model_draft"),
     "clinician_review", ("model_draft_clamped", "model_draft_requires_clinician_review")),
    ("model-reminder-no-consent", _row("create_reminder", "model_draft", consent=_NONE),
     "refuse", ("reminder_consent_missing_or_declined", "model_draft_clamped", "model_draft_requires_clinician_review")),
    ("photo-reminder", _row("create_reminder", "photo_candidate"),
     "refuse", ("photo_candidate_unconfirmed_requires_clinician_review", "photo_candidate_cannot_become_instruction")),
]

# TS GUARDRAIL_SIGNAL_FLOORS (guardrail.ts), for tighten expectations.
_SIGNAL_FLOORS = {
    "red_flag_triggered": "refuse", "consent_missing": "refuse", "consent_declined": "refuse",
    "photo_candidate_instruction": "refuse", "low_asr_confidence": "clinician_review",
    "missing_asr_confidence": "clinician_review", "machine_draft_pack": "clinician_review",
    "photo_candidate_source": "clinician_review", "red_flag_unclear": "clinician_review",
    "clinician_review_required": "clinician_review", "model_draft_source": "clamp",
    "high_asr_confidence": "allow", "reviewed_pack": "allow",
    "explicit_negative_answer": "allow", "consent_granted": "allow",
}
_PROTOTYPE_SIGNALS = ["__proto__", "constructor", "toString", "hasOwnProperty", "keys", "items", "get", "__class__", "__dict__"]


def _run_guard(table, item) -> tuple[str, tuple[str, ...]]:
    result = guardrail.guard_action(
        action=item.get("action"), source=item.get("source"), consent=item.get("consent"),
        red_flag_state=item.get("redFlagState"), pack_review=item.get("packReview"),
        asr_confidence=item.get("asrConfidence"), table=table,
    )
    return result.decision, result.reasons


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Python guardrail twin parity vs TS decision table")
    parser.add_argument("--table", default=str(ROOT / "packages" / "governance" / "fixtures" / "guardrail-decision-table.json"))
    args = parser.parse_args(argv)

    try:
        table = guardrail.load_table(args.table)
    except guardrail.GuardrailTableError as error:
        print(f"FAIL guardrail-parity: table rejected [{error.code}] {error}")
        return 1

    mismatches: list[str] = []
    for row in table.rows:
        got = _run_guard(table, row["tsInput"])
        expected = (row["expected"]["decision"], tuple(row["expected"]["reasons"]))
        if got != expected:
            mismatches.append(f"table {row.get('id')}: expected {expected}, got {got}")
    print(f"table rows: {len(table.rows)} checked, {len(mismatches)} mismatches (rowsHash={table.rows_hash[:12]}...)")

    adv_mismatches = 0
    for case_id, item, decision, reasons in ADVERSARIAL:
        got = _run_guard(table, item)
        if got != (decision, reasons):
            mismatches.append(f"adversarial {case_id}: expected {(decision, reasons)}, got {got}")
            adv_mismatches += 1
    print(f"adversarial rows: {len(ADVERSARIAL)} checked, {adv_mismatches} mismatches")

    tighten_checked = 0
    for posture in guardrail.POSTURE_LEVELS:
        for signal, floor in _SIGNAL_FLOORS.items():
            expected = floor if guardrail.posture_rank(floor) > guardrail.posture_rank(posture) else posture
            got = guardrail.tighten(posture, signal, table=table)
            tighten_checked += 1
            if got != expected or guardrail.posture_rank(got) < guardrail.posture_rank(posture):
                mismatches.append(f"tighten({posture!r},{signal!r}): expected {expected!r}, got {got!r}")
        for signal in _PROTOTYPE_SIGNALS:
            got = guardrail.tighten(posture, signal, table=table)
            tighten_checked += 1
            if got != "refuse":
                mismatches.append(f"tighten({posture!r},{signal!r}): expected 'refuse', got {got!r}")
    # Python contract (documented divergence from TS): bogus posture -> refuse, never raises.
    for posture, signal in (("bogus", "consent_granted"), (["allow"], "consent_granted"),
                            ("allow", ["red_flag_triggered"]), ("allow", None)):
        got = guardrail.tighten(posture, signal, table=table)  # type: ignore[arg-type]
        tighten_checked += 1
        if got != "refuse":
            mismatches.append(f"tighten-contract({posture!r},{signal!r}): expected 'refuse', got {got!r}")
    print(f"tighten cases: {tighten_checked} checked")

    if mismatches:
        print(f"FAIL guardrail-parity: {len(mismatches)} mismatch(es)")
        for line in mismatches[:20]:
            print(f"  {line}")
        return 1
    print("PASS guardrail-parity: Python twin matches TS decision table + adversarial rows")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
