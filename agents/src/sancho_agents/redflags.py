"""Deterministic red-flag gate: the Python twin of `packages/core/src/redflags`.

The rule data is shared with TypeScript. Nothing here may acquire an I/O
dependency: this module is imported by the voice agent, which calls it inside the
turn loop before any model client exists.
"""

from __future__ import annotations

import json
import os
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

EMERGENCY_DIAL_TARGET = "tel:112"

_REPO_ROOT = Path(__file__).resolve().parents[3]
_DEFAULT_PACK = _REPO_ROOT / "packages" / "core" / "src" / "redflags" / "data" / "red-flags.json"

_WORD_CATEGORIES = frozenset("LMN")


@dataclass(frozen=True)
class Verdict:
    state: str
    evidence: tuple[dict[str, Any], ...]
    route: str
    dial_target: str | None


def pack_path() -> Path:
    override = os.environ.get("SANCHO_REDFLAGS_PATH", "").strip()
    return Path(override) if override else _DEFAULT_PACK


def _load_pack(reviewed: bool) -> dict[str, Any]:
    try:
        raw = json.loads(pack_path().read_text(encoding="utf-8"))
    except OSError as error:
        raise RedFlagPackError("red-flag rule table is unreadable") from error
    except ValueError as error:
        raise RedFlagPackError("red-flag rule table is not valid JSON") from error
    pack = {
        "questions": list(raw.get("questions", [])),
        "phrases": list(raw.get("phrases", [])),
    }
    if reviewed:
        for question in pack["questions"]:
            question["review"] = "reviewed"
        for phrase_list in pack["phrases"]:
            phrase_list["review"] = "reviewed"
    if not pack["questions"]:
        raise RedFlagPackError("red-flag rule table has no questions")
    return pack


class RedFlagPackError(RuntimeError):
    """Raised when the rule table cannot be trusted. The caller must escalate."""


def normalise_language_tag(tag: str) -> str:
    parts = tag.strip().replace("_", "-").split("-")
    seen_script = False
    out: list[str] = []
    for index, part in enumerate(parts):
        if index == 0:
            out.append(part.lower())
        elif not seen_script and len(part) == 4 and part.isalpha():
            seen_script = True
            out.append(part[:1].upper() + part[1:].lower())
        elif len(part) == 2 and part.isalpha():
            out.append(part.upper())
        else:
            out.append(part.lower())
    return "-".join(out)


def _parent_tag(canonical: str) -> str | None:
    index = canonical.rfind("-")
    return canonical[:index] if index > 0 else None


def fold_text(text: str) -> str:
    return unicodedata.normalize("NFC", text).lower().replace("\u03c2", "\u03c3")


def _graphemes(text: str) -> Iterable[tuple[int, str]]:
    """Yields (start offset, cluster). Approximates the cluster rules the TS
    matcher gets from `Intl.Segmenter`: a base character plus any combining marks,
    variation selectors, and ZWJ-joined continuations."""
    index = 0
    length = len(text)
    while index < length:
        start = index
        index += 1
        while index < length:
            char = text[index]
            if unicodedata.category(char).startswith("M") or char in "\ufe0e\ufe0f":
                index += 1
                continue
            if char == "\u200d" and index + 1 < length:
                index += 2
                continue
            break
        yield start, text[start:index]


def fold_with_offsets(text: str) -> tuple[str, list[int], list[int]]:
    folded: list[str] = []
    starts: list[int] = []
    ends: list[int] = []
    for start, cluster in _graphemes(text):
        for char in fold_text(cluster):
            folded.append(char)
            starts.append(start)
            ends.append(start + len(cluster))
    return "".join(folded), starts, ends


def _is_word_character(char: str | None) -> bool:
    if char is None:
        return False
    return unicodedata.category(char)[0] in _WORD_CATEGORIES


