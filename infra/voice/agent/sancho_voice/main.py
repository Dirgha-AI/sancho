"""Agent entrypoint: register with LiveKit, then run one intake session per room."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
from pathlib import Path

import aiohttp
from livekit import rtc
from livekit.agents import AgentServer, JobContext, cli

from sancho_agents import redflags

from .http_api import start_http
from .session import IntakeSession, Question
from .speech import SpeechClient

log = logging.getLogger("sancho.voice")

AGENT_NAME = "sancho-intake"
LANGUAGES = ("hi-Latn", "hi", "en")


def load_questions() -> list[Question]:
    raw = json.loads(redflags.pack_path().read_text(encoding="utf-8"))
    return [
        Question(id=question["id"], prompts=dict(question["text"]))
        for question in raw.get("questions", [])
    ]


def pick_language(metadata: dict[str, str], participant_language: str | None) -> str:
    candidate = participant_language or metadata.get("language") or "hi-Latn"
    return candidate if candidate in LANGUAGES else "hi-Latn"


server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def intake(ctx: JobContext) -> None:
    await ctx.connect()
    metadata: dict[str, str] = {}
    try:
        metadata = json.loads(ctx.room.metadata or "{}")
    except ValueError:
        log.warning("room metadata is not JSON; using defaults")
    language = pick_language(metadata, None)
    case_id = str(metadata.get("caseId") or ctx.room.name)
    log.info("session start room=%s case=%s language=%s", ctx.room.name, case_id, language)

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
            case_id=case_id,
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
        "session end room=%s escalated=%s turns=%d", ctx.room.name, result.escalated, len(result.turns)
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
