"""Pre-action guardrail twin — data-driven interpreter over the TS decision table.

Python twin of `guardAction`/`tighten` in `packages/governance/src/guardrail.ts`
(PR0, dark: nothing calls this yet). Crew tool calls execute in Python, so the
guard decision has to be made here; the semantics live in one place — the
generated artifact `packages/governance/fixtures/guardrail-decision-table.json`
(PR3, `scripts/make-guardrail-table.mjs`) — and this module only carries the
rule *sequencing* (reason order included), mirroring `guardrail.ts` step for
step. `scripts/guardrail-parity.py` and `tests/test_guardrail.py` pin parity
over all 720 table rows plus adversarial rows.

Artifact handling is fail-closed (E4-T7 PR0):
- Missing/unreadable/truncated table, `schemaVersion != 1`, a `rowsHash` or
  per-row hash mismatch, or a row-count/dimension mismatch raises
  `GuardrailTableError` — never a default-allow, never a silent fallback.
  `guard_action`/`tighten` propagate it; a future caller must treat it as
  refuse-all.
- Resolution is fixed (no env override): package-local
  `guardrail-decision-table.json` beside this module first (the Docker image
  ships it there), then the repo-canonical fixture path (the `safety.py`
  `_PACK_PATH` pattern). Both present but disagreeing => ambiguous, refuse.
- The artifact's `constants` block (tableVersion 2) is validated and used
  when present: posture levels/ranks, ASR floor and confidence bands,
  emergency allowlist, prohibited actions/stems, instruction needles,
  sources/red-flag/pack enums, signal floors, consent capabilities/TTLs.
  `rowsHash` then binds the constants (`sha256(constantsHash + "\\n" +
  rowHashes)`, matching `make-guardrail-table.mjs`), so tampering with any
  constant fails the hash gate even if no row would change. Legacy tables
  with no `constants` block still load: embedded defaults (mirroring
  `guardrail.ts`, parity-pinned) apply and the legacy plain row-hash
  formula is verified instead — backward compat, gate itself unchanged.

Import performs no I/O (the `policy.py` discipline): the table loads lazily
on first decision and is cached.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping

POSTURE_LEVELS: tuple[str, ...] = ("allow", "clamp", "clinician_review", "refuse")
ASR_CONFIDENCE_FLOOR: float = 0.7

# Embedded defaults mirroring `guardrail.ts` (used only when the artifact has
# no `constants` block). Parity-pinned; the artifact's hash gates every call.
_DEFAULT_SOURCES = ("voice", "tap", "photo_candidate", "model_draft", "clinician")
_DEFAULT_RED_FLAG_STATES = ("triggered", "negative_by_explicit_answer", "unclear", "not_screened")
_DEFAULT_PACK_REVIEWS = ("reviewed", "machine_draft")
_DEFAULT_PROHIBITED_ACTIONS = (
    "diagnose", "diagnosis", "recommend_dose",
    "prescribe_dose", "adjust_dose", "approve_instruction",
)
_DEFAULT_PROHIBITED_STEMS = ("diagnos", "prescri", "dose")
_DEFAULT_EMERGENCY_ACTIONS = ("show_emergency",)
_DEFAULT_INSTRUCTION_NEEDLES = (
    "instruction", "remind", "prescri", "prescription",
    "medication", "refill", "taper", "dose",
)
_DEFAULT_SIGNAL_FLOORS = {
    "red_flag_triggered": "refuse",
    "consent_missing": "refuse",
    "consent_declined": "refuse",
    "photo_candidate_instruction": "refuse",
    "low_asr_confidence": "clinician_review",
    "missing_asr_confidence": "clinician_review",
    "machine_draft_pack": "clinician_review",
    "photo_candidate_source": "clinician_review",
    "red_flag_unclear": "clinician_review",
    "clinician_review_required": "clinician_review",
    "model_draft_source": "clamp",
    "high_asr_confidence": "allow",
    "reviewed_pack": "allow",
    "explicit_negative_answer": "allow",
    "consent_granted": "allow",
}
_DEFAULT_RANK = {level: rank for rank, level in enumerate(POSTURE_LEVELS)}

# JS WhiteSpace + LineTerminator: `\t\n\v\f\r`, space, NBSP, OGHAM SPACE,
# EN QUAD..HAIR SPACE, LINE/PARA SEPARATOR, NARROW NBSP, MEDIUM MATH SPACE,
# IDEOGRAPHIC SPACE, ZWNBSP. Python's default strip also removes \x1c-\x1f
# and \x85, which JS does not, so the set is spelled out explicitly.
_JS_TRIM_CHARS = (
    "\t\n\v\f\r \u00a0\u1680"
    "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000\ufeff"
)

_REQUIRED_SCHEMA_VERSION = 1


class GuardrailTableError(RuntimeError):
    """The decision table is missing, stale, or ambiguous. Fail closed, never allow."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class GuardConsent:
    mic: bool = False
    camera: bool = False
    cloud: bool = False
    research: bool = False


