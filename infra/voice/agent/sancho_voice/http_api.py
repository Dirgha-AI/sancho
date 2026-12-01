"""Internal HTTP surface of the agent.

Two endpoints, both on the compose network only:

- `POST /v1/voice/gate` — the same in-process deterministic gate, exposed for the
  Pipecat telephony lane, which runs in a different Python process. This is the
  only place the gate is reached over a network, and the caller treats every
  failure as escalation.
- `GET  /v1/voice/recordings/{id}` — the audio an evidence span points at,
  authorised by the same LiveKit room token the patient's browser holds.
"""

from __future__ import annotations

import json
import logging
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from livekit import api

from .gate import screen

log = logging.getLogger("sancho.voice.http")

RECORDING_PATH = re.compile(r"^/v1/voice/recordings/([A-Za-z0-9_-]+)\.")


def _token_ok(header: str | None) -> bool:
    expected = os.environ.get("VOICE_INTERNAL_TOKEN", "")
    if not expected:
        return False
    return header is not None and f"Bearer {expected}" == header.strip()


def _room_token_ok(authorization: str | None) -> bool:
    key = os.environ.get("LIVEKIT_API_KEY", "")
    secret = os.environ.get("LIVEKIT_API_SECRET", "")
    if not (key and secret) or not authorization or not authorization.startswith("Bearer "):
        return False
    token = authorization[len("Bearer ") :].strip()
    try:
        claims = api.TokenVerifier(key, secret).verify(token)
    except Exception:
        return False
    return bool(claims.video and claims.video.room)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: object) -> None:
        log.debug(fmt, *args)

    def _json(self, status: int, body: dict[str, object]) -> None:
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self) -> None:
        if self.path != "/v1/voice/gate":
            self._json(404, {"error": "not_found"})
            return
        if not _token_ok(self.headers.get("authorization")):
            self._json(401, {"error": "unauthenticated"})
            return
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw)
        except ValueError:
            self._json(400, {"error": "invalid_request"})
            return
        decision = screen(
            body.get("transcript"),
            str(body.get("language") or "en"),
            list(body.get("languagesSpoken") or []),
            dict(body.get("answers") or {}),
        )
        self._json(
            200,
            {
                "state": decision.state,
                "route": decision.route,
                "dialTarget": decision.dial_target,
                "escalate": decision.escalate,
                "reason": decision.reason,
                "evidence": list(decision.evidence),
            },
        )

    def do_GET(self) -> None:
        match = RECORDING_PATH.match(self.path)
        if match is None:
            self._json(404, {"error": "not_found"})
            return
        if not _room_token_ok(self.headers.get("authorization")):
            self._json(401, {"error": "unauthenticated"})
            return
        directory = Path(os.environ.get("RECORDINGS_DIR", "/out"))
        matches = sorted(directory.glob(f"{match.group(1)}.*"))
        if not matches:
            self._json(404, {"error": "not_found"})
            return
        self._send_file(matches[0])

    def _send_file(self, path: Path) -> None:
        data = path.read_bytes()
        content_type = "audio/ogg" if path.suffix == ".ogg" else "application/octet-stream"
        self.send_response(200)
        self.send_header("content-type", content_type)
        self.send_header("accept-ranges", "bytes")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def start_http() -> None:
    port = int(os.environ.get("AGENT_HTTP_PORT", "8080"))
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    log.info("agent http listening on :%d", port)
    server.serve_forever()
