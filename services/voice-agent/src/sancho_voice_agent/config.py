"""Environment configuration for the Sancho voice worker.

The module deliberately uses only the Python standard library.  Importing it
must never import a media runtime or make a network request.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from typing import Mapping
from urllib.parse import urlsplit


DEFAULT_PROVIDER_MODE = "disabled"
DEFAULT_REGION = "in"
DEFAULT_MAX_CONCURRENT_SESSIONS = 8
DEFAULT_SANCHO_API_URL = "http://127.0.0.1:4000"
SUPPORTED_PROVIDER_MODES = frozenset({DEFAULT_PROVIDER_MODE, "livekit"})
_REGION_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")


class VoiceAgentConfigError(ValueError):
    """Raised when voice-worker configuration is unsafe or incomplete."""


def _normalize_string(name: str, value: str | None, *, required: bool) -> str | None:
    if value is None:
        if required:
            raise VoiceAgentConfigError(f"{name} is required")
        return None
    if not isinstance(value, str):
        raise VoiceAgentConfigError(f"{name} must be a string")
    normalized = value.strip()
    if required and not normalized:
        raise VoiceAgentConfigError(f"{name} is required")
    return normalized or None


def _optional_env(environ: Mapping[str, str], name: str) -> str | None:
    return _normalize_string(name, environ.get(name), required=False)


def _validate_url(name: str, value: str, *, allowed_schemes: frozenset[str]) -> None:
    try:
        parsed = urlsplit(value)
    except ValueError as exc:
        raise VoiceAgentConfigError(f"{name} must be a valid URL") from exc

    if (
        parsed.scheme not in allowed_schemes
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise VoiceAgentConfigError(
            f"{name} must be a credential-free URL without query or fragment"
        )


@dataclass(frozen=True, repr=False)
class VoiceAgentConfig:
    """Validated, immutable worker configuration.

    ``sancho_service_token`` is required even while the media provider is
    disabled.  This prevents a misconfigured process from looking healthy
    without the identity it needs for governed gateway calls.
    """

    sancho_service_token: str = field(repr=False)
    sancho_api_url: str = DEFAULT_SANCHO_API_URL
    provider_mode: str = DEFAULT_PROVIDER_MODE
    region: str = DEFAULT_REGION
    max_concurrent_sessions: int = DEFAULT_MAX_CONCURRENT_SESSIONS
    livekit_url: str | None = None
    livekit_api_key: str | None = field(default=None, repr=False)
    livekit_api_secret: str | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        provider_mode = _normalize_string(
            "PROVIDER_MODE", self.provider_mode, required=True
        )
        region = _normalize_string("REGION", self.region, required=True)
        service_token = _normalize_string(
            "SANCHO_SERVICE_TOKEN", self.sancho_service_token, required=True
        )
        api_url = _normalize_string("SANCHO_API_URL", self.sancho_api_url, required=True)

        # The required-field helper guarantees these are strings.
        assert provider_mode is not None
        assert region is not None
        assert service_token is not None
        assert api_url is not None
        provider_mode = provider_mode.lower()
        region = region.lower()

        if provider_mode not in SUPPORTED_PROVIDER_MODES:
            raise VoiceAgentConfigError(
                "PROVIDER_MODE must be either 'disabled' or 'livekit'"
            )
        if not service_token:
            raise VoiceAgentConfigError("SANCHO_SERVICE_TOKEN is required")
        if not _REGION_PATTERN.fullmatch(region):
            raise VoiceAgentConfigError(
                "REGION must be a short lowercase region code"
            )
        if (
            isinstance(self.max_concurrent_sessions, bool)
            or not isinstance(self.max_concurrent_sessions, int)
            or self.max_concurrent_sessions < 1
        ):
            raise VoiceAgentConfigError(
                "MAX_CONCURRENT_SESSIONS must be a positive integer"
            )

        _validate_url(
            "SANCHO_API_URL",
            api_url,
            allowed_schemes=frozenset({"http", "https"}),
        )

        livekit_url = _normalize_string(
            "LIVEKIT_URL", self.livekit_url, required=False
        )
        livekit_api_key = _normalize_string(
            "LIVEKIT_API_KEY", self.livekit_api_key, required=False
        )
        livekit_api_secret = _normalize_string(
            "LIVEKIT_API_SECRET", self.livekit_api_secret, required=False
        )

        if livekit_url:
            _validate_url(
                "LIVEKIT_URL",
                livekit_url,
                allowed_schemes=frozenset({"ws", "wss"}),
            )

        if provider_mode == "livekit":
            missing = [
                name
                for name, value in (
                    ("LIVEKIT_URL", livekit_url),
                    ("LIVEKIT_API_KEY", livekit_api_key),
                    ("LIVEKIT_API_SECRET", livekit_api_secret),
                )
                if not value
            ]
            if missing:
                raise VoiceAgentConfigError(
                    "livekit provider requires: " + ", ".join(missing)
                )

        object.__setattr__(self, "provider_mode", provider_mode)
        object.__setattr__(self, "region", region)
        object.__setattr__(self, "sancho_service_token", service_token)
        object.__setattr__(self, "sancho_api_url", api_url)
        object.__setattr__(self, "livekit_url", livekit_url or None)
        object.__setattr__(self, "livekit_api_key", livekit_api_key or None)
        object.__setattr__(self, "livekit_api_secret", livekit_api_secret or None)

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> "VoiceAgentConfig":
        """Build configuration from environment variables, failing closed."""

        source = os.environ if environ is None else environ
        raw_limit = source.get(
            "MAX_CONCURRENT_SESSIONS", str(DEFAULT_MAX_CONCURRENT_SESSIONS)
        )
        try:
            max_concurrent_sessions = int(raw_limit.strip())
        except (AttributeError, ValueError) as exc:
            raise VoiceAgentConfigError(
                "MAX_CONCURRENT_SESSIONS must be a positive integer"
            ) from exc

        return cls(
            sancho_service_token=source.get("SANCHO_SERVICE_TOKEN", ""),
            sancho_api_url=source.get(
                "SANCHO_API_URL", DEFAULT_SANCHO_API_URL
            ),
            provider_mode=source.get("PROVIDER_MODE", DEFAULT_PROVIDER_MODE),
            region=source.get("REGION", DEFAULT_REGION),
            max_concurrent_sessions=max_concurrent_sessions,
            livekit_url=_optional_env(source, "LIVEKIT_URL"),
            livekit_api_key=_optional_env(source, "LIVEKIT_API_KEY"),
            livekit_api_secret=_optional_env(source, "LIVEKIT_API_SECRET"),
        )

    def __repr__(self) -> str:
        """Return a log-safe representation that never contains secrets."""

        return (
            "VoiceAgentConfig("
            f"provider_mode={self.provider_mode!r}, "
            f"region={self.region!r}, "
            f"max_concurrent_sessions={self.max_concurrent_sessions!r}, "
            f"sancho_api_url={self.sancho_api_url!r}, "
            f"livekit_url={self.livekit_url!r}, "
            "sancho_service_token=<redacted>, "
            "livekit_api_key=<redacted>, "
            "livekit_api_secret=<redacted>)"
        )
