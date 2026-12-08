"""Pure, PHI-free call-state transitions for the voice worker.

Only fixed event codes cross this boundary.  Transcripts, identifiers, audio,
and other patient data intentionally have no representation here.
"""

from __future__ import annotations

from enum import Enum
from types import MappingProxyType
from typing import Mapping


class CallState(str, Enum):
    INITIATED = "initiated"
    NOTICE_PENDING = "notice_pending"
    CONSENT_PENDING = "consent_pending"
    INTAKE = "intake"
    EMERGENCY_ESCALATION = "emergency_escalation"
    CLINICIAN_TRANSFER = "clinician_transfer"
    BRIEF_READY = "brief_ready"
    APPROVAL_PENDING = "approval_pending"
    CLOSED = "closed"
    FAILED = "failed"


class CallEvent(str, Enum):
    NOTICE_PRESENTED = "notice.presented"
    NOTICE_ACKNOWLEDGED = "notice.acknowledged"
    CONSENT_GRANTED = "consent.granted"
    CONSENT_DECLINED = "consent.declined"
    INTAKE_PROGRESS = "intake.progress"
    INTAKE_COMPLETED = "intake.completed"
    EMERGENCY_DETECTED = "emergency.detected"
    HUMAN_TRANSFER_REQUESTED = "transfer.requested"
    HUMAN_TRANSFER_COMPLETED = "transfer.completed"
    APPROVAL_REQUESTED = "approval.requested"
    APPROVAL_GRANTED = "approval.granted"
    APPROVAL_DECLINED = "approval.declined"
    CLOSE_REQUESTED = "call.close_requested"
    FAILED = "call.failed"


class CallStateError(ValueError):
    """Base class for state-machine errors."""


class UnknownCallEvent(CallStateError):
    """Raised when an event is not one of the fixed event codes."""


class IllegalCallTransition(CallStateError):
    """Raised when a known event is not legal in the current state."""


_TRANSITIONS: Mapping[CallState, Mapping[CallEvent, CallState]] = MappingProxyType(
    {
        CallState.INITIATED: MappingProxyType(
            {
                CallEvent.NOTICE_PRESENTED: CallState.NOTICE_PENDING,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.NOTICE_PENDING: MappingProxyType(
            {
                CallEvent.NOTICE_ACKNOWLEDGED: CallState.CONSENT_PENDING,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.CONSENT_PENDING: MappingProxyType(
            {
                CallEvent.CONSENT_GRANTED: CallState.INTAKE,
                CallEvent.CONSENT_DECLINED: CallState.CLOSED,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.INTAKE: MappingProxyType(
            {
                CallEvent.INTAKE_PROGRESS: CallState.INTAKE,
                CallEvent.INTAKE_COMPLETED: CallState.BRIEF_READY,
                CallEvent.EMERGENCY_DETECTED: CallState.EMERGENCY_ESCALATION,
                CallEvent.HUMAN_TRANSFER_REQUESTED: CallState.CLINICIAN_TRANSFER,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.EMERGENCY_ESCALATION: MappingProxyType(
            {
                CallEvent.HUMAN_TRANSFER_REQUESTED: CallState.CLINICIAN_TRANSFER,
                CallEvent.HUMAN_TRANSFER_COMPLETED: CallState.CLOSED,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.CLINICIAN_TRANSFER: MappingProxyType(
            {
                CallEvent.HUMAN_TRANSFER_COMPLETED: CallState.CLOSED,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.BRIEF_READY: MappingProxyType(
            {
                CallEvent.APPROVAL_REQUESTED: CallState.APPROVAL_PENDING,
                CallEvent.HUMAN_TRANSFER_REQUESTED: CallState.CLINICIAN_TRANSFER,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.APPROVAL_PENDING: MappingProxyType(
            {
                CallEvent.APPROVAL_GRANTED: CallState.CLOSED,
                CallEvent.APPROVAL_DECLINED: CallState.CLOSED,
                CallEvent.HUMAN_TRANSFER_REQUESTED: CallState.CLINICIAN_TRANSFER,
                CallEvent.CLOSE_REQUESTED: CallState.CLOSED,
                CallEvent.FAILED: CallState.FAILED,
            }
        ),
        CallState.CLOSED: MappingProxyType({}),
        CallState.FAILED: MappingProxyType({}),
    }
)


def coerce_call_event(event: CallEvent | str) -> CallEvent:
    """Accept only exact fixed event codes and never echo arbitrary input."""

    if isinstance(event, CallEvent):
        return event
    if isinstance(event, str):
        try:
            return CallEvent(event)
        except ValueError as exc:
            raise UnknownCallEvent("unknown call event code") from exc
    raise UnknownCallEvent("unknown call event code")


class CallStateMachine:
    """A small deterministic state machine with no patient-data fields."""

    def __init__(self, initial_state: CallState | str = CallState.INITIATED) -> None:
        try:
            self._state = (
                initial_state
                if isinstance(initial_state, CallState)
                else CallState(initial_state)
            )
        except (TypeError, ValueError) as exc:
            raise CallStateError("unknown call state") from exc

    @property
    def state(self) -> CallState:
        return self._state

    @property
    def is_terminal(self) -> bool:
        return self._state in {CallState.CLOSED, CallState.FAILED}

    def target_state(self, event: CallEvent | str) -> CallState | None:
        """Return the legal target without mutating state."""

        fixed_event = coerce_call_event(event)
        return _TRANSITIONS[self._state].get(fixed_event)

    def can_transition(self, event: CallEvent | str) -> bool:
        return self.target_state(event) is not None

    def transition(self, event: CallEvent | str) -> CallState:
        """Apply one legal transition or raise without changing state."""

        fixed_event = coerce_call_event(event)
        target = _TRANSITIONS[self._state].get(fixed_event)
        if target is None:
            raise IllegalCallTransition(
                f"illegal transition {self._state.value} -- {fixed_event.value}"
            )
        self._state = target
        return self._state
