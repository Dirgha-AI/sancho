"""HTTP bridge for the Dirgha crew (stdlib only).

Exposes the offline governed crew for the Node gateway / Docker Compose:

- ``GET  /health``        liveness + the four agent names + Rule 14 on
- ``POST /v1/crew/run``   ``runner.run_offline(...)`` as structured JSON
- ``POST /v1/tools/call`` ``tools.call_tool(...)`` behind the same Rule 14 gate

Nothing here bypasses :func:`dirgha_crew.tools.call_tool`. Approval state and
trusted public keys are server configuration only -- they are never accepted
from the request payload, so a caller cannot approve its own action.
"""

from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Mapping, Sequence
from urllib.parse import urlparse

from . import runner, tools
from .runner import ProposedAction

MAX_BODY_BYTES = 256 * 1024
AGENT_NAMES = ["frontline_voice", "safety_supervisor", "privacy_redaction", "clinical_brief"]
HEALTH_PAYLOAD: dict[str, Any] = {
    "status": "ok",
    "crew": "dirgha-crew",
    "agents": list(AGENT_NAMES),
    "rule14": True,
}


def _crew_run_to_dict(run: runner.CrewRun) -> dict[str, Any]:
    return {
        "transcript": run.transcript,
        "redacted": dict(run.redacted),
        "brief": dict(run.brief),
        "allowed": [dict(record) for record in run.allowed],
        "refused": [dict(record) for record in run.refused],
        "screen": dict(run.screen),
        "routing": dict(run.routing),
        "short_circuited": run.short_circuited,
    }


def _parse_actions(raw: Any) -> list[ProposedAction]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("actions must be a list")
    actions: list[ProposedAction] = []
    for item in raw:
        if not isinstance(item, Mapping):
            raise ValueError("each action must be an object")
        tool = item.get("tool") or item.get("name")
        if not isinstance(tool, str) or not tool:
            raise ValueError("each action requires a tool name")
        action_args = item.get("args", item.get("arguments", {}))
        if action_args is None:
            action_args = {}
        if not isinstance(action_args, Mapping):
            raise ValueError("action args must be an object")
        actions.append(ProposedAction(tool, dict(action_args)))
    return actions


