"""Client for the local speech sidecar (whisper + piper).

Speech never leaves this host: the sidecar runs in the same compose network and
holds the only copies of the weights.
"""

from __future__ import annotations

import io
import logging
import wave
from dataclasses import dataclass

import aiohttp

log = logging.getLogger("sancho.voice.speech")

TTS_SAMPLE_RATE = 24000
STT_SAMPLE_RATE = 16000


@dataclass(frozen=True)
class Transcript:
    text: str
    language: str


def pcm_to_wav(pcm: bytes, sample_rate: int) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm)
    return buffer.getvalue()


def wav_to_pcm(data: bytes) -> tuple[bytes, int]:
    with wave.open(io.BytesIO(data), "rb") as handle:
        return handle.readframes(handle.getnframes()), handle.getframerate()


class SpeechClient:
    def __init__(self, base_url: str, session: aiohttp.ClientSession, language: str) -> None:
        self._base = base_url.rstrip("/")
        self._session = session
        self._language = language

    async def transcribe(self, pcm: bytes, final: bool) -> Transcript:
        payload = aiohttp.FormData()
        payload.add_field(
            "audio",
            pcm_to_wav(pcm, STT_SAMPLE_RATE),
            filename="utterance.wav",
            content_type="audio/wav",
        )
        payload.add_field("language", self._language)
        payload.add_field("final", "true" if final else "false")
        async with self._session.post(f"{self._base}/v1/stt", data=payload, timeout=aiohttp.ClientTimeout(total=20)) as response:
            response.raise_for_status()
            body = await response.json()
        return Transcript(text=str(body.get("text", "")).strip(), language=str(body.get("language", self._language)))

    async def synthesize(self, text: str) -> bytes:
        payload = {"text": text, "language": self._language}
        async with self._session.post(f"{self._base}/v1/tts", json=payload, timeout=aiohttp.ClientTimeout(total=30)) as response:
            response.raise_for_status()
            return await response.read()