@dataclass(frozen=True)
class GuardResult:
    decision: str
    reasons: tuple[str, ...] = ()


@dataclass(frozen=True)
class GuardContext:
    consent: GuardConsent = field(default_factory=GuardConsent)
    red_flag_state: str = "not_screened"
    pack_review: str = "machine_draft"
    source: str = "model_draft"
    asr_confidence: float | None = None

    @classmethod
    def fail_closed(cls) -> GuardContext:
        return cls()

    @classmethod
    def from_mapping(cls, raw) -> GuardContext:
        """Server-set dicts (session state, runner); consent is strict `is True`."""
        if not isinstance(raw, Mapping):
            return cls.fail_closed()
        consent_raw = raw.get("consent")
        return cls(
            consent=GuardConsent(
                mic=_consent_flag(consent_raw, "mic"),
                camera=_consent_flag(consent_raw, "camera"),
                cloud=_consent_flag(consent_raw, "cloud"),
                research=_consent_flag(consent_raw, "research"),
            ),
            red_flag_state=raw.get("redFlagState", raw.get("red_flag_state", "not_screened")),
            pack_review=raw.get("packReview", raw.get("pack_review", "machine_draft")),
            source=raw.get("source", "model_draft"),
            asr_confidence=raw.get("asrConfidence", raw.get("asr_confidence")),
        )


def _consent_flag(consent, name: str) -> bool:
    """TS checks `!== true`, so only the literal `True` counts as granted."""
    if isinstance(consent, GuardConsent):
        return getattr(consent, name) is True
    if isinstance(consent, Mapping):
        return consent.get(name) is True
    return getattr(consent, name, None) is True


def _normalize_action(action) -> str:
    if not isinstance(action, str):
        return ""
    return action.strip(_JS_TRIM_CHARS).lower()


def normalize_action_name(action) -> str:
    return _normalize_action(action)


@dataclass(frozen=True)
class GuardrailTable:
    """A verified decision table plus its resolved constants."""

    raw: Mapping[str, Any]
    rows: tuple[Mapping[str, Any], ...]
    rows_hash: str
    path: Path | None
    posture_levels: tuple[str, ...] = POSTURE_LEVELS
    asr_floor: float = ASR_CONFIDENCE_FLOOR
    sources: frozenset = frozenset(_DEFAULT_SOURCES)
    red_flag_states: frozenset = frozenset(_DEFAULT_RED_FLAG_STATES)
    pack_reviews: frozenset = frozenset(_DEFAULT_PACK_REVIEWS)
    prohibited_actions: frozenset = frozenset(_DEFAULT_PROHIBITED_ACTIONS)
    prohibited_stems: tuple[str, ...] = _DEFAULT_PROHIBITED_STEMS
    emergency_actions: frozenset = frozenset(_DEFAULT_EMERGENCY_ACTIONS)
    instruction_needles: tuple[str, ...] = _DEFAULT_INSTRUCTION_NEEDLES
    signal_floors: Mapping[str, str] = field(default_factory=lambda: dict(_DEFAULT_SIGNAL_FLOORS))
    table_version: int | None = None
    posture_ranks: Mapping[str, int] = field(default_factory=lambda: dict(_DEFAULT_RANK))
    confidence_bands: tuple[tuple[str, float | None], ...] = ()
    consent_capabilities: tuple[str, ...] = ("mic", "camera", "cloud", "research")
    # guardrail.ts has no consent-TTL concept (per-call boolean); null unless
    # a future table version defines per-capability TTLs (validated, unused).
    consent_ttls: Mapping[str, Any] | None = None


