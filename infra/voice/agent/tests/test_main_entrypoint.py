"""The entrypoint refuses before connecting when the dispatch or caller is unsafe.

LiveKit is not installed in the host test environment, so these tests install a
minimal module stub before importing the entrypoint. Production keeps its real
imports; the stub only supplies the symbols the entrypoint uses.
"""

from __future__ import annotations

import asyncio
import logging
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "agents" / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class _AgentServer:
    def __init__(self) -> None:
        self.entry = None

    def rtc_session(self, *args, **kwargs):
        def decorator(function):
            self.entry = function
            return function

        return decorator


class _CLI:
    @staticmethod
    def run_app(server) -> None:
        return None


class _AudioSource:
    def __init__(self, *args, **kwargs) -> None:
        pass


class _LocalAudioTrack:
    @staticmethod
    def create_audio_track(*args, **kwargs):
        return object()


class _Room:
    name = "synthetic-room"

    def __init__(self) -> None:
        self.local_participant = _Participant()


class _Participant:
    async def publish_track(self, track) -> None:
        self.track = track


class _RoomService:
    participants: list[object] = []
    calls: list[str] = []
    error: Exception | None = None

    async def list_participants(self, request):
        type(self).calls.append(request.room)
        if type(self).error is not None:
            raise type(self).error
        return types.SimpleNamespace(participants=list(type(self).participants))


class _LiveKitAPI:
    last_credentials: tuple[str, str, str] | None = None

    def __init__(self, url: str, key: str, secret: str) -> None:
        type(self).last_credentials = (url, key, secret)
        self.room = _RoomService()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info) -> bool:
        return False


rtc = types.ModuleType("livekit.rtc")
rtc.AudioSource = _AudioSource
rtc.LocalAudioTrack = _LocalAudioTrack
rtc.AudioFrame = object
rtc.AudioStream = object
rtc.Room = _Room
rtc.RemoteAudioTrack = object
rtc.TrackKind = types.SimpleNamespace(KIND_AUDIO="audio")

api = types.ModuleType("livekit.api")
api.LiveKitAPI = _LiveKitAPI
api.ListParticipantsRequest = types.SimpleNamespace
api.EgressInfo = object
api.RoomCompositeEgressRequest = object
api.EncodedFileOutput = object
api.EncodedFileType = types.SimpleNamespace(OGG="ogg")
api.StopEgressRequest = object

agents = types.ModuleType("livekit.agents")
agents.AgentServer = _AgentServer
agents.JobContext = object
agents.cli = _CLI

livekit = types.ModuleType("livekit")
livekit.rtc = rtc
livekit.api = api
livekit.agents = agents

sys.modules["livekit"] = livekit
sys.modules["livekit.rtc"] = rtc
sys.modules["livekit.api"] = api
sys.modules["livekit.agents"] = agents
# Python 3.13 removed audioop; the production image pins 3.12. The unit test does
# not exercise DSP, so a module stub is sufficient for import.
sys.modules.setdefault("audioop", types.ModuleType("audioop"))

from sancho_voice import main as main_module  # noqa: E402

VALID_METADATA = '{"call_ref":"sbx-01J00000000000000000000000","policy":"sip-sandbox-v1"}'


class _Job:
    def __init__(self, metadata: str | None, job_id: str = "job-synthetic-01") -> None:
        self.metadata = metadata
        self.id = job_id


class _LocalParticipant:
    published: list[tuple[bytes, str | None]] = []

    async def publish_data(self, data: bytes, topic=None, reliable=False) -> None:
        type(self).published.append((data, topic))


class _StubRoom:
    def __init__(self, name: str, metadata: str | None) -> None:
        self.name = name
        self.metadata = metadata
        self.remote_participants: dict[str, object] = {}
        self.local_participant = _LocalParticipant()


class _Ctx:
    def __init__(self, metadata: str | None, room_metadata: str | None = None) -> None:
        self.job = _Job(metadata)
        self.room = _StubRoom("sip-synthetic-0001", room_metadata)
        self.connects = 0
        self.shutdowns = 0

    async def connect(self) -> None:
        self.connects += 1

    def shutdown(self) -> None:
        self.shutdowns += 1


class _FakeSession:
    instances: list[dict[str, object]] = []

    def __init__(self, **kwargs) -> None:
        type(self).instances.append(kwargs)

    async def run(self):
        return types.SimpleNamespace(turns=[], escalated=False, recording=None)


