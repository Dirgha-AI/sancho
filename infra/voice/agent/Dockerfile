# Build from the repository root:
#   docker build -f infra/voice/agent/Dockerfile -t sancho-voice-agent .
#
# The image carries three things that must never drift apart: the agent loop, the
# Python gate, and the rule table. All three are copied from one checkout, so the
# gate cannot run against a different rule set than the TypeScript core ships.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app:/app/agents/src

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

COPY infra/voice/agent/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY agents/src/sancho_agents /app/agents/src/sancho_agents
COPY packages/core/src/redflags/data/red-flags.json /app/packages/core/src/redflags/data/red-flags.json
COPY infra/voice/agent/sancho_voice /app/sancho_voice

RUN useradd --create-home --uid 10001 sancho && mkdir -p /out && chown sancho /out
USER sancho

CMD ["python", "-m", "sancho_voice.main", "start"]
