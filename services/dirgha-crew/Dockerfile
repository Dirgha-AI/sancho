# dirgha-crew — Python ADK sidecar for Sancho × Dirgha.
#
# Build from the repository root so the COPY paths below resolve:
#   docker build -f services/dirgha-crew/Dockerfile -t sancho-dirgha-crew .
#
# Deploy alongside the gateway (see deploy/cloudrun-sancho.yaml): this image is
# the separate dirgha-crew ADK sidecar container on Google Cloud Run,
# or the same container on portable Kubernetes/Docker. No credentials, local
# environment files, or secret files are baked into this image; secrets are
# injected at runtime from Secret Manager (see the Cloud Run manifest).
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /app

# Install Python dependencies first so this layer caches across code changes.
COPY services/dirgha-crew/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Copy the crew package only; nothing else from the build context ships.
COPY services/dirgha-crew/dirgha_crew ./dirgha_crew
# PR0 (dark): pack the TS-generated guardrail decision table beside the package
# so guardrail.py's package-local resolution finds it in-image. Not yet wired
# into any call path.
COPY packages/governance/fixtures/guardrail-decision-table.json ./dirgha_crew/guardrail-decision-table.json

# Security: run as an unprivileged user, never root.
RUN groupadd -r dirgha && useradd -r -g dirgha dirgha && chown -R dirgha:dirgha /app
USER dirgha

EXPOSE 8100

CMD ["python", "-m", "dirgha_crew.http_server"]
