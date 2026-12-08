"""Agent entrypoint: validate the dispatch, confirm the caller, then run intake.

Order matters. The agent validates server-issued job metadata and confirms a
remote caller is still in the room *before* it connects. Connecting first can
recreate an empty room after the caller has hung up, and a duplicate intake is a
failed call recorded as a completed one.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
from dataclasses import dataclass

import aiohttp
from livekit import api
from livekit.agents import AgentServer, JobContext, cli

from sancho_agents import redflags

from .http_api import start_http
from .session import IntakeSession, Question
from .speech import SpeechClient

log = logging.getLogger("sancho.voice")

AGENT_NAME = "sancho-intake"
LANGUAGES = ("hi-Latn", "hi", "en")

METADATA_MAX_BYTES = 2048
_REQUIRED_FIELDS = ("call_ref", "policy")
_OPTIONAL_FIELDS = ("language",)
_CALL_REF = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{7,63}$")
_POLICY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

# Fixed log codes. A refusal names the branch that refused; it never echoes the
# metadata value that caused it.
CODE_METADATA_MISSING = "voice.intake.metadata_missing"
CODE_METADATA_INVALID = "voice.intake.metadata_invalid"
CODE_METADATA_UNSUPPORTED = "voice.intake.metadata_unsupported"
CODE_CALLER_ABSENT = "voice.intake.caller_absent"
CODE_CALLER_UNVERIFIED = "voice.intake.caller_unverified"

_AGENT_KINDS = frozenset({"AGENT", "INGRESS", "EGRESS"})


class IntakeContextError(Exception):
    """A dispatch that must not start intake. `code` is safe to log."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class DispatchContext:
    call_ref: str
    policy: str
    language: str


def parse_job_metadata(raw: object) -> DispatchContext:
    """Parse server-issued dispatch metadata, rejecting everything unexpected.

    Only `call_ref`, `policy`, and an optional `language` are accepted. The
    values are opaque tokens; a case id, phone number, name, or free text fails
    validation rather than entering the session. Room metadata is never read:
    only the job metadata stamped by the server-side dispatch is trusted.
    """
    if raw is None or raw == "":
        raise IntakeContextError(CODE_METADATA_MISSING)
    if not isinstance(raw, str):
        raise IntakeContextError(CODE_METADATA_INVALID)
    if len(raw.encode("utf-8")) > METADATA_MAX_BYTES:
        raise IntakeContextError(CODE_METADATA_UNSUPPORTED)
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        raise IntakeContextError(CODE_METADATA_INVALID) from None
    if not isinstance(parsed, dict):
        raise IntakeContextError(CODE_METADATA_INVALID)

    unknown = set(parsed) - set(_REQUIRED_FIELDS) - set(_OPTIONAL_FIELDS)
    if unknown:
        raise IntakeContextError(CODE_METADATA_UNSUPPORTED)
    for field in _REQUIRED_FIELDS:
        if field not in parsed:
            raise IntakeContextError(CODE_METADATA_MISSING)
        if not isinstance(parsed[field], str) or not parsed[field]:
            raise IntakeContextError(CODE_METADATA_INVALID)

    call_ref = parsed["call_ref"]
    policy = parsed["policy"]
    if not _CALL_REF.fullmatch(call_ref) or not _POLICY.fullmatch(policy):
        raise IntakeContextError(CODE_METADATA_INVALID)

    language = parsed.get("language", "hi-Latn")
    if not isinstance(language, str):
        raise IntakeContextError(CODE_METADATA_INVALID)
    if language not in LANGUAGES:
        raise IntakeContextError(CODE_METADATA_UNSUPPORTED)

    return DispatchContext(call_ref=call_ref, policy=policy, language=language)


def pick_language(metadata: dict[str, str], participant_language: str | None) -> str:
    candidate = participant_language or metadata.get("language") or "hi-Latn"
    return candidate if candidate in LANGUAGES else "hi-Latn"


def _opaque_room_ref(room_name: str) -> str:
    """A stable room reference that does not expose a DID or caller number."""
    return "room-" + hashlib.sha256(room_name.encode("utf-8")).hexdigest()[:16]


def _job_id(ctx: JobContext) -> str:
    return getattr(getattr(ctx, "job", None), "id", "") or "unknown"


def _room_name(ctx: JobContext) -> str:
    # `ctx.room` may not be connected yet, so prefer the room named in the job.
    job_room = getattr(getattr(ctx, "job", None), "room", None)
    if isinstance(job_room, str) and job_room:
        return job_room
    job_room_name = getattr(job_room, "name", "")
    if isinstance(job_room_name, str) and job_room_name:
        return job_room_name
    return getattr(getattr(ctx, "room", None), "name", "") or ""


def _participant_identity(participant: object) -> str:
    identity = getattr(participant, "identity", "")
    return identity if isinstance(identity, str) else ""


def _is_remote_caller(participant: object) -> bool:
    if not _participant_identity(participant):
        return False
    kind = getattr(participant, "kind", None)
    name = kind if isinstance(kind, str) else getattr(kind, "name", "")
    return str(name).upper() not in _AGENT_KINDS


