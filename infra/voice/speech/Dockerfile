# Models are baked in at build time so the sidecar never reaches the network while
# a patient is speaking. The image is the only place they exist.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    MODELS_DIR=/models \
    STT_MODEL=small \
    TTS_VOICE=hi_IN-pratham-medium

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

RUN python -c "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8', download_root='/models/whisper')"

RUN mkdir -p /models/piper \
    && curl -fsSL -o /models/piper/hi_IN-pratham-medium.onnx \
        https://huggingface.co/rhasspy/piper-voices/resolve/main/hi/hi_IN/pratham/medium/hi_IN-pratham-medium.onnx \
    && curl -fsSL -o /models/piper/hi_IN-pratham-medium.onnx.json \
        https://huggingface.co/rhasspy/piper-voices/resolve/main/hi/hi_IN/pratham/medium/hi_IN-pratham-medium.onnx.json

COPY app.py /app/app.py

RUN useradd --create-home --uid 10001 sancho && chown -R sancho /models
USER sancho

EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
