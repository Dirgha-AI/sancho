"""Whole-session audio recording through LiveKit Egress.

The recording is the artifact an evidence span points at, so it starts with the
room rather than with the first turn: a complaint spoken in the opening seconds is
the one most likely to matter.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass

from livekit import api

log = logging.getLogger("sancho.voice.egress")


@dataclass(frozen=True)
class Recording:
    egress_id: str
    room: str
    started_at_iso: str


class EgressRecorder:
    def __init__(self) -> None:
        self._client: api.LiveKitAPI | None = None
        self._info: api.EgressInfo | None = None

    async def start(self, room: str, started_at_iso: str) -> Recording | None:
        url = os.environ.get("LIVEKIT_URL", "")
        key = os.environ.get("LIVEKIT_API_KEY", "")
        secret = os.environ.get("LIVEKIT_API_SECRET", "")
        if not (url and key and secret):
            log.warning("egress skipped: LiveKit credentials are incomplete")
            return None
        try:
            self._client = api.LiveKitAPI(url, key, secret)
            request = api.RoomCompositeEgressRequest(
                room_name=room,
                audio_only=True,
                file_outputs=[
                    api.EncodedFileOutput(
                        file_type=api.EncodedFileType.OGG,
                        filepath=f"{room}.ogg",
                    )
                ],
            )
            self._info = await self._client.egress.start_room_composite_egress(request)
            log.info("egress started %s for room %s", self._info.egress_id, room)
            return Recording(egress_id=self._info.egress_id, room=room, started_at_iso=started_at_iso)
        except Exception:
            # A missing recording degrades evidence replay; it must not break the
            # consultation, and it must be visible in the logs when it happens.
            log.exception("egress could not start for room %s", room)
            return None

    async def stop(self) -> None:
        if self._client is None or self._info is None:
            return
        try:
            await self._client.egress.stop_egress(
                api.StopEgressRequest(egress_id=self._info.egress_id)
            )
            log.info("egress stopped %s", self._info.egress_id)
        except Exception:
            log.exception("egress could not stop cleanly")
        finally:
            await self._client.aclose()
            self._client = None
            self._info = None