def _room_has_caller(ctx: JobContext) -> bool:
    remote = getattr(getattr(ctx, "room", None), "remote_participants", None) or {}
    return any(_is_remote_caller(participant) for participant in remote.values())


async def list_room_participants(room_name: str) -> list[object]:
    """List participants with server credentials, before the agent connects.

    The job's room is not joined yet, so the local `remote_participants` view may
    be empty. A server-side RoomService call answers whether the dispatched
    caller is still present without creating a room or a participant.
    """
    url = os.environ.get("LIVEKIT_URL", "").strip()
    key = os.environ.get("LIVEKIT_API_KEY", "").strip()
    secret = os.environ.get("LIVEKIT_API_SECRET", "").strip()
    if not (url and key and secret):
        raise IntakeContextError(CODE_CALLER_UNVERIFIED)
    try:
        async with api.LiveKitAPI(url, key, secret) as client:
            response = await client.room.list_participants(
                api.ListParticipantsRequest(room=room_name)
            )
    except Exception:
        # The presence check is fail-closed: an unavailable API is not evidence
        # that the caller is still there.
        raise IntakeContextError(CODE_CALLER_UNVERIFIED) from None
    return list(getattr(response, "participants", []) or [])


async def caller_present(ctx: JobContext) -> bool:
    """True only when a live remote participant is visible for this room."""
    if _room_has_caller(ctx):
        return True
    room_name = _room_name(ctx)
    if not room_name:
        raise IntakeContextError(CODE_CALLER_UNVERIFIED)
    participants = await list_room_participants(room_name)
    return any(_is_remote_caller(participant) for participant in participants)


def _refuse(ctx: JobContext, code: str) -> None:
    log.error(
        "intake refused code=%s job=%s room_ref=%s",
        code,
        _job_id(ctx),
        _opaque_room_ref(_room_name(ctx)),
    )
    ctx.shutdown()


def load_questions() -> list[Question]:
    raw = json.loads(redflags.pack_path().read_text(encoding="utf-8"))
    return [
        Question(id=question["id"], prompts=dict(question["text"]))
        for question in raw.get("questions", [])
    ]


server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def intake(ctx: JobContext) -> None:
    job = getattr(ctx, "job", None)
    job_id = _job_id(ctx)

    # 1. Server-issued metadata only. A missing or malformed dispatch is refused
    #    before any connect, API call, transcript, model call, or recording.
    try:
        dispatch = parse_job_metadata(getattr(job, "metadata", None))
    except IntakeContextError as exc:
        _refuse(ctx, exc.code)
        return

    # 2. The caller may have hung up between dispatch and this process starting.
    #    Do not connect or create an intake for an empty room.
    try:
        present = await caller_present(ctx)
    except IntakeContextError as exc:
        _refuse(ctx, exc.code)
        return
    if not present:
        log.warning(
            "intake skipped code=%s job=%s room_ref=%s",
            CODE_CALLER_ABSENT,
            job_id,
            _opaque_room_ref(_room_name(ctx)),
        )
        ctx.shutdown()
        return

    await ctx.connect()

    call_ref = dispatch.call_ref
    language = dispatch.language
    # `case_id` carries the opaque call reference until the Sancho-side case
    # resolver lands. It is never derived from room metadata and is never a raw
    # case id.
    log.info("session start job=%s call_ref=%s language=%s", job_id, call_ref, language)

    async def publish(event: dict[str, object]) -> None:
        await ctx.room.local_participant.publish_data(
            json.dumps(event).encode(), topic="sancho.transcript", reliable=True
        )

    async with aiohttp.ClientSession() as http:
        speech = SpeechClient(
            os.environ.get("SPEECH_URL", "http://speech:8000"), http, language
        )
        session = IntakeSession(
            room=ctx.room,
            speech=speech,
            questions=load_questions(),
            language=language,
            case_id=call_ref,
            on_event=publish,
        )
        result = await session.run()

    await publish(
        {
            "type": "complete",
            "escalated": result.escalated,
            "recordingId": result.recording.egress_id if result.recording else None,
            "recordingStartedAt": result.recording.started_at_iso if result.recording else None,
            "spans": [
                {
                    "questionId": turn.question_id,
                    "startMs": turn.start_ms,
                    "endMs": turn.end_ms,
                    "text": turn.text,
                    "answer": turn.answer,
                }
                for turn in result.turns
            ],
            "readiness": readiness(),
        }
    )
    log.info(
        "session end job=%s call_ref=%s escalated=%s turns=%d",
        job_id,
        call_ref,
        result.escalated,
        len(result.turns),
    )


def readiness() -> dict[str, object]:
    return {
        "gate": "in-process",
        "reviewedPack": False,
        "model": "local-scripted",
        "emergencyDialTarget": redflags.EMERGENCY_DIAL_TARGET,
    }


def main() -> None:
    if os.environ.get("AGENT_HTTP_PORT"):
        threading.Thread(target=start_http, daemon=True).start()
    cli.run_app(server)


if __name__ == "__main__":
    main()
