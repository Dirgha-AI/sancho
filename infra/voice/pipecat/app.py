"""Pipecat telephony lane.

This is the phone channel. It exists as a separate service for one reason: a PSTN
call arrives as SIP, not WebRTC, and Pipecat is the mature Python tool for that
transport. It owns no clinical logic — every utterance goes through the same
deterministic gate the browser lane uses, over a local boundary, and that boundary
fails closed.

Until a SIP trunk and number exist, the lane runs its turn pipeline against an
HTTP ingress so the governance boundary is exercised for real. `transport.py`
names exactly where a SIP transport plugs in.
"""

from __future__ import annotations

import asyncio
import logging
import os
from dataclasses import dataclass

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

log = logging.getLogger("sancho.telephony")

GATE_URL = os.environ.get("GATE_URL", "http://agent:8080/v1/voice/gate")
INTERNAL_TOKEN = os.environ.get("VOICE_INTERNAL_TOKEN", "")
GATE_TIMEOUT_S = float(os.environ.get("GATE_TIMEOUT_MS", "250")) / 1000
TELEPHONY_ENABLED = os.environ.get("TELEPHONY_ENABLED", "false").lower() == "true"

app = FastAPI(title="sancho-telephony")


class TurnIn(BaseModel):
    transcript: str
    language: str = "hi-Latn"
    languagesSpoken: list[str] = []
    answers: dict[str, str] = {}


class TurnOut(BaseModel):
    action: str
    state: str
    reason: str
    evidence: list[dict] = []


@dataclass(frozen=True)
class GateAnswer:
    action: str
    state: str
    reason: str
    evidence: tuple[dict, ...]

    @property
    def escalate(self) -> bool:
        return self.action == "emergency"


REFUSE = GateAnswer(
    action="emergency",
    state="triggered",
    reason="gate_unreachable",
    evidence=(),
)


async def ask_gate(payload: TurnIn) -> GateAnswer:
    """The governance boundary. Every failure mode refuses: unreachable, slow,
    wrong status, unparseable body. A gate that cannot answer is a no."""
    if not INTERNAL_TOKEN:
        log.error("no internal token configured; refusing every turn")
        return REFUSE
    try:
        async with httpx.AsyncClient(timeout=GATE_TIMEOUT_S) as client:
            response = await client.post(
                GATE_URL,
                json={
                    "transcript": payload.transcript,
                    "language": payload.language,
                    "languagesSpoken": payload.languagesSpoken or [payload.language],
                    "answers": payload.answers,
                },
                headers={"authorization": f"Bearer {INTERNAL_TOKEN}"},
            )
    except Exception:
        log.warning("gate unreachable; refusing turn")
        return REFUSE

    if response.status_code != 200:
        log.warning("gate returned %s; refusing turn", response.status_code)
        return REFUSE

    try:
        body = response.json()
        state = str(body["state"])
        action = str(body["route"])
    except Exception:
        log.warning("gate body unparseable; refusing turn")
        return REFUSE

    if action not in {"emergency", "clinician_review", "clinician_review_unclear"}:
        return REFUSE

    return GateAnswer(
        action=action,
        state=state,
        reason=str(body.get("reason", "rule_table")),
        evidence=tuple(body.get("evidence", ())),
    )


@app.get("/health")
async def health() -> dict[str, object]:
    return {"status": "ok", "telephonyEnabled": TELEPHONY_ENABLED}


@app.post("/v1/telephony/turn", response_model=TurnOut)
async def turn(payload: TurnIn) -> TurnOut:
    """One patient utterance, gated before any speech or model work happens."""
    answer = await ask_gate(payload)
    if answer.escalate:
        log.info("escalating turn: %s", answer.reason)
    return TurnOut(
        action=answer.action,
        state=answer.state,
        reason=answer.reason,
        evidence=list(answer.evidence),
    )


@app.get("/v1/telephony/transport")
async def transport() -> dict[str, object]:
    """Where a SIP transport plugs in, and why it is not running yet."""
    return {
        "telephonyEnabled": TELEPHONY_ENABLED,
        "sipConfigured": bool(os.environ.get("SIP_TRUNK_URI")),
        "transport": "sip",
        "ingress": "http",
        "note": (
            "A SIP trunk and a provisioned number are required before Pipecat's SIP "
            "serializer can carry a real call. The gate boundary is exercised in this "
            "lane's tests without one."
        ),
    }
