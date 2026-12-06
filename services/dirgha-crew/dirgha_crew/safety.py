"""Deterministic red-flag screen — the Python twin of `packages/core/src/redflags`.

Same precedence as the TypeScript screen: any explicit `yes`, or any phrase from a
*reviewed* phrase list, triggers. Only when nothing triggered and every question is an
explicit `no` under a reviewed pack does the screen return
`negative_by_explicit_answer`; every other input is `unclear`. Unreviewed phrase lists
never match and never produce a negative — the bundled pack is `machine_draft`, so with
it only explicit answers can trigger. Held to the TypeScript version by
`packages/core/fixtures/redflags/parity.json` (see `tests/test_safety.py`).

Pure and synchronous, no I/O except loading the bundled pack data file. A missing pack
file fails closed to `unclear`, never to a reassuring state.
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path
from typing import Any, Mapping, Sequence

EMERGENCY_DIAL_TARGET = "tel:112"
REVIEW_STATUSES = frozenset({"reviewed", "machine_draft", "missing"})
REDFLAG_STATES = frozenset(
    {"triggered", "negative_by_explicit_answer", "unclear", "not_screened"}
)
_PACK_PATH = (
    Path(__file__).resolve().parents[3]
    / "packages"
    / "core"
    / "src"
    / "redflags"
    / "data"
    / "red-flags.json"
)


# --- language tags (twin of packages/core/src/language/tags.ts) ------------------


def normalise_language_tag(tag: str) -> str:
    parts = str(tag).strip().replace("_", "-").split("-")
    seen_script = False
    out: list[str] = []
    for index, part in enumerate(parts):
        if index == 0:
            out.append(part.lower())
        elif not seen_script and re.fullmatch(r"[a-zA-Z]{4}", part):
            seen_script = True
            out.append(part[0].upper() + part[1:].lower())
        elif re.fullmatch(r"[a-zA-Z]{2}", part):
            out.append(part.upper())
        else:
            out.append(part.lower())
    return "-".join(out)


def parent_tag(canonical: str) -> str | None:
    index = canonical.rfind("-")
    return canonical[:index] if index > 0 else None


# --- pack loading and review checks ----------------------------------------------


def load_red_flag_pack(raw: Any) -> dict[str, Any]:
    """Validate raw pack data. Raises ValueError on malformed input, mirroring the TS loader."""
    if not isinstance(raw, Mapping):
        raise ValueError("red-flag pack must be an object")
    questions = raw.get("questions")
    phrases = raw.get("phrases")
    if not isinstance(questions, list) or not questions:
        raise ValueError("red-flag pack questions must be a non-empty list")
    if not isinstance(phrases, list):
        raise ValueError("red-flag pack phrases must be a list")
    seen_ids: set[str] = set()
    for question in questions:
        if not isinstance(question, Mapping):
            raise ValueError("red-flag question must be an object")
        qid = question.get("id")
        if not isinstance(qid, str) or not qid:
            raise ValueError("red-flag question id must be a non-empty string")
        if qid in seen_ids:
            raise ValueError("duplicate red-flag question id")
        seen_ids.add(qid)
        if not isinstance(question.get("text"), Mapping):
            raise ValueError("red-flag question text must be an object")
        if question.get("review") not in REVIEW_STATUSES:
            raise ValueError("red-flag question review status is invalid")
    seen_languages: set[str] = set()
    for phrase_list in phrases:
        if not isinstance(phrase_list, Mapping):
            raise ValueError("red-flag phrase list must be an object")
        language = phrase_list.get("language")
        if not isinstance(language, str) or not language:
            raise ValueError("red-flag phrase language must be a non-empty string")
        if language in seen_languages:
            raise ValueError("duplicate red-flag phrase language")
        seen_languages.add(language)
        if phrase_list.get("wordSegmentation") not in ("spaces", "none"):
            raise ValueError("red-flag wordSegmentation is invalid")
        items = phrase_list.get("phrases")
        if (
            not isinstance(items, list)
            or not items
            or any(not isinstance(item, str) or not item for item in items)
        ):
            raise ValueError("red-flag phrases must be a non-empty list of strings")
        if phrase_list.get("review") not in REVIEW_STATUSES:
            raise ValueError("red-flag phrase list review status is invalid")
    return {"questions": list(questions), "phrases": list(phrases)}


def bundled_red_flag_pack() -> dict[str, Any] | None:
    """The pack bundled with `@sancho/core`, or None when this checkout does not carry it."""
    try:
        return load_red_flag_pack(json.loads(_PACK_PATH.read_text(encoding="utf-8")))
    except (OSError, ValueError, json.JSONDecodeError):
        return None


def _phrase_list_for(pack: Mapping[str, Any], language: str) -> Mapping[str, Any] | None:
    for phrase_list in pack.get("phrases") or []:
        if isinstance(phrase_list, Mapping) and phrase_list.get("language") == language:
            return phrase_list
    return None


def resolve_phrase_language(pack: Mapping[str, Any], tag: str) -> str:
    normalised = normalise_language_tag(tag)
    candidate: str | None = normalised
    while candidate is not None:
        if _phrase_list_for(pack, candidate) is not None:
            return candidate
        candidate = parent_tag(candidate)
    return normalised


def is_language_reviewed(pack: Mapping[str, Any], language: str) -> bool:
    phrase_list = _phrase_list_for(pack, language)
    if phrase_list is None or phrase_list.get("review") != "reviewed":
        return False
    return all(
        question.get("review") == "reviewed" and language in (question.get("text") or {})
        for question in pack.get("questions") or []
        if isinstance(question, Mapping)
    )


def reviewed_phrase_lists_for(
    pack: Mapping[str, Any], tags: Sequence[str]
) -> list[Mapping[str, Any]]:
    selected: list[Mapping[str, Any]] = []
    seen: set[int] = set()
    for tag in tags:
        candidate: str | None = normalise_language_tag(tag)
        while candidate is not None:
            phrase_list = _phrase_list_for(pack, candidate)
            if phrase_list is not None and phrase_list.get("review") == "reviewed":
                if id(phrase_list) not in seen:
                    seen.add(id(phrase_list))
                    selected.append(phrase_list)
            candidate = parent_tag(candidate)
    return selected


# --- phrase matching (twin of redflags/match.ts) ----------------------------------
# Offsets are Python string indices. `transcript[start:end]` is always the matched
# original text, which is the property callers and tests rely on.


def _fold(text: str) -> dict[str, Any]:
    """NFC + lower-case + final sigma folding, keeping a map back to original offsets.

    Folding is applied per base-character cluster (a base plus its combining marks), so
    an NFD transcript folds to the same form as an NFC phrase while offsets still point
    at the original slice.
    """
    folded_parts: list[str] = []
    starts: list[int] = []
    ends: list[int] = []
    index = 0
    while index < len(text):
        end = index + 1
        while end < len(text) and unicodedata.combining(text[end]):
            end += 1
        cluster = unicodedata.normalize("NFC", text[index:end]).lower().replace("ς", "σ")
        for char in cluster:
            folded_parts.append(char)
            starts.append(index)
            ends.append(end)
        index = end
    return {"folded": "".join(folded_parts), "starts": starts, "ends": ends}


def _fold_phrase(phrase: str) -> str:
    return unicodedata.normalize("NFC", phrase).lower().replace("ς", "σ")


def _is_word_character(character: str | None) -> bool:
    if character is None:
        return False
    return unicodedata.category(character)[0] in ("L", "M", "N")


def find_phrase_matches(
    transcript: str, phrases: Sequence[str], segmentation: str
) -> list[dict[str, Any]]:
    folded_text = _fold(transcript)
    folded: str = folded_text["folded"]
    starts: list[int] = folded_text["starts"]
    ends: list[int] = folded_text["ends"]
    matches: list[dict[str, Any]] = []
    for phrase in phrases:
        needle = _fold_phrase(phrase)
        if not needle.strip():
            continue
        from_index = 0
        while True:
            index = folded.find(needle, from_index)
            if index < 0:
                break
            last = index + len(needle)
            before = folded[index - 1] if index > 0 else None
            after = folded[last] if last < len(folded) else None
            whole_word = not _is_word_character(before) and not _is_word_character(after)
            if segmentation == "none" or whole_word:
                start, end = starts[index], ends[last - 1]
                matches.append(
                    {
                        "kind": "phrase",
                        "matchedText": transcript[start:end],
                        "start": start,
                        "end": end,
                    }
                )
            from_index = index + 1
    return sorted(matches, key=lambda match: match["start"])


# --- evaluation and routing (twins of evaluate.ts / route.ts) ---------------------


def evaluate_red_flags(
    *,
    language: str,
    transcript: str | None = None,
    answers: Mapping[str, str] | None = None,
    languages_spoken: Sequence[str] = (),
    pack: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Evaluate red flags. `pack=None` means no pack: only explicit answers can trigger."""
    answers = dict(answers or {})
    evidence: list[dict[str, Any]] = []
    questions: list[Mapping[str, Any]] = []
    if pack is not None:
        questions = [
            question
            for question in (pack.get("questions") or [])
            if isinstance(question, Mapping)
        ]
    for question in questions:
        if answers.get(str(question.get("id"))) == "yes":
            evidence.append({"kind": "question", "questionId": question.get("id")})
    if transcript is not None and pack is not None:
        tags = [language, *languages_spoken, "en"]
        phrase_matches: list[dict[str, Any]] = []
        for phrase_list in reviewed_phrase_lists_for(pack, tags):
            phrase_matches.extend(
                find_phrase_matches(
                    transcript,
                    [str(item) for item in phrase_list.get("phrases") or []],
                    str(phrase_list.get("wordSegmentation")),
                )
            )
        seen: dict[tuple[int, int], dict[str, Any]] = {}
        for match in phrase_matches:
            seen[(match["start"], match["end"])] = match
        evidence.extend(sorted(seen.values(), key=lambda item: item["start"]))
    if evidence:
        return {"state": "triggered", "evidence": evidence}
    if pack is not None and questions:
        all_no = all(answers.get(str(question.get("id"))) == "no" for question in questions)
        if all_no and is_language_reviewed(
            pack, resolve_phrase_language(pack, normalise_language_tag(language))
        ):
            return {"state": "negative_by_explicit_answer", "evidence": []}
    return {"state": "unclear", "evidence": []}


def route_red_flags(result: Mapping[str, Any]) -> dict[str, Any]:
    """Map a screen result to one action. Unknown states fall back to clinician review."""
    evidence = list(result.get("evidence") or [])
    state = result.get("state")
    if state == "triggered":
        return {"action": "emergency", "dialTarget": EMERGENCY_DIAL_TARGET, "evidence": evidence}
    if state == "negative_by_explicit_answer":
        return {"action": "clinician_review", "evidence": evidence}
    return {"action": "clinician_review_unclear", "evidence": evidence}
