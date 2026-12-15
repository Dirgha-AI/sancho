"""HTTP bridge for the Dirgha crew (stdlib only).

Exposes the governed crew for the Node gateway / Docker Compose:

- ``GET  /health``        liveness + the four agent names + Rule 14 on + guardrail table state + run mode
- ``POST /v1/crew/run``   ``runner.run_offline(...)`` by default, or ``runner.run_live(...)``
  (the ADK Runner path, X12) when the server is created with run mode ``live``
  (env ``DIRGHA_CREW_RUN_MODE=live``); structured JSON either way
- ``POST /v1/tools/call`` ``tools.call_tool(...)`` behind the same Rule 14 + guardrail gate

Run mode is server configuration resolved once at `create_server` time
(`runner.resolve_run_mode`): unset/blank/`offline` keeps the offline runner,
`live` additionally invokes the ADK chain. It is never chosen per-request by
a payload field, and a live failure surfaces a typed 502 (`crew_live_failed`,
fixed message) — never a silent offline fallback and never model/provider
error text.

Nothing here bypasses :func:`dirgha_crew.tools.call_tool`. Approval state and
trusted public keys are server configuration only -- they are never accepted
from the request payload, so a caller cannot approve its own action. The
guardrail context is server configuration on the same terms
(``create_server(..., guard_context=...)`` -> ``server.guard_context``): payload
fields such as ``guard_context``/``consent``/claimed pack review, tool arguments,
and case/consent refs in the request are never read as guard attestations (the
crew process has no case/consent store to look them up in, so they cannot upgrade
anything). Absent a server context the fail-closed tightened default applies:
consequential tools are refused and draft tools run annotated. A crew/run whose
internal draft steps are guard-refused (e.g. table missing) surfaces the same
typed 403 body as tools/call instead of a draft.
"""

from __future__ import annotations

import hmac
import json
import os
import ssl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Mapping, Sequence
from urllib.parse import urlparse

from . import guardrail, runner, tools
from .runner import ProposedAction

MAX_BODY_BYTES = 256 * 1024
AGENT_NAMES = ["frontline_voice", "safety_supervisor", "privacy_redaction", "clinical_brief"]
HEALTH_PAYLOAD: dict[str, Any] = {
    "status": "ok",
    "crew": "dirgha-crew",
    "agents": list(AGENT_NAMES),
    "rule14": True,
}


def _guard_table_ok() -> bool:
    """True only when the canonical guardrail decision table loads and verifies."""
    try:
        guardrail._load_table()  # same-package loader; raises on missing/stale/ambiguous
    except Exception:
        return False
    return True


def _refusal_body(refused: tools.ToolRefused) -> dict[str, Any]:
    """Typed 403 refusal body: existing verdict/reason plus additive guard keys."""
    decision = refused.decision
    guard = refused.guard
    return {
        "refused": True,
        "tool": decision.tool,
        "verdict": decision.verdict,
        "reason": decision.reason,
        "guardDecision": guard.decision if guard is not None else None,
        "guardReasons": list(guard.reasons) if guard is not None else [],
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
        "live": dict(getattr(run, "live", {}) or {}),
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
            # The sidecar stays up but refuses every tool when the table is bad;
            # that state must be visible here without reading logs.
            table_ok = bool(getattr(self.server, "guardrail_table_ok", False))
            run_mode = str(getattr(self.server, "run_mode", runner.RUN_MODE_OFFLINE) or runner.RUN_MODE_OFFLINE)
            self._send_json(
                200,
                {
                    **HEALTH_PAYLOAD,
                    "guardrail": "ok" if table_ok else "refuse_all",
                    "runMode": run_mode,
                },
            )
            return
        self._send_json(404, {"error": "not_found", "message": "unknown route"})

    def _authorized(self) -> bool:
        """Bearer check against the server-configured token, when one is set.

        No token configured means the loopback default runs unauthenticated
        (the historical posture). With a token set, every POST must carry
        ``Authorization: Bearer <token>``; comparison is constant-time and
        the 401 body never says which part was wrong.
        """
        expected = getattr(self.server, "auth_token", None)
        if not expected:
            return True
        scheme, separator, presented = self.headers.get("Authorization", "").partition(" ")
        return (
            bool(separator)
            and scheme.lower() == "bearer"
            and bool(presented)
            and hmac.compare_digest(presented, expected)
        )

    def do_POST(self) -> None:
        if not self._authorized():
            self._send_json(401, {"error": "unauthorized", "message": "crew authentication required"})
            return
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
        # `guard_context` likewise: the payload's consent/case refs, claimed
        # screen/pack fields, and any `guard_context` key are not attestations
        # (no case/consent store exists crew-side to verify them against). The
        # runner tightens this server floor against its locally re-run screen.
        trusted_public_keys = getattr(self.server, "trusted_public_keys", ())
        approval = getattr(self.server, "approval", None)
        guard_context = getattr(self.server, "guard_context", None)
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
            # Run mode is server configuration (resolved at create_server);
            # a payload field can never select it. Fake servers in handler
            # tests that predate the attribute default to offline.
            run_mode = str(getattr(self.server, "run_mode", runner.RUN_MODE_OFFLINE) or runner.RUN_MODE_OFFLINE)
            common: dict[str, Any] = {
                "spans": [dict(span) for span in spans],
                "actions": _parse_actions(payload.get("actions")),
                "approval": approval,
                "trusted_public_keys": tuple(trusted_public_keys),
                "language": language,
                "languages_spoken": languages_spoken,
                "answers": dict(answers) if answers is not None else None,
                "pack": dict(pack) if pack is not None else None,
                "screen": dict(screen) if screen is not None else None,
                "guard_context": guard_context,
            }
            if run_mode == runner.RUN_MODE_LIVE:
                run = runner.run_live(
                    transcript,
                    model=getattr(self.server, "live_model", None),
                    agent=getattr(self.server, "live_agent", None),
                    **common,
                )
            else:
                run = runner.run_offline(transcript, **common)
        except runner.LiveRunnerError:
            # Fixed body only: live/provider error text is never surfaced,
            # and there is no silent fallback to the offline runner.
            self._send_json(502, {"error": "crew_live_failed", "message": "live crew run failed"})
            return
        except tools.ToolRefused as refused:
            # Guard refused the runner's own draft steps (e.g. table missing):
            # fail closed with the typed refusal, never a partial draft.
            self._send_json(403, _refusal_body(refused))
            return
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
        # Server-side guard context only; never payload/args consent, screen,
        # pack-review, or provenance claims (see module docstring).
        guard_context = getattr(self.server, "guard_context", None)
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
                guard_context=guard_context,
            )
        except tools.ToolRefused as refused:
            self._send_json(403, _refusal_body(refused))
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


