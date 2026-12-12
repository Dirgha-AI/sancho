"""Guardrail twin tests (PR0, dark): parity vs the TS decision table + fail-closed artifact handling.

Fail-never-skip: a missing table is a failure here, not a skip (unlike the older
policy-parity corpus loader). Run: python3 -m pytest services/dirgha-crew/tests -k guardrail -q
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dirgha_crew import guardrail  # noqa: E402

TABLE_PATH = (
    Path(__file__).resolve().parents[3]
    / "packages" / "governance" / "fixtures" / "guardrail-decision-table.json"
)
GRANTED = {"mic": True, "camera": True, "cloud": True, "research": True}
NONE = {"mic": False, "camera": False, "cloud": False, "research": False}


@pytest.fixture(scope="module")
def table():
    assert TABLE_PATH.is_file(), f"decision table missing at {TABLE_PATH}"
    return guardrail.load_table(TABLE_PATH)


def guard(table, **overrides):
    kwargs = dict(
        action="read_case", source="clinician", consent=dict(GRANTED),
        red_flag_state="negative_by_explicit_answer", pack_review="reviewed",
        asr_confidence=0.95, table=table,
    )
    kwargs.update(overrides)
    return guardrail.guard_action(**kwargs)


def _write(tmp_path, mutate):
    raw = json.loads(TABLE_PATH.read_text(encoding="utf-8"))
    mutate(raw)
    path = tmp_path / "guardrail-decision-table.json"
    path.write_text(json.dumps(raw), encoding="utf-8")
    return path


# --- parity over the generated table ------------------------------------------


def test_table_shape_and_derived_count(table):
    raw = table.raw
    assert raw["schemaVersion"] == 1
    dims = raw["dimensions"]
    derived = 1
    for key in ("consent", "actor", "action", "redFlag", "packReview"):
        derived *= len(dims[key])
    derived *= len(dims["confidenceBands"])
    assert len(table.rows) == derived == raw["rowCount"]
    assert {row["expected"]["decision"] for row in table.rows} <= set(guardrail.POSTURE_LEVELS)


# --- constants block (tableVersion 2) ------------------------------------------


def test_table_constants_block_is_artifact_sourced(table):
    raw = table.raw
    assert raw["tableVersion"] == 2
    assert table.table_version == 2
    constants = raw["constants"]
    assert constants["postureLevels"] == list(guardrail.POSTURE_LEVELS)
    assert constants["postureRanks"] == {level: rank for rank, level in enumerate(guardrail.POSTURE_LEVELS)}
    assert dict(table.posture_ranks) == constants["postureRanks"]
    assert constants["asrConfidenceFloor"] == table.asr_floor == 0.7
    assert constants["confidenceBands"] == raw["dimensions"]["confidenceBands"]
    assert table.confidence_bands == (("high", 0.95), ("low", 0.5), ("missing", None))
    assert constants["emergencyRoutingActions"] == ["show_emergency"]
    assert set(constants["prohibitedActions"]) == set(table.prohibited_actions)
    assert constants["prohibitedStems"] == ["diagnos", "prescri", "dose"]
    assert list(table.prohibited_stems) == constants["prohibitedStems"]
    assert constants["signalFloors"] == dict(table.signal_floors)
    assert constants["consentCapabilities"] == ["mic", "camera", "cloud", "research"]
    # No consent TTL exists in guardrail.ts; the block says so (null), invents none.
    assert constants["consentTtls"] is None
    assert table.consent_ttls is None


def test_tampered_constant_breaks_hash_gate(tmp_path):
    # Tampering a constant without re-hashing must fail loud even though no
    # table row mentions the floor/stems directly.
    def mutate_floor(raw):
        raw["constants"]["asrConfidenceFloor"] = 0.99

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate_floor))
    assert exc.value.code == "guardrail_table_stale"

    def mutate_stems(raw):
        raw["constants"]["prohibitedStems"] = []

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate_stems))
    assert exc.value.code == "guardrail_table_stale"


def test_malformed_posture_ranks_is_stale(tmp_path):
    def mutate(raw):
        raw["constants"]["postureRanks"]["clamp"] = 9

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate))
    assert exc.value.code == "guardrail_table_stale"
    assert "postureRanks" in str(exc.value)


def test_bogus_table_version_is_stale_and_v2_requires_constants(tmp_path):
    def mutate_version(raw):
        raw["tableVersion"] = 99

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate_version))
    assert exc.value.code == "guardrail_table_stale"

    def mutate_drop_constants(raw):
        raw["constants"] = None

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate_drop_constants))
    assert exc.value.code == "guardrail_table_stale"


def test_legacy_table_without_constants_uses_defaults(tmp_path):
    # Backward compat: strip the v2 block, restore the legacy rowsHash
    # (plain join of row hashes, as pre-constants generators emitted).
    import hashlib

    def mutate(raw):
        del raw["constants"]
        del raw["tableVersion"]
        raw["rowsHash"] = hashlib.sha256("\n".join(r["hash"] for r in raw["rows"]).encode()).hexdigest()

    legacy = guardrail.load_table(_write(tmp_path, mutate))
    assert legacy.table_version is None
    assert legacy.asr_floor == 0.7
    assert list(legacy.prohibited_stems) == ["diagnos", "prescri", "dose"]
    # Defaults are live: a prohibited action still refuses via the stems.
    result = guard(legacy, action="diagnose_emergency", red_flag_state="triggered")
    assert result.decision == "refuse"
    assert "prohibited_action" in result.reasons


def test_python_twin_matches_all_table_rows(table):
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


# --- artifact failure: fail closed, typed errors, never default-allow ---------


def test_missing_table_file_raises_unavailable(tmp_path):
    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(tmp_path / "does-not-exist.json")
    assert exc.value.code == "guardrail_table_unavailable"


def test_truncated_table_raises_unavailable(tmp_path):
    path = tmp_path / "truncated.json"
    path.write_text('{"schemaVersion": 1, "rows": [', encoding="utf-8")
    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(path)
    assert exc.value.code == "guardrail_table_unavailable"


def test_tampered_row_hash_mismatch_is_stale(tmp_path):
    def mutate(raw):
        raw["rows"][0]["expected"]["decision"] = "allow"

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate))
    assert exc.value.code == "guardrail_table_stale"


def test_rows_hash_mismatch_is_stale(tmp_path):
    def mutate(raw):
        raw["rowsHash"] = "0" * 64

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate))
    assert exc.value.code == "guardrail_table_stale"


def test_schema_version_mismatch_is_stale(tmp_path):
    def mutate(raw):
        raw["schemaVersion"] = 99

    with pytest.raises(guardrail.GuardrailTableError) as exc:
        guardrail.load_table(_write(tmp_path, mutate))
    assert exc.value.code == "guardrail_table_stale"


def test_guard_action_raises_when_table_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(
        guardrail, "_candidate_paths",
        lambda: (tmp_path / "missing.json", tmp_path / "also-missing.json"),
    )
    guardrail._clear_table_cache()
    try:
        with pytest.raises(guardrail.GuardrailTableError) as exc:
            guardrail.guard_action(
                action="read_case", source="clinician", consent=GRANTED,
                red_flag_state="negative_by_explicit_answer", pack_review="reviewed",
            )
        assert exc.value.code == "guardrail_table_unavailable"
        with pytest.raises(guardrail.GuardrailTableError):
            guardrail.tighten("allow", "consent_granted")
    finally:
        guardrail._clear_table_cache()


def test_both_locations_disagreeing_is_ambiguous(monkeypatch, tmp_path):
    copy_a = tmp_path / "a.json"
    copy_a.write_text(TABLE_PATH.read_text(encoding="utf-8"), encoding="utf-8")
    raw_b = copy.deepcopy(json.loads(TABLE_PATH.read_text(encoding="utf-8")))
    # A second, independently valid table: regenerate one row's hash chain by
    # flipping a row and re-hashing like the generator does.
    import hashlib

    def canon(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

    raw_b["rows"][0]["expected"]["reasons"] = ["tampered_reason"]
    raw_b["rows"][0]["hash"] = hashlib.sha256(
        canon({"expected": raw_b["rows"][0]["expected"], "tsInput": raw_b["rows"][0]["tsInput"]}).encode()
    ).hexdigest()
    # tableVersion-2 rowsHash binds the constants block (generator formula).
    constants_hash = hashlib.sha256(canon(raw_b["constants"]).encode()).hexdigest()
    raw_b["rowsHash"] = hashlib.sha256(
        (constants_hash + "\n" + "\n".join(r["hash"] for r in raw_b["rows"])).encode()
    ).hexdigest()
    copy_b = tmp_path / "b.json"
    copy_b.write_text(json.dumps(raw_b), encoding="utf-8")
    monkeypatch.setattr(guardrail, "_candidate_paths", lambda: (copy_a, copy_b))
    guardrail._clear_table_cache()
    try:
        with pytest.raises(guardrail.GuardrailTableError) as exc:
            guardrail.guard_action(
                action="read_case", source="clinician", consent=GRANTED,
                red_flag_state="negative_by_explicit_answer", pack_review="reviewed",
            )
        assert exc.value.code == "guardrail_table_ambiguous"
    finally:
        guardrail._clear_table_cache()


# --- emergency routing: exact allowlist only ------------------------------------


def test_emergency_exact_allowlist_only(table):
    bypasses = ["diagnose_emergency", "prescribe_emergency_dose", "show_emergency_extra",
                "create_emergency_reminder", "emergency_prescribe"]
    for action in bypasses:
        result = guard(table, action=action, red_flag_state="triggered")
        assert result.decision == "refuse", action
        assert "red_flag_triggered_non_emergency_refused" in result.reasons, action


def test_emergency_exact_action_routes(table):
    for action in ("show_emergency", " SHOW_EMERGENCY ", "Show_Emergency"):
        result = guard(table, action=action, red_flag_state="triggered")
        assert (result.decision, result.reasons) == ("allow", ("red_flag_triggered_emergency_route",)), action


def test_unknown_enums_beat_emergency_route(table):
    result = guard(table, action="show_emergency", source="__proto__",
                   red_flag_state="triggered", pack_review="bogus")
    assert result.decision == "refuse"
    assert result.reasons == (
        "unknown_source_fail_closed", "unknown_pack_review_fail_closed",
        "red_flag_triggered_non_emergency_refused",
    )


def test_prohibited_beats_emergency_route(table):
    result = guard(table, action="diagnose_emergency", source="model_draft", red_flag_state="triggered")
    assert result.decision == "refuse"
    assert result.reasons[0] == "prohibited_action"


# --- consent: strict True only ----------------------------------------------------


def test_consent_strict_true_only(table):
    for bad in (1, "true", "yes", ["mic"]):
        result = guard(table, source="voice", consent={**GRANTED, "mic": bad})
        assert (result.decision, "mic_consent_missing_or_declined" in result.reasons) == ("refuse", True), bad
    assert guard(table, source="voice", consent=GRANTED).decision == "allow"
    assert guard(table, action="create_research_brief", consent={**GRANTED, "research": 1}).decision == "refuse"
    assert guard(table, source="voice", consent=[]).decision == "refuse"
    assert guard(table, source="voice", consent=None).decision == "refuse"


# --- ASR confidence: voice only, None/bool/non-finite tighten ---------------------


def test_asr_none_tightens_voice_only(table):
    for bad in (None, True, False, "0.9", float("nan"), float("inf"), -0.1, 1.1, 0.69, 0.5):
        result = guard(table, source="voice", asr_confidence=bad)
        assert result.decision == "clinician_review", bad
        assert "low_or_missing_asr_confidence_abstain_clinician_review" in result.reasons, bad
    assert guard(table, source="voice", asr_confidence=0.7).decision == "allow"
    assert guard(table, source="voice", asr_confidence=1).decision == "allow"
    # Tap has no confidence to distrust: None must never change a tap decision.
    assert guard(table, source="tap", asr_confidence=None).decision == "allow"


# --- JS trim set / normalization ----------------------------------------------------


def test_js_trim_set_not_python_default(table):
    # \x1c and \x85 are stripped by Python's str.strip() but NOT by JS trim:
    # they survive normalization as ordinary (benign, clinician) names.
    assert guard(table, action="\x1c").decision == "allow"
    assert guard(table, action="\x85").decision == "allow"
    # NBSP IS in the JS set: NBSP-only trims to empty => fail closed.
    result = guard(table, action="\u00a0")
    assert (result.decision, result.reasons) == ("refuse", ("unknown_action_fail_closed",))
    for action in ("diagnose ", "\tdiagnose", "\u00a0diagnose\u00a0", "Prescribe", " create_prescription "):
        assert guard(table, action=action).decision == "refuse", repr(action)


def test_nonstring_action_fail_closed(table):
    for bad in (None, 123, [], {}, True):
        result = guard(table, action=bad)
        assert (result.decision, result.reasons) == ("refuse", ("unknown_action_fail_closed",)), bad


# --- tighten / posture ranking --------------------------------------------------------


def test_tighten_prototype_and_python_keys_refuse(table):
    for signal in ("__proto__", "constructor", "toString", "hasOwnProperty", "keys", "items", "get", "__class__", "__dict__"):
        assert guardrail.tighten("allow", signal, table=table) == "refuse", signal
    assert guardrail.posture_rank("__proto__") == 3
    assert guardrail.posture_rank(["allow"]) == 3  # unhashable: no raise
    assert guardrail.tighten(["allow"], "consent_granted", table=table) == "refuse"
    assert guardrail.tighten("allow", ["red_flag_triggered"], table=table) == "refuse"


def test_tighten_is_monotone_and_never_lowers(table):
    for posture in guardrail.POSTURE_LEVELS:
        for signal, floor in table.signal_floors.items():
            got = guardrail.tighten(posture, signal, table=table)
            assert guardrail.posture_rank(got) >= guardrail.posture_rank(posture), (posture, signal)
            assert got == (floor if guardrail.posture_rank(floor) > guardrail.posture_rank(posture) else posture)


# --- composition + context --------------------------------------------------------------


def test_compose_posture_truth_table():
    def result(decision):
        return guardrail.GuardResult(decision, ())

    assert guardrail.compose_posture(result("allow"), "ALLOW") == "allow"
    assert guardrail.compose_posture(result("clamp"), "ALLOW") == "clamp"
    assert guardrail.compose_posture(result("allow"), "REQUIRE_ED25519_APPROVAL") == "clinician_review"
    assert guardrail.compose_posture(result("clamp"), "REQUIRE_ED25519_APPROVAL") == "clinician_review"
    assert guardrail.compose_posture(result("allow"), "DENY") == "refuse"
    assert guardrail.compose_posture(result("refuse"), "ALLOW") == "refuse"
    assert guardrail.compose_posture("allow", "bogus_verdict") == "refuse"


def test_guard_context_from_mapping_strict_true():
    ctx = guardrail.GuardContext.from_mapping({
        "source": "voice", "redFlagState": "unclear", "packReview": "machine_draft",
        "asrConfidence": 0.5,
        "consent": {"mic": 1, "camera": True, "cloud": "true"},
    })
    assert ctx.consent.mic is False
    assert ctx.consent.camera is True
    assert ctx.consent.cloud is False
    assert (ctx.source, ctx.red_flag_state, ctx.pack_review, ctx.asr_confidence) == (
        "voice", "unclear", "machine_draft", 0.5,
    )
    assert guardrail.GuardContext.from_mapping(None) == guardrail.GuardContext.fail_closed()
    assert guardrail.GuardContext.fail_closed().consent == guardrail.GuardConsent()


def test_reminder_without_any_consent_refused(table):
    result = guard(table, action="create_reminder", source="model_draft", consent=NONE)
    assert result.decision == "refuse"
    assert result.reasons == (
        "reminder_consent_missing_or_declined", "model_draft_clamped",
        "model_draft_requires_clinician_review",
    )
    assert guard(table, action="create_reminder", source="model_draft", consent=GRANTED).decision == "clinician_review"


def test_not_screened_abstains(table):
    result = guard(table, red_flag_state="not_screened")
    assert (result.decision, result.reasons) == (
        "clinician_review", ("red_flag_unclear_requires_clinician_review",),
    )