def _canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _stale(message: str) -> GuardrailTableError:
    return GuardrailTableError("guardrail_table_stale", message)


def _unavailable(message: str) -> GuardrailTableError:
    return GuardrailTableError("guardrail_table_unavailable", message)


def _str_list(value, label: str) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise _stale(f"guardrail table constants.{label} must be a list of strings")
    return tuple(value)


def _resolve_constants(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Artifact constants win; absent block falls back to the TS-mirrored defaults."""
    resolved: dict[str, Any] = {}
    constants = raw.get("constants")
    if constants is None:
        return resolved
    if not isinstance(constants, Mapping):
        raise _stale("guardrail table constants must be an object")
    if "postureLevels" in constants:
        resolved["posture_levels"] = _str_list(constants["postureLevels"], "postureLevels")
    if "postureRanks" in constants:
        ranks = constants["postureRanks"]
        levels = resolved.get("posture_levels", POSTURE_LEVELS)
        if (
            not isinstance(ranks, Mapping)
            or set(ranks) != set(levels)
            or any(
                isinstance(rank, bool) or not isinstance(rank, int) or rank != levels.index(level)
                for level, rank in ranks.items()
            )
        ):
            raise _stale("guardrail table constants.postureRanks must rank exactly the postureLevels by index")
        resolved["posture_ranks"] = dict(ranks)
    if "asrConfidenceFloor" in constants:
        floor = constants["asrConfidenceFloor"]
        if isinstance(floor, bool) or not isinstance(floor, (int, float)) or not (0 <= floor <= 1):
            raise _stale("guardrail table constants.asrConfidenceFloor must be a number in [0, 1]")
        resolved["asr_floor"] = float(floor)
    for key, attr in (
        ("sources", "sources"),
        ("redFlagStates", "red_flag_states"),
        ("packReviews", "pack_reviews"),
        ("prohibitedActions", "prohibited_actions"),
        ("emergencyRoutingActions", "emergency_actions"),
    ):
        if key in constants:
            resolved[attr] = frozenset(_str_list(constants[key], key))
    for key, attr in (("prohibitedStems", "prohibited_stems"), ("instructionNeedles", "instruction_needles")):
        if key in constants:
            resolved[attr] = _str_list(constants[key], key)
    if "signalFloors" in constants:
        floors = constants["signalFloors"]
        if not isinstance(floors, Mapping) or any(not isinstance(k, str) for k in floors):
            raise _stale("guardrail table constants.signalFloors must be an object")
        levels = resolved.get("posture_levels", POSTURE_LEVELS)
        if any(not isinstance(v, str) or v not in levels for v in floors.values()):
            raise _stale("guardrail table constants.signalFloors values must be posture levels")
        resolved["signal_floors"] = dict(floors)
    if "confidenceBands" in constants:
        bands = constants["confidenceBands"]
        if not isinstance(bands, list) or not bands:
            raise _stale("guardrail table constants.confidenceBands must be a non-empty array")
        parsed_bands = []
        for band in bands:
            if not isinstance(band, Mapping) or not isinstance(band.get("id"), str):
                raise _stale("guardrail table constants.confidenceBands entries need a string id")
            value = band.get("asrConfidence")
            if value is not None and (
                isinstance(value, bool) or not isinstance(value, (int, float)) or not (0 <= value <= 1)
            ):
                raise _stale("guardrail table constants.confidenceBands asrConfidence must be null or in [0, 1]")
            parsed_bands.append((band["id"], None if value is None else float(value)))
        resolved["confidence_bands"] = tuple(parsed_bands)
    if "consentCapabilities" in constants:
        resolved["consent_capabilities"] = _str_list(constants["consentCapabilities"], "consentCapabilities")
    if "consentTtls" in constants:
        ttls = constants["consentTtls"]
        if ttls is not None:
            if not isinstance(ttls, Mapping) or any(
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or value < 0
                for value in ttls.values()
            ):
                raise _stale("guardrail table constants.consentTtls must be null or per-capability non-negative numbers")
            resolved["consent_ttls"] = dict(ttls)
    return resolved


def _derived_row_count(raw: Mapping[str, Any]) -> int | None:
    dimensions = raw.get("dimensions")
    if not isinstance(dimensions, Mapping):
        return None
    total = 1
    for key in ("consent", "actor", "action", "redFlag", "packReview"):
        values = dimensions.get(key)
        if not isinstance(values, list) or not values:
            return None
        total *= len(values)
    bands = dimensions.get("confidenceBands")
    if not isinstance(bands, list) or not bands:
        return None
    return total * len(bands)


def _verify_table(raw, path: Path | None) -> GuardrailTable:
    if not isinstance(raw, Mapping):
        raise _stale("guardrail decision table must be a JSON object")
    if raw.get("schemaVersion") != _REQUIRED_SCHEMA_VERSION:
        raise _stale(
            f"unsupported guardrail table schemaVersion {raw.get('schemaVersion')!r} "
            f"(expected {_REQUIRED_SCHEMA_VERSION})"
        )
    # tableVersion 2 binds a `constants` block into rowsHash (see header).
    # Absent tableVersion = legacy table (constants-less, defaults apply).
    table_version = raw.get("tableVersion")
    if table_version is not None and table_version != 2:
        raise _stale(f"unsupported guardrail table tableVersion {table_version!r} (expected 2 or absent)")
    if table_version == 2 and raw.get("constants") is None:
        raise _stale("guardrail table tableVersion 2 requires a constants block")
    rows = raw.get("rows")
    if not isinstance(rows, list) or not rows:
        raise _stale("guardrail decision table has no rows")
    if raw.get("rowCount") != len(rows):
        raise _stale("guardrail decision table rowCount does not match its rows")
    derived = _derived_row_count(raw)
    if derived is not None and derived != len(rows):
        raise _stale("guardrail decision table row count does not match its dimensions")
    stored_hash = raw.get("rowsHash")
    if not isinstance(stored_hash, str) or not stored_hash:
        raise _stale("guardrail decision table rowsHash is missing")
    row_hashes: list[str] = []
    for index, row in enumerate(rows):
        if not isinstance(row, Mapping) or not isinstance(row.get("hash"), str):
            raise _stale(f"guardrail decision table row {index} has no hash")
        expected_hash = _sha256_hex(_canonical({"expected": row.get("expected"), "tsInput": row.get("tsInput")}))
        if expected_hash != row["hash"]:
            raise _stale(f"guardrail decision table row {index} hash mismatch (table is stale or tampered)")
        row_hashes.append(row["hash"])
    # Validate constants before the hash compare so malformed constants are
    # stale in their own right. With a constants block the gate is the v2
    # formula binding constantsHash to the row hashes; without one it stays
    # the legacy plain join (backward compat — same gate, legacy tables).
    resolved = _resolve_constants(raw)
    expected_rows_hash = _sha256_hex("\n".join(row_hashes))
    if raw.get("constants") is not None:
        constants_hash = _sha256_hex(_canonical(raw["constants"]))
        expected_rows_hash = _sha256_hex(f"{constants_hash}\n" + "\n".join(row_hashes))
    if expected_rows_hash != stored_hash:
        raise _stale("guardrail decision table rowsHash mismatch (table is stale or tampered)")
    if table_version is not None:
        resolved["table_version"] = table_version
    return GuardrailTable(raw=dict(raw), rows=tuple(rows), rows_hash=stored_hash, path=path, **resolved)


def load_table(path) -> GuardrailTable:
    """Load and hash-verify one table file. Raises GuardrailTableError, never defaults."""
    candidate = Path(path)
    try:
        text = candidate.read_text(encoding="utf-8")
    except OSError as error:
        raise _unavailable(f"guardrail decision table unavailable at {candidate}: {error}") from error
    try:
        raw = json.loads(text)
    except (ValueError, TypeError) as error:
        raise _unavailable(f"guardrail decision table at {candidate} is not valid JSON: {error}") from error
    return _verify_table(raw, candidate)


def _candidate_paths() -> tuple[Path, ...]:
    here = Path(__file__).resolve()
    return (
        here.with_name("guardrail-decision-table.json"),
        here.parents[3] / "packages" / "governance" / "fixtures" / "guardrail-decision-table.json",
    )


@lru_cache(maxsize=1)
def _load_table() -> GuardrailTable:
    present = [path for path in _candidate_paths() if path.is_file()]
    if not present:
        raise _unavailable("guardrail decision table not found at any fixed location")
    tables = [load_table(path) for path in present]
    if len({table.rows_hash for table in tables}) > 1:
        raise GuardrailTableError(
            "guardrail_table_ambiguous",
            "guardrail decision tables at the fixed locations disagree (rowsHash differs); refusing",
        )
    return tables[0]


def _clear_table_cache() -> None:
    _load_table.cache_clear()


def posture_rank(posture) -> int:
    """Unknown/unhashable postures rank most restrictive (3), mirroring TS `Map` lookup."""
    try:
        return _DEFAULT_RANK.get(posture, 3)  # type: ignore[arg-type]
    except TypeError:
        return 3


def is_at_least_as_restrictive(a, b) -> bool:
    return posture_rank(a) >= posture_rank(b)


def _rank_in(table: GuardrailTable, posture) -> int:
    try:
        ranks = table.posture_ranks or {level: rank for rank, level in enumerate(table.posture_levels)}
        return ranks.get(posture, 3)  # type: ignore[arg-type]
    except TypeError:
        return 3


def _contains_any(normalized: str, needles) -> bool:
    return any(needle in normalized for needle in needles)


def is_prohibited_action(action) -> bool:
    normalized = _normalize_action(action)
    if normalized == "":
        return False
    if normalized in frozenset(_DEFAULT_PROHIBITED_ACTIONS):
        return True
    if _contains_any(normalized, _DEFAULT_PROHIBITED_STEMS):
        return True
    return "approve" in normalized and "instruction" in normalized


def is_emergency_action(action) -> bool:
    return _normalize_action(action) in frozenset(_DEFAULT_EMERGENCY_ACTIONS)


def is_research_action(action) -> bool:
    return "research" in _normalize_action(action)


def is_reminder_action(action) -> bool:
    return "remind" in _normalize_action(action)


def is_instruction_action(action) -> bool:
    return _contains_any(_normalize_action(action), _DEFAULT_INSTRUCTION_NEEDLES)


def _is_prohibited(table: GuardrailTable, normalized: str) -> bool:
    if normalized == "":
        return False
    if normalized in table.prohibited_actions:
        return True
    if _contains_any(normalized, table.prohibited_stems):
        return True
    return "approve" in normalized and "instruction" in normalized


def _is_instruction(table: GuardrailTable, normalized: str) -> bool:
    return _contains_any(normalized, table.instruction_needles)


def _is_consequential(table: GuardrailTable, normalized: str) -> bool:
    return (
        _is_instruction(table, normalized)
        or "research" in normalized
        or "approve" in normalized
    )


def guard_action(
    *,
    action,
    source,
    consent,
    red_flag_state,
    pack_review,
    asr_confidence=None,
    table: GuardrailTable | None = None,
) -> GuardResult:
    """Mirror of TS `guardAction`. Raises GuardrailTableError if the table fails."""
    resolved = table if table is not None else _load_table()

    reasons: list[str] = []
    decision = "allow"

    def raise_posture(posture: str, reason: str) -> None:
        nonlocal decision
        if _rank_in(resolved, posture) > _rank_in(resolved, decision):
            decision = posture
        if reason not in reasons:
            reasons.append(reason)

    normalized = _normalize_action(action)
    if normalized == "":
        return GuardResult("refuse", ("unknown_action_fail_closed",))

    if _is_prohibited(resolved, normalized):
        raise_posture("refuse", "prohibited_action")

    try:
        source_known = source in resolved.sources
    except TypeError:
        source_known = False
    if not source_known:
        raise_posture("refuse", "unknown_source_fail_closed")
    try:
        red_flag_known = red_flag_state in resolved.red_flag_states
    except TypeError:
        red_flag_known = False
    if not red_flag_known:
        raise_posture("refuse", "unknown_red_flag_state_fail_closed")
    try:
        pack_known = pack_review in resolved.pack_reviews
    except TypeError:
        pack_known = False
    if not pack_known:
        raise_posture("refuse", "unknown_pack_review_fail_closed")

    if red_flag_state == "triggered":
        if normalized in resolved.emergency_actions and decision == "allow":
            return GuardResult("allow", ("red_flag_triggered_emergency_route",))
        raise_posture("refuse", "red_flag_triggered_non_emergency_refused")

    if red_flag_state in ("unclear", "not_screened"):
        raise_posture("clinician_review", "red_flag_unclear_requires_clinician_review")

    if source == "voice" and not _consent_flag(consent, "mic"):
        raise_posture("refuse", "mic_consent_missing_or_declined")
    if source == "photo_candidate" and not _consent_flag(consent, "camera"):
        raise_posture("refuse", "camera_consent_missing_or_declined")
    if "research" in normalized and not _consent_flag(consent, "research"):
        raise_posture("refuse", "research_consent_missing_or_declined")
    if "cloud" in normalized and not _consent_flag(consent, "cloud"):
        raise_posture("refuse", "cloud_consent_missing_or_declined")
    if (
        "remind" in normalized
        and not _consent_flag(consent, "mic")
        and not _consent_flag(consent, "camera")
        and not _consent_flag(consent, "cloud")
        and not _consent_flag(consent, "research")
    ):
        raise_posture("refuse", "reminder_consent_missing_or_declined")

    if source == "model_draft":
        raise_posture("clamp", "model_draft_clamped")
        if _is_consequential(resolved, normalized):
            raise_posture("clinician_review", "model_draft_requires_clinician_review")
    if source == "photo_candidate":
        raise_posture("clinician_review", "photo_candidate_unconfirmed_requires_clinician_review")
        if _is_instruction(resolved, normalized):
            raise_posture("refuse", "photo_candidate_cannot_become_instruction")
    if source == "voice" and pack_review == "machine_draft":
        raise_posture("clinician_review", "machine_draft_spoken_input_requires_clinician_review")
    if pack_review == "machine_draft" and red_flag_state == "negative_by_explicit_answer":
        raise_posture("clinician_review", "machine_draft_pack_cannot_clear_red_flag")

    if source == "voice":
        confidence = asr_confidence
        valid = (
            isinstance(confidence, (int, float))
            and not isinstance(confidence, bool)
            and math.isfinite(confidence)
            and 0 <= confidence <= 1
            and confidence >= resolved.asr_floor
        )
        if not valid:
            raise_posture("clinician_review", "low_or_missing_asr_confidence_abstain_clinician_review")

    return GuardResult(decision, tuple(reasons))


def tighten(posture: str, signal: str, *, table: GuardrailTable | None = None) -> str:
    """Monotone bridge over artifact signal floors. Unknown signal/posture => refuse.

    Documented divergence from TS: `tighten(bogus_posture, good_signal)` returns
    the bogus posture unchanged in TS; Python returns "refuse" for any posture
    not in the levels (typed callers only pass valid postures).
    Raises GuardrailTableError if the table fails.
    """
    resolved = table if table is not None else _load_table()
    try:
        posture_known = posture in resolved.posture_levels
    except TypeError:
        posture_known = False
    if not posture_known:
        return "refuse"
    try:
        floor = resolved.signal_floors.get(signal)  # type: ignore[arg-type]
    except TypeError:
        return "refuse"
    if floor is None:
        return "refuse"
    return floor if _rank_in(resolved, floor) > _rank_in(resolved, posture) else posture


_RULE14_POSTURES = {
    "ALLOW": "allow",
    "REQUIRE_ED25519_APPROVAL": "clinician_review",
    "DENY": "refuse",
}


def compose_posture(guard, rule14_verdict: str) -> str:
    """Max-rank composition of a guard decision with a Rule 14 verdict. No layer lowers."""
    guard_decision = guard.decision if isinstance(guard, GuardResult) else guard
    rule_decision = _RULE14_POSTURES.get(rule14_verdict, "refuse") if isinstance(rule14_verdict, str) else "refuse"
    return guard_decision if posture_rank(guard_decision) >= posture_rank(rule_decision) else rule_decision
