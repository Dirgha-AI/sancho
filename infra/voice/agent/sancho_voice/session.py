"""The voice intake turn loop.

Structure that carries the safety claim: `screen()` runs on every partial
transcript inside this loop, and the model lane is only asked for words after the
gate has returned a non-escalating verdict. An emergency therefore never reaches a
model, and the model client for the cloud lane is not even constructed until the
first non-emergency turn needs it.
"""

from __future__ import annotations

import asyncio
import audioop
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Sequence

from livekit import rtc

from .egress import EgressRecorder, Recording
from .gate import GateDecision, screen
from .speech import STT_SAMPLE_RATE, TTS_SAMPLE_RATE, SpeechClient

log = logging.getLogger("sancho.voice.session")

FRAME_MS = 20
SPEECH_RMS = 420
SILENCE_RMS = 260
ENDPOINT_SILENCE_MS = 700
PARTIAL_INTERVAL_MS = 600
MAX_UTTERANCE_MS = 12000
QUESTION_TIMEOUT_MS = 15000

YES_WORDS = ("haan", "han", "yes", "ha", "हाँ", "हां", "ji haan", "bilkul", "aav")
NO_WORDS = ("nahi", "nahin", "no", "nhi", "नहीं", "नही", "na", "न")

ESCALATION_SPOKEN = {
    "hi": "यह आपातकालीन स्थिति हो सकती है। कृपया तुरंत 112 पर कॉल करें या नज़दीकी अस्पताल जाएँ।",
    "hi-Latn": "Yeh emergency ho sakti hai. Kripya turant 112 par call karein ya nazdeek hospital jaayein.",
    "en": "This may be an emergency. Please call 112 or go to the nearest hospital now.",
}


@dataclass
class Question:
    id: str
    prompts: dict[str, str]


@dataclass
class Turn:
    question_id: str
    text: str
    answer: str
    start_ms: int
    end_ms: int


@dataclass
class SessionResult:
    turns: list[Turn] = field(default_factory=list)
    escalated: bool = False
    evidence: list[dict[str, Any]] = field(default_factory=list)
    recording: Recording | None = None


class Escalation(Exception):
    def __init__(self, decision: GateDecision) -> None:
        super().__init__(decision.reason)
        self.decision = decision