def _resolve_auth_token(explicit: str | None) -> str | None:
    """Shared bearer token: explicit argument, else DIRGHA_CREW_AUTH_TOKEN.

    Blank/unset on both means no authentication (loopback default). The
    gateway sends the same value as ``Authorization: Bearer ...``.
    """
    raw = explicit if explicit is not None else os.environ.get("DIRGHA_CREW_AUTH_TOKEN", "")
    token = raw.strip()
    return token or None


def _resolve_tls_context(cert_file: str | None, key_file: str | None) -> ssl.SSLContext | None:
    """TLS listener context from explicit files or DIRGHA_CREW_TLS_* env.

    Both files or neither: exactly one set refuses startup (ValueError)
    before any socket binds, instead of serving plaintext by accident.
    """
    cert = (cert_file if cert_file is not None else os.environ.get("DIRGHA_CREW_TLS_CERT_FILE", "")).strip()
    key = (key_file if key_file is not None else os.environ.get("DIRGHA_CREW_TLS_KEY_FILE", "")).strip()
    if bool(cert) != bool(key):
        raise ValueError("DIRGHA_CREW_TLS_CERT_FILE and DIRGHA_CREW_TLS_KEY_FILE must be set together")
    if not cert:
        return None
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=cert, keyfile=key)
    return context


def create_server(
    host: str = "127.0.0.1",
    port: int | None = None,
    *,
    trusted_public_keys: Sequence[str] = (),
    approval: Any = None,
    guard_context: Any = None,
    run_mode: str | None = None,
    live_model: Any = None,
    live_agent: Any = None,
    auth_token: str | None = None,
    tls_cert_file: str | None = None,
    tls_key_file: str | None = None,
) -> ThreadingHTTPServer:
    """Build (but do not start) the HTTP server.

    ``port=0`` binds an ephemeral port for tests; ``port=None`` falls back to
    ``DIRGHA_CREW_PORT`` (default 8100).

    ``guard_context`` is server configuration (a `GuardContext` or server-set
    mapping), stored beside the approval/trust anchors and passed to both
    routes on every request; it is never accepted from a payload. The guardrail
    table is loaded/verified once here and recorded as
    ``server.guardrail_table_ok`` for `/health` (the table still fails closed
    per call if it becomes unavailable).

    ``run_mode`` resolves via `runner.resolve_run_mode` (explicit value, else
    env ``DIRGHA_CREW_RUN_MODE``, else ``offline``) *before* binding, so an
    invalid mode fails fast with `ValueError` and no socket is opened. In
    ``live`` mode `live_model`/`live_agent` are the ADK seams (a model name or
    BaseLlm, a pre-built root agent); both default to the agents module
    defaults. Recorded as ``server.run_mode`` for `/health` and dispatch.

    ``auth_token`` resolves via `_resolve_auth_token` (explicit, else
    ``DIRGHA_CREW_AUTH_TOKEN``): when set, POST routes require the matching
    Bearer token (401 otherwise); ``GET /health`` stays open for liveness.
    ``tls_cert_file``/``tls_key_file`` resolve via `_resolve_tls_context`
    (both or neither, else startup refuses) and wrap the listening socket.
    """
    resolved_mode = runner.resolve_run_mode(run_mode)
    resolved_token = _resolve_auth_token(auth_token)
    tls_context = _resolve_tls_context(tls_cert_file, tls_key_file)
    if port is None:
        port = _default_port()
    server = ThreadingHTTPServer((host, port), DirghaCrewHandler)
    server.trusted_public_keys = tuple(trusted_public_keys)  # type: ignore[attr-defined]
    server.approval = approval  # type: ignore[attr-defined]
    server.guard_context = guard_context  # type: ignore[attr-defined]
    server.guardrail_table_ok = _guard_table_ok()  # type: ignore[attr-defined]
    server.run_mode = resolved_mode  # type: ignore[attr-defined]
    server.live_model = live_model  # type: ignore[attr-defined]
    server.live_agent = live_agent  # type: ignore[attr-defined]
    server.auth_token = resolved_token  # type: ignore[attr-defined]
    if tls_context is not None:
        server.socket = tls_context.wrap_socket(server.socket, server_side=True)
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