class DirghaCrewHandler(BaseHTTPRequestHandler):
    """Request handler; trust anchors are read from the server instance."""

    server_version = "DirghaCrew/1.0.0"

    # -- plumbing -----------------------------------------------------------

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - stdlib signature
        # Keep stdout clean for embedding processes; never log payloads (PII).
        return

    def _send_json(self, status: int, payload: Mapping[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any] | None:
        """Return the parsed JSON object body, or None (error already sent)."""
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length is not None else 0
        except ValueError:
            self._send_json(400, {"error": "invalid_request", "message": "invalid Content-Length"})
            return None
        if length < 0:
            self._send_json(400, {"error": "invalid_request", "message": "invalid Content-Length"})
            return None
        if length > MAX_BODY_BYTES:
            # Drain (discard) the oversized body so the client can read the
            # 413 response cleanly instead of a reset connection.
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(8192, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
            self._send_json(
                413, {"error": "payload_too_large", "message": "request body exceeds 256 KB"}
            )
            return None
        raw = self.rfile.read(length) if length else b""
        if not raw:
            self._send_json(400, {"error": "invalid_request", "message": "empty request body"})
            return None
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            self._send_json(400, {"error": "invalid_request", "message": "request body is not valid JSON"})
            return None
        if not isinstance(parsed, dict):
            self._send_json(400, {"error": "invalid_request", "message": "request body must be a JSON object"})
            return None
        return parsed

    def _bad_request(self, message: str) -> None:
        self._send_json(400, {"error": "invalid_request", "message": message})

    # -- routes -------------------------------------------------------------

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/health":
            self._send_json(200, HEALTH_PAYLOAD)
            return
        self._send_json(404, {"error": "not_found", "message": "unknown route"})

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        if path == "/v1/crew/run":
            self._handle_crew_run()
        elif path == "/v1/tools/call":
            self._handle_tools_call()
        else:
            self._send_json(404, {"error": "not_found", "message": "unknown route"})

    def _handle_crew_run(self) -> None:
        payload = self._read_json_body()
        if payload is None:
            return
        # Server-configured trust anchors only; never payload-supplied ones.
        trusted_public_keys = getattr(self.server, "trusted_public_keys", ())
        approval = getattr(self.server, "approval", None)
        try:
            transcript = payload.get("transcript", payload.get("text"))
            if not isinstance(transcript, str):
                raise ValueError("transcript must be a string")
            spans = payload.get("spans") or []
            if not isinstance(spans, list) or any(not isinstance(s, Mapping) for s in spans):
                raise ValueError("spans must be a list of objects")
            answers = payload.get("answers")
            if answers is not None and not isinstance(answers, Mapping):
                raise ValueError("answers must be an object")
            pack = payload.get("pack")
            if pack is not None and not isinstance(pack, Mapping):
                raise ValueError("pack must be an object")
            screen = payload.get("screen")
            if screen is not None and not isinstance(screen, Mapping):
                raise ValueError("screen must be an object")
            language = payload.get("language") or "und"
            if not isinstance(language, str):
                raise ValueError("language must be a string")
            languages_spoken = payload.get("languagesSpoken", payload.get("languages_spoken")) or []
            if not isinstance(languages_spoken, list) or any(
                not isinstance(item, str) for item in languages_spoken
            ):
                raise ValueError("languagesSpoken must be a list of strings")
            run = runner.run_offline(
                transcript,
                spans=[dict(span) for span in spans],
                actions=_parse_actions(payload.get("actions")),
                approval=approval,
                trusted_public_keys=tuple(trusted_public_keys),
                language=language,
                languages_spoken=languages_spoken,
                answers=dict(answers) if answers is not None else None,
                pack=dict(pack) if pack is not None else None,
                screen=dict(screen) if screen is not None else None,
            )
        except ValueError as exc:
            self._bad_request(str(exc))
            return
        self._send_json(200, _crew_run_to_dict(run))

    def _handle_tools_call(self) -> None:
        payload = self._read_json_body()
        if payload is None:
            return
        trusted_public_keys = getattr(self.server, "trusted_public_keys", ())
        approval = getattr(self.server, "approval", None)
        name = payload.get("name") or payload.get("tool")
        args = payload.get("arguments", payload.get("args", {}))
        if args is None:
            args = {}
        if not isinstance(name, str) or not name:
            self._bad_request("tool name must be a non-empty string")
            return
        if not isinstance(args, Mapping):
            self._bad_request("tool arguments must be an object")
            return
        try:
            result = tools.call_tool(
                name,
                dict(args),
                approval=approval,
                trusted_public_keys=tuple(trusted_public_keys),
            )
        except tools.ToolRefused as refused:
            decision = refused.decision
            self._send_json(
                403,
                {
                    "refused": True,
                    "tool": decision.tool,
                    "verdict": decision.verdict,
                    "reason": decision.reason,
                },
            )
            return
        except ValueError as exc:
            self._bad_request(str(exc))
            return
        except tools.ToolNotImplemented:
            self._bad_request("tool not implemented")
            return
        self._send_json(200, result)


# Short alias matching the handler role.
CrewHandler = DirghaCrewHandler


def _default_port() -> int:
    raw = os.environ.get("DIRGHA_CREW_PORT", "8100")
    try:
        return int(raw)
    except ValueError:
        return 8100


def create_server(
    host: str = "127.0.0.1",
    port: int | None = None,
    *,
    trusted_public_keys: Sequence[str] = (),
    approval: Any = None,
) -> ThreadingHTTPServer:
    """Build (but do not start) the HTTP server.

    ``port=0`` binds an ephemeral port for tests; ``port=None`` falls back to
    ``DIRGHA_CREW_PORT`` (default 8100).
    """
    if port is None:
        port = _default_port()
    server = ThreadingHTTPServer((host, port), DirghaCrewHandler)
    server.trusted_public_keys = tuple(trusted_public_keys)  # type: ignore[attr-defined]
    server.approval = approval  # type: ignore[attr-defined]
    return server


# Alias for callers that expect the shorter factory name.
make_server = create_server


def main() -> None:
    host = os.environ.get("DIRGHA_CREW_HOST", "127.0.0.1")
    port = _default_port()
    server = create_server(host, port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