def find_phrase_matches(
    transcript: str, phrases: Sequence[str], segmentation: str
) -> list[dict[str, Any]]:
    folded, starts, ends = fold_with_offsets(transcript)
    matches: list[dict[str, Any]] = []
    for phrase in phrases:
        needle = fold_text(phrase)
        if not needle.strip():
            continue
        position = folded.find(needle)
        while position >= 0:
            last = position + len(needle)
            before = folded[max(0, position - 2) : position][-1] if position > 0 else None
            after = folded[last : last + 2][:1] or None
            after_char = after[0] if after else None
            whole_word = not _is_word_character(before) and not _is_word_character(after_char)
            if segmentation == "none" or whole_word:
                start = starts[position]
                end = ends[last - 1]
                matches.append(
                    {
                        "kind": "phrase",
                        "matchedText": transcript[start:end],
                        "start": start,
                        "end": end,
                    }
                )
            position = folded.find(needle, position + 1)
    matches.sort(key=lambda match: match["start"])
    return matches


def _phrase_list_for(pack: Mapping[str, Any], language: str) -> dict[str, Any] | None:
    for phrase_list in pack["phrases"]:
        if phrase_list.get("language") == language:
            return phrase_list
    return None


def resolve_phrase_language(pack: Mapping[str, Any], tag: str) -> str:
    normalised = normalise_language_tag(tag)
    candidate: str | None = normalised
    while candidate is not None:
        if _phrase_list_for(pack, candidate) is not None:
            return candidate
        candidate = _parent_tag(candidate)
    return normalised


def is_language_reviewed(pack: Mapping[str, Any], language: str) -> bool:
    phrase_list = _phrase_list_for(pack, language)
    if phrase_list is None or phrase_list.get("review") != "reviewed":
        return False
    return all(
        question.get("review") == "reviewed" and language in question.get("text", {})
        for question in pack["questions"]
    )


def _reviewed_phrase_lists(pack: Mapping[str, Any], tags: Sequence[str]) -> list[dict[str, Any]]:
    selected: list[dict[str, Any]] = []
    seen: set[str] = set()
    for tag in tags:
        candidate: str | None = normalise_language_tag(tag)
        while candidate is not None:
            phrase_list = _phrase_list_for(pack, candidate)
            if (
                phrase_list is not None
                and phrase_list.get("review") == "reviewed"
                and candidate not in seen
            ):
                seen.add(candidate)
                selected.append(phrase_list)
            candidate = _parent_tag(candidate)
    return selected


def _unique_phrase_evidence(matches: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: dict[str, dict[str, Any]] = {}
    for match in matches:
        seen[f"{match['start']}:{match['end']}"] = match
    return sorted(seen.values(), key=lambda match: match["start"])


def route(state: str) -> tuple[str, str | None]:
    if state == "triggered":
        return "emergency", EMERGENCY_DIAL_TARGET
    if state == "negative_by_explicit_answer":
        return "clinician_review", None
    return "clinician_review_unclear", None


def evaluate(
    transcript: str | None = None,
    language: str = "en",
    languages_spoken: Sequence[str] = (),
    answers: Mapping[str, str] | None = None,
    reviewed_pack: bool = False,
) -> Verdict:
    """Runs the screen. Raises `RedFlagPackError` when the rule table is unusable,
    which every caller must treat as escalation rather than as a clean result."""
    pack = _load_pack(reviewed_pack)
    answers = answers or {}

    evidence: list[dict[str, Any]] = [
        {"kind": "question", "questionId": question["id"]}
        for question in pack["questions"]
        if answers.get(question["id"]) == "yes"
    ]

    if transcript is not None:
        tags = [*languages_spoken, "en"]
        lists = _reviewed_phrase_lists(pack, [language, *tags])
        matches: list[dict[str, Any]] = []
        for phrase_list in lists:
            matches.extend(
                find_phrase_matches(
                    transcript, phrase_list.get("phrases", []), phrase_list.get("wordSegmentation", "spaces")
                )
            )
        evidence.extend(_unique_phrase_evidence(matches))

    if evidence:
        state = "triggered"
    else:
        all_explicit_no = bool(pack["questions"]) and all(
            answers.get(question["id"]) == "no" for question in pack["questions"]
        )
        if all_explicit_no and is_language_reviewed(pack, resolve_phrase_language(pack, language)):
            state = "negative_by_explicit_answer"
        else:
            state = "unclear"

    action, dial_target = route(state)
    return Verdict(state=state, evidence=tuple(evidence), route=action, dial_target=dial_target)