@pytest.fixture(autouse=True)
def _isolated(monkeypatch: pytest.MonkeyPatch) -> None:
    _RoomService.participants = []
    _RoomService.calls = []
    _RoomService.error = None
    _LiveKitAPI.last_credentials = None
    _LocalParticipant.published = []
    _FakeSession.instances = []
    monkeypatch.setattr(main_module, "IntakeSession", _FakeSession)
    monkeypatch.setattr(main_module, "load_questions", lambda: [])
    monkeypatch.setenv("LIVEKIT_URL", "wss://synthetic.invalid")
    monkeypatch.setenv("LIVEKIT_API_KEY", "key-synthetic")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "secret-synthetic")


def _run(ctx: _Ctx) -> None:
    asyncio.run(main_module.intake(ctx))


def _add_caller() -> None:
    _RoomService.participants = [
        types.SimpleNamespace(identity="sip-caller-synthetic", kind="SIP")
    ]


def test_caller_absent_does_not_connect(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    ctx = _Ctx(VALID_METADATA)

    _run(ctx)

    assert ctx.connects == 0
    assert ctx.shutdowns == 1
    assert _FakeSession.instances == []
    assert _RoomService.calls == ["sip-synthetic-0001"]
    assert main_module.CODE_CALLER_ABSENT in caplog.text


def test_caller_present_and_valid_metadata_connect_once() -> None:
    _add_caller()
    ctx = _Ctx(VALID_METADATA)

    _run(ctx)

    assert ctx.connects == 1
    assert ctx.shutdowns == 0
    assert len(_FakeSession.instances) == 1
    session_kwargs = _FakeSession.instances[0]
    assert session_kwargs["language"] == "hi-Latn"
    assert session_kwargs["case_id"] == "sbx-01J00000000000000000000000"
    # The complete event is published after the session returns.
    assert _LocalParticipant.published
    assert _LiveKitAPI.last_credentials == (
        "wss://synthetic.invalid",
        "key-synthetic",
        "secret-synthetic",
    )


def test_invalid_metadata_fails_closed_without_connect(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.ERROR)
    ctx = _Ctx('{"caseId":"CASE-PHI-123","language":"en"}')

    _run(ctx)

    assert ctx.connects == 0
    assert ctx.shutdowns == 1
    assert _FakeSession.instances == []
    # Metadata is rejected before the presence check or any connect.
    assert _RoomService.calls == []
    assert "CASE-PHI-123" not in caplog.text
    assert "voice.intake.metadata_" in caplog.text


@pytest.mark.parametrize(
    "metadata",
    [None, "", "not-json", "[]", '{"policy":"sip-sandbox-v1"}'],
)
def test_missing_or_malformed_metadata_does_not_connect(metadata: str | None) -> None:
    _add_caller()
    ctx = _Ctx(metadata)

    _run(ctx)

    assert ctx.connects == 0
    assert ctx.shutdowns == 1
    assert _FakeSession.instances == []
    assert _RoomService.calls == []


def test_room_metadata_is_ignored() -> None:
    _add_caller()
    ctx = _Ctx(
        '{"call_ref":"sbx-01J00000000000000000000000","policy":"sip-sandbox-v1","language":"hi"}',
        room_metadata='{"caseId":"CASE-PHI-123","language":"en"}',
    )

    _run(ctx)

    assert ctx.connects == 1
    session_kwargs = _FakeSession.instances[0]
    assert session_kwargs["language"] == "hi"
    assert session_kwargs["case_id"] == "sbx-01J00000000000000000000000"
    assert session_kwargs["case_id"] != "CASE-PHI-123"


def test_presence_api_failure_fails_closed() -> None:
    _RoomService.error = RuntimeError("synthetic room service failure")
    ctx = _Ctx(VALID_METADATA)

    _run(ctx)

    assert ctx.connects == 0
    assert ctx.shutdowns == 1
    assert _FakeSession.instances == []


def test_missing_server_credentials_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    _add_caller()
    monkeypatch.delenv("LIVEKIT_API_SECRET")
    ctx = _Ctx(VALID_METADATA)

    _run(ctx)

    assert ctx.connects == 0
    assert ctx.shutdowns == 1
    assert _FakeSession.instances == []
