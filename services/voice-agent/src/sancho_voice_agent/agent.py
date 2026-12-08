"""Non-live Sancho voice-worker skeleton.

Media dependencies are optional and imported only by :meth:`start_livekit`.
All externally visible actions are authorized by an injected policy gate before
a transport or gateway callable is invoked.
"""

from __future__ import annotations

import inspect
from dataclasses import dataclass
from enum import Enum
from typing import Awaitable, Callable, TypeVar

from .config import VoiceAgentConfig
from .state import (
    CallEvent,
    CallState,
    CallStateMachine,
    IllegalCallTransition,
    coerce_call_event,
)


class ActionCode(str, Enum):
    PRESENT_NOTICE = "notice.present"
    RECORD_NOTICE_ACK = "notice.ack"
    RECORD_CONSENT = "consent.record"
    RECORD_INTAKE_EVENT = "intake.event"
    REQUEST_HUMAN_TRANSFER = "transfer.request"
    CLOSE_CALL = "call.close"


@dataclass(frozen=True)
class PolicyRequest:
    """PHI-free context supplied to the policy gate."""

    action: ActionCode
    state: CallState
    event: CallEvent


@dataclass(frozen=True)
class ActionRequest:
    """PHI-free request supplied to an injected transport or gateway."""

    action: ActionCode
    event: CallEvent
    from_state: CallState
    to_state: CallState


T = TypeVar("T")
MaybeAwaitable = T | Awaitable[T]
PolicyGate = Callable[[PolicyRequest], MaybeAwaitable[bool]]
Transport = Callable[[ActionRequest], MaybeAwaitable[object]]
Gateway = Callable[[ActionRequest], MaybeAwaitable[object]]


class VoiceAgentError(RuntimeError):
    """Base class for worker failures."""


class PolicyDenied(VoiceAgentError):
    """Raised when the policy gate denies or fails closed."""


def _deny_all(_request: PolicyRequest) -> bool:
    return False


class VoiceAgentWorker:
    """Coordinate call state and governed, non-audio side effects.

    ``transport`` represents call-control messages (for example, a future
    notice or transfer signal). ``gateway`` represents the governed Sancho API.
    Both are injectable so the worker can be tested without network access.
    """

    def __init__(
        self,
        config: VoiceAgentConfig,
        *,
        transport: Transport | None = None,
        gateway: Gateway | None = None,
        policy_gate: PolicyGate | None = None,
        state: CallStateMachine | None = None,
    ) -> None:
        self._config = config
        self._transport = transport
        self._gateway = gateway
        self._policy_gate = _deny_all if policy_gate is None else policy_gate
        self._call_state = CallStateMachine() if state is None else state

    @property
    def config(self) -> VoiceAgentConfig:
        return self._config

    @property
    def state(self) -> CallState:
        return self._call_state.state

    async def _authorize(self, request: PolicyRequest) -> None:
        try:
            decision = self._policy_gate(request)
            if inspect.isawaitable(decision):
                decision = await decision
        except Exception as exc:
            raise PolicyDenied("policy gate failed closed") from exc

        if decision is not True:
            raise PolicyDenied(f"policy denied action {request.action.value}")

    async def _apply(
        self,
        *,
        event: CallEvent,
        action: ActionCode,
        destination: str,
    ) -> CallState:
        target = self._call_state.target_state(event)
        if target is None:
            raise IllegalCallTransition(
                f"illegal transition {self.state.value} -- {event.value}"
            )

        await self._authorize(
            PolicyRequest(action=action, state=self.state, event=event)
        )

        executor = self._transport if destination == "transport" else self._gateway
        if executor is None:
            raise VoiceAgentError(f"{destination} callable is not configured")

        result = executor(
            ActionRequest(
                action=action,
                event=event,
                from_state=self.state,
                to_state=target,
            )
        )
        if inspect.isawaitable(result):
            await result

        # Advance only after the governed side effect succeeds.  The transition
        # was preflighted above, so this cannot perform an illegal move.
        self._call_state.transition(event)
        return self.state

    async def present_notice(self) -> CallState:
        """Send the fixed notice signal through the governed transport."""

        return await self._apply(
            event=CallEvent.NOTICE_PRESENTED,
            action=ActionCode.PRESENT_NOTICE,
            destination="transport",
        )

    async def handle_notice_ack(self) -> CallState:
        return await self._apply(
            event=CallEvent.NOTICE_ACKNOWLEDGED,
            action=ActionCode.RECORD_NOTICE_ACK,
            destination="gateway",
        )

    async def handle_consent(self, granted: bool) -> CallState:
        if not isinstance(granted, bool):
            raise ValueError("consent decision must be a boolean")
        return await self._apply(
            event=(
                CallEvent.CONSENT_GRANTED
                if granted
                else CallEvent.CONSENT_DECLINED
            ),
            action=ActionCode.RECORD_CONSENT,
            destination="gateway",
        )

    async def handle_intake_event(self, event: CallEvent | str) -> CallState:
        fixed_event = coerce_call_event(event)
        if fixed_event not in {
            CallEvent.INTAKE_PROGRESS,
            CallEvent.INTAKE_COMPLETED,
            CallEvent.EMERGENCY_DETECTED,
        }:
            raise ValueError("event is not a supported intake event code")
        return await self._apply(
            event=fixed_event,
            action=ActionCode.RECORD_INTAKE_EVENT,
            destination="gateway",
        )

    async def request_human_transfer(self) -> CallState:
        return await self._apply(
            event=CallEvent.HUMAN_TRANSFER_REQUESTED,
            action=ActionCode.REQUEST_HUMAN_TRANSFER,
            destination="transport",
        )

    async def close(self) -> CallState:
        return await self._apply(
            event=CallEvent.CLOSE_REQUESTED,
            action=ActionCode.CLOSE_CALL,
            destination="gateway",
        )

    async def start_livekit(self) -> None:
        """Reserved future entrypoint for a LiveKit worker dispatch.

        The optional import is intentionally local.  Even when LiveKit is
        installed, this skeleton refuses to start because no audio pipeline has
        been implemented or reviewed.
        """

        if self.config.provider_mode != "livekit":
            raise RuntimeError(
                "LiveKit provider is disabled; set PROVIDER_MODE=livekit only "
                "when a reviewed media worker is deployed"
            )

        try:
            from livekit.agents import AgentSession  # noqa: F401
        except ImportError as exc:
            raise RuntimeError(
                "LiveKit support requires the optional 'livekit-agents' "
                "dependency (install sancho-voice-agent[livekit])"
            ) from exc

        if AgentSession is None:  # pragma: no cover - defensive for bad stubs
            raise RuntimeError("LiveKit AgentSession is unavailable")

        raise NotImplementedError(
            "LiveKit audio pipeline is not implemented in this worker skeleton"
        )
