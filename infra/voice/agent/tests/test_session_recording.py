"""Recording is off by default and requires a separate consent identifier.

LiveKit is optional in the host test environment, so these tests install a
minimal module stub before importing the session. The production module keeps
its real imports; the stub only supplies the symbols used by this unit test.
"""
from __future__ import annotations

import asyncio
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "agents" / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class _AudioSource:
    def __init__(self, *args, **kwargs) -> None:
        pass


class _LocalAudioTrack:
    @staticmethod
    def create_audio_track(*args, **kwargs):
        return object()


rtc = types.ModuleType("livekit.rtc")
rtc.AudioSource = _AudioSource
rtc.LocalAudioTrack = _LocalAudioTrack
rtc.AudioFrame = object
rtc.AudioStream = object
livekit = types.ModuleType("livekit")
livekit.rtc = rtc
api = types.ModuleType("livekit.api")
api.LiveKitAPI = object
api.EgressInfo = object
api.RoomCompositeEgressRequest = object
api.EncodedFileOutput = object
api.EncodedFileType = types.SimpleNamespace(OGG="ogg")
api.StopEgressRequest = object
livekit.api = api
sys.modules["livekit"] = livekit
sys.modules["livekit.rtc"] = rtc
sys.modules["livekit.api"] = api
# Python 3.13 removed audioop; the production image pins 3.12. The unit test
# does not exercise DSP, so a module stub is sufficient for import.
sys.modules.setdefault("audioop", types.ModuleType("audioop"))

from sancho_voice import session as session_module  # noqa: E402


class _Participant:
    async def publish_track(self, track) -> None:
        self.track = track


class _Room:
    name = "synthetic-room"

    def __init__(self) -> None:
        self.local_participant = _Participant()


class _Speech:
    async def synthesize(self, text: str) -> bytes:
        return b""


class _Recorder:
    starts = 0
    stops = 0

    async def start(self, room: str, started_at_iso: str):
        type(self).starts += 1
        return session_module.Recording("egress-synthetic", room, started_at_iso)

    async def stop(self) -> None:
        type(self).stops += 1


@pytest.fixture()
def fake_recorder(monkeypatch: pytest.MonkeyPatch) -> None:
    _Recorder.starts = 0
    _Recorder.stops = 0
    monkeypatch.setattr(session_module, "EgressRecorder", _Recorder)


def _run(recording_enabled: bool, recording_consent_id: str | None):
    instance = session_module.IntakeSession(
        _Room(),
        _Speech(),
        [],
        "en",
        "10000000-0000-4000-8000-000000000001",
        lambda event: None,
        recording_enabled=recording_enabled,
        recording_consent_id=recording_consent_id,
    )
    return asyncio.run(instance.run())


def test_recording_is_off_by_default(fake_recorder: None) -> None:
    result = _run(False, None)
    assert result.recording is None
    assert _Recorder.starts == 0


def test_recording_requires_separate_consent_id(fake_recorder: None) -> None:
    result = _run(True, None)
    assert result.recording is None
    assert _Recorder.starts == 0


def test_recording_starts_only_with_policy_and_consent(fake_recorder: None) -> None:
    result = _run(True, "consent-synthetic")
    assert result.recording is not None
    assert _Recorder.starts == 1


def test_escalation_copy_does_not_claim_clinician_was_notified() -> None:
    for text in session_module.ESCALATION_SPOKEN.values():
        assert "notified" not in text.lower()
        assert "सूचित" not in text