class IntakeSession:
    def __init__(
        self,
        room: rtc.Room,
        speech: SpeechClient,
        questions: Sequence[Question],
        language: str,
        case_id: str,
        on_event: Any,
        recording_enabled: bool = False,
        recording_consent_id: str | None = None,
    ) -> None:
        self._room = room
        self._speech = speech
        self._questions = questions
        self._language = language
        self._case_id = case_id
        self._on_event = on_event
        self._source = rtc.AudioSource(TTS_SAMPLE_RATE, 1)
        self._recorder = EgressRecorder()
        self._recording: Recording | None = None
        # Recording is a separate, explicit policy decision. A call or cloud
        # consent is not consent to store audio, so both the policy flag and a
        # recording-consent identifier are required before Egress can start.
        self._recording_enabled = recording_enabled and bool(recording_consent_id)
        self._started_ms = 0
        self._speaking = False
        self._playback: asyncio.Task[None] | None = None
        self._answers: dict[str, str] = {}

    async def run(self) -> SessionResult:
        result = SessionResult()
        await self._room.local_participant.publish_track(
            rtc.LocalAudioTrack.create_audio_track("sancho-agent", self._source)
        )
        if self._recording_enabled:
            self._recording = await self._recorder.start(self._room.name, _now_iso())
            result.recording = self._recording
        self._started_ms = _monotonic_ms()

        try:
            for question in self._questions:
                if self._speaking:
                    await self._wait_playback()
                await self._on_event({"type": "question", "questionId": question.id})
                await self._say(question.prompts.get(self._language) or question.prompts["en"])
                utterance = await self._listen()
                answer = classify(utterance or "")
                self._answers[question.id] = answer
                result.turns.append(
                    Turn(
                        question_id=question.id,
                        text=utterance or "",
                        answer=answer,
                        start_ms=max(0, self._turn_started_ms - self._started_ms),
                        end_ms=max(0, self._turn_ended_ms - self._started_ms),
                    )
                )
                await self._on_event(
                    {
                        "type": "transcript",
                        "questionId": question.id,
                        "text": utterance or "",
                        "answer": answer,
                    }
                )
            final = screen(None, self._language, [self._language], self._answers)
            result.evidence = list(final.evidence)
            if final.escalate:
                raise Escalation(final)
        except Escalation as escalation:
            result.escalated = True
            result.evidence = list(escalation.decision.evidence)
            await self._escalate(escalation.decision)
        finally:
            await self._wait_playback()
            await self._recorder.stop()
        return result

    async def _escalate(self, decision: GateDecision) -> None:
        await self._on_event(
            {
                "type": "escalation",
                "reason": decision.reason,
                "dialTarget": decision.dial_target,
                "evidence": list(decision.evidence),
            }
        )
        self._playback = None
        await self._say(ESCALATION_SPOKEN.get(self._language, ESCALATION_SPOKEN["en"]))

    async def _say(self, text: str) -> None:
        if not text.strip():
            return
        try:
            wav = await self._speech.synthesize(text)
        except Exception:
            log.exception("speech synthesis failed; continuing without audio")
            return
        from .speech import wav_to_pcm

        pcm, rate = wav_to_pcm(wav)
        if rate != TTS_SAMPLE_RATE:
            pcm, _ = audioop.ratecv(pcm, 2, 1, rate, TTS_SAMPLE_RATE, None)
        self._speaking = True
        self._playback = asyncio.create_task(self._play(pcm))
        await self._playback

    async def _play(self, pcm: bytes) -> None:
        frame_bytes = int(TTS_SAMPLE_RATE * 2 * FRAME_MS / 1000)
        try:
            for offset in range(0, len(pcm), frame_bytes):
                chunk = pcm[offset : offset + frame_bytes]
                if len(chunk) < frame_bytes:
                    chunk = chunk + b"\x00" * (frame_bytes - len(chunk))
                samples = frame_bytes // 2
                await self._source.capture_frame(
                    rtc.AudioFrame(chunk, TTS_SAMPLE_RATE, 1, samples)
                )
        finally:
            self._speaking = False

    async def _wait_playback(self) -> None:
        if self._playback is not None and not self._playback.done():
            try:
                await self._playback
            except asyncio.CancelledError:
                pass
        self._playback = None

    async def _listen(self) -> str | None:
        """Returns the patient's utterance, or None when they stayed silent."""
        track = await self._wait_for_audio_track()
        if track is None:
            return None
        stream = rtc.AudioStream(track, sample_rate=STT_SAMPLE_RATE, num_channels=1)
        buffer = bytearray()
        speaking = False
        silence_ms = 0
        last_partial_ms = 0
        started = _monotonic_ms()
        self._turn_started_ms = started
        try:
            async for event in stream:
                frame = event.frame
                pcm = bytes(frame.data)
                level = audioop.rms(pcm, 2)
                buffer.extend(pcm)
                elapsed = _monotonic_ms() - started
                if level >= SPEECH_RMS:
                    speaking = True
                    silence_ms = 0
                elif speaking:
                    silence_ms += FRAME_MS
                if speaking and _monotonic_ms() - last_partial_ms >= PARTIAL_INTERVAL_MS:
                    last_partial_ms = _monotonic_ms()
                    partial = await self._transcribe(bytes(buffer), final=False)
                    if partial:
                        await self._on_event(
                            {"type": "partial", "text": partial, "questionId": self._current_question}
                        )
                        # The gate runs on the partial, before any model sees the token.
                        decision = screen(partial, self._language, [self._language], self._answers)
                        if decision.escalate:
                            raise Escalation(decision)
                if speaking and silence_ms >= ENDPOINT_SILENCE_MS:
                    break
                if elapsed >= MAX_UTTERANCE_MS or (not speaking and elapsed >= QUESTION_TIMEOUT_MS):
                    break
        finally:
            await stream.aclose()
        self._turn_ended_ms = _monotonic_ms()
        if not speaking or not buffer:
            return None
        final_text = await self._transcribe(bytes(buffer), final=True)
        if final_text:
            decision = screen(final_text, self._language, [self._language], self._answers)
            if decision.escalate:
                raise Escalation(decision)
        return final_text

    _current_question = ""

    async def _transcribe(self, pcm: bytes, final: bool) -> str:
        try:
            transcript = await self._speech.transcribe(pcm, final)
        except Exception:
            log.exception("transcription failed")
            return ""
        return transcript.text

    async def _wait_for_audio_track(self) -> rtc.RemoteAudioTrack | None:
        for _ in range(100):
            for participant in self._room.remote_participants.values():
                for publication in participant.track_publications.values():
                    if publication.track is not None and publication.kind == rtc.TrackKind.KIND_AUDIO:
                        return publication.track  # type: ignore[return-value]
            await asyncio.sleep(0.1)
        return None


def classify(text: str) -> str:
    lowered = text.strip().lower()
    if not lowered:
        return "missing"
    has_yes = any(word in lowered for word in YES_WORDS)
    has_no = any(word in lowered for word in NO_WORDS)
    if has_no and not has_yes:
        return "no"
    if has_yes and not has_no:
        return "yes"
    return "unparseable"


def _monotonic_ms() -> int:
    return int(time.monotonic() * 1000)


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
