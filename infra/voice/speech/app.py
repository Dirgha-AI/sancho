"""Local speech sidecar: whisper for listening, piper for speaking.

Both run on CPU, on this host, with no network. The voice path therefore works
with no cloud key at all, which is what makes the keyless demo a real one rather
than a stub.
"""

from __future__ import annotations

import io
import os
import tempfile
import wave
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from faster_whisper import WhisperModel
from piper import PiperVoice

MODELS = Path(os.environ.get("MODELS_DIR", "/models"))
STT_MODEL = os.environ.get("STT_MODEL", "small")
TTS_VOICE = os.environ.get("TTS_VOICE", "hi_IN-pratham-medium")
DEFAULT_LANGUAGE = os.environ.get("STT_LANGUAGE", "hi")

app = FastAPI(title="sancho-speech")

_whisper: WhisperModel | None = None
_piper: PiperVoice | None = None


def whisper() -> WhisperModel:
    global _whisper
    if _whisper is None:
        _whisper = WhisperModel(
            str(MODELS / "whisper" / STT_MODEL), device="cpu", compute_type="int8"
        )
    return _whisper


def piper() -> PiperVoice:
    global _piper
    if _piper is None:
        _piper = PiperVoice.load(str(MODELS / "piper" / f"{TTS_VOICE}.onnx"))
    return _piper


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "stt": STT_MODEL, "tts": TTS_VOICE}


@app.post("/v1/stt")
async def stt(
    audio: UploadFile = File(...),
    language: str = Form(DEFAULT_LANGUAGE),
    final: bool = Form(True),
) -> dict[str, str]:
    payload = await audio.read()
    if not payload:
        return {"text": "", "language": language}
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=True) as handle:
        handle.write(payload)
        handle.flush()
        segments, _ = whisper().transcribe(
            handle.name,
            language=None if language == "auto" else language.split("-")[0],
            beam_size=5 if final else 1,
            vad_filter=False,
            condition_on_previous_text=False,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()
    return {"text": text, "language": language}


@app.post("/v1/tts")
def tts(body: dict[str, object]) -> Response:
    text = str(body.get("text") or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="text is required")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        piper().synthesize_wav(text, handle)
    return Response(content=buffer.getvalue(), media_type="audio/wav")


@app.get("/v1/voices")
def voices() -> dict[str, list[str]]:
    return {"voices": sorted(path.stem for path in (MODELS / "piper").glob("*.onnx"))}
