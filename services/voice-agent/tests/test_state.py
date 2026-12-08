"""Stdlib-only tests for configuration, state, and worker fail-closed behavior."""

from __future__ import annotations

import builtins
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

# The service uses a src layout but the required local test command must work
# without installing the package or any optional dependency.
SERVICE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_ROOT / "src"))

from sancho_voice_agent import (  # noqa: E402
    ActionCode,
    CallEvent,
    CallState,
    CallStateMachine,
    IllegalCallTransition,
    PolicyDenied,
    UnknownCallEvent,
    VoiceAgentConfig,
    VoiceAgentConfigError,
    VoiceAgentWorker,
)
from sancho_voice_agent.agent import ActionRequest, PolicyRequest  # noqa: E402


def make_config(**overrides):
    values = {"sancho_service_token": "unit-test-service-token"}
    values.update(overrides)
    return VoiceAgentConfig(**values)


def make_livekit_config(**overrides):
    values = {
        "provider_mode": "livekit",
        "livekit_url": "wss://livekit.example.test",
        "livekit_api_key": "unit-test-api-key",
        "livekit_api_secret": "unit-test-api-secret",
    }
    values.update(overrides)
    return make_config(**values)


class ConfigTests(unittest.TestCase):
    def test_defaults_are_disabled_and_require_only_service_auth(self):
        with patch.dict(
            os.environ,
            {"SANCHO_SERVICE_TOKEN": "unit-test-service-token"},
            clear=True,
        ):
            config = VoiceAgentConfig.from_env()

        self.assertEqual(config.provider_mode, "disabled")
        self.assertEqual(config.region, "in")
        self.assertEqual(config.max_concurrent_sessions, 8)
        self.assertEqual(config.sancho_api_url, "http://127.0.0.1:4000")
        self.assertIsNone(config.livekit_url)

    def test_missing_or_blank_service_auth_is_rejected(self):
        for environ in ({}, {"SANCHO_SERVICE_TOKEN": "   "}):
            with self.subTest(environ=environ):
                with patch.dict(os.environ, environ, clear=True):
                    with self.assertRaises(VoiceAgentConfigError):
                        VoiceAgentConfig.from_env()

    def test_livekit_mode_requires_all_livekit_settings(self):
        with patch.dict(
            os.environ,
            {
                "SANCHO_SERVICE_TOKEN": "unit-test-service-token",
                "PROVIDER_MODE": "livekit",
            },
            clear=True,
        ):
            with self.assertRaises(VoiceAgentConfigError) as caught:
                VoiceAgentConfig.from_env()

        message = str(caught.exception)
        self.assertIn("LIVEKIT_URL", message)
        self.assertIn("LIVEKIT_API_KEY", message)
        self.assertIn("LIVEKIT_API_SECRET", message)

    def test_complete_livekit_configuration_is_accepted(self):
        config = make_livekit_config(region="us-west", max_concurrent_sessions=3)
        self.assertEqual(config.provider_mode, "livekit")
        self.assertEqual(config.region, "us-west")
        self.assertEqual(config.max_concurrent_sessions, 3)

    def test_unknown_provider_and_invalid_region_are_rejected(self):
        with self.assertRaises(VoiceAgentConfigError):
            make_config(provider_mode="pipecat")
        with self.assertRaises(VoiceAgentConfigError):
            make_config(region="")

    def test_invalid_concurrency_is_rejected(self):
        for value in (0, -1, True, "8"):
            with self.subTest(value=value):
                with self.assertRaises(VoiceAgentConfigError):
                    make_config(max_concurrent_sessions=value)

    def test_repr_redacts_every_secret(self):
        config = make_livekit_config()
        rendered = repr(config)
        self.assertNotIn(config.sancho_service_token, rendered)
        self.assertNotIn(config.livekit_api_key, rendered)
        self.assertNotIn(config.livekit_api_secret, rendered)
        self.assertIn("<redacted>", rendered)

    def test_urls_cannot_embed_credentials_or_query_secrets(self):
        with self.assertRaises(VoiceAgentConfigError):
            make_config(sancho_api_url="https://user:password@example.test")
        with self.assertRaises(VoiceAgentConfigError):
            make_livekit_config(livekit_url="wss://example.test?token=secret")


class StateMachineTests(unittest.TestCase):
    def test_standard_legal_path(self):
        machine = CallStateMachine()
        self.assertEqual(machine.state, CallState.INITIATED)
        self.assertEqual(
            machine.transition(CallEvent.NOTICE_PRESENTED),
            CallState.NOTICE_PENDING,
        )
        self.assertEqual(
            machine.transition(CallEvent.NOTICE_ACKNOWLEDGED),
            CallState.CONSENT_PENDING,
        )
        self.assertEqual(
            machine.transition(CallEvent.CONSENT_GRANTED), CallState.INTAKE
        )
        self.assertEqual(
            machine.transition(CallEvent.INTAKE_COMPLETED),
            CallState.BRIEF_READY,
        )
        self.assertEqual(
            machine.transition(CallEvent.APPROVAL_REQUESTED),
            CallState.APPROVAL_PENDING,
        )
        self.assertEqual(
            machine.transition(CallEvent.APPROVAL_GRANTED), CallState.CLOSED
        )
        self.assertTrue(machine.is_terminal)

    def test_emergency_and_transfer_path(self):
        machine = CallStateMachine(CallState.INTAKE)
        self.assertEqual(
            machine.transition(CallEvent.EMERGENCY_DETECTED),
            CallState.EMERGENCY_ESCALATION,
        )
        self.assertEqual(
            machine.transition(CallEvent.HUMAN_TRANSFER_REQUESTED),
            CallState.CLINICIAN_TRANSFER,
        )
        self.assertEqual(
            machine.transition(CallEvent.HUMAN_TRANSFER_COMPLETED),
            CallState.CLOSED,
        )

    def test_declined_consent_closes_call(self):
        machine = CallStateMachine(CallState.CONSENT_PENDING)
        self.assertEqual(
            machine.transition(CallEvent.CONSENT_DECLINED), CallState.CLOSED
        )

    def test_illegal_transitions_do_not_mutate_state(self):
        cases = (
            (CallState.INITIATED, CallEvent.NOTICE_ACKNOWLEDGED),
            (CallState.NOTICE_PENDING, CallEvent.CONSENT_GRANTED),
            (CallState.CONSENT_PENDING, CallEvent.INTAKE_PROGRESS),
            (CallState.CLOSED, CallEvent.FAILED),
            (CallState.FAILED, CallEvent.CLOSE_REQUESTED),
        )
        for initial, event in cases:
            with self.subTest(initial=initial, event=event):
                machine = CallStateMachine(initial)
                with self.assertRaises(IllegalCallTransition):
                    machine.transition(event)
                self.assertEqual(machine.state, initial)

    def test_unknown_event_is_rejected_without_echoing_input(self):
        machine = CallStateMachine()
        with self.assertRaises(UnknownCallEvent) as caught:
            machine.transition("patient_name")
        self.assertNotIn("patient_name", str(caught.exception))
        self.assertEqual(machine.state, CallState.INITIATED)

    def test_target_state_is_a_non_mutating_preflight(self):
        machine = CallStateMachine()
        self.assertEqual(
            machine.target_state(CallEvent.NOTICE_PRESENTED),
            CallState.NOTICE_PENDING,
        )
        self.assertIsNone(machine.target_state(CallEvent.CONSENT_GRANTED))
        self.assertEqual(machine.state, CallState.INITIATED)


class RecordingCallable:
    def __init__(self):
        self.requests = []

    async def __call__(self, request):
        self.requests.append(request)


class RecordingGate:
    def __init__(self, decision=True, error=None):
        self.decision = decision
        self.error = error
        self.requests = []

    async def __call__(self, request):
        self.requests.append(request)
        if self.error is not None:
            raise self.error
        return self.decision


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_default_policy_denies_before_any_side_effect(self):
        transport = RecordingCallable()
        gateway = RecordingCallable()
        worker = VoiceAgentWorker(
            make_config(), transport=transport, gateway=gateway
        )

        with self.assertRaises(PolicyDenied):
            await worker.present_notice()

        self.assertEqual(worker.state, CallState.INITIATED)
        self.assertEqual(transport.requests, [])
        self.assertEqual(gateway.requests, [])

    async def test_every_action_is_gated_and_uses_the_expected_boundary(self):
        transport = RecordingCallable()
        gateway = RecordingCallable()
        gate = RecordingGate(decision=True)
        worker = VoiceAgentWorker(
            make_config(),
            transport=transport,
            gateway=gateway,
            policy_gate=gate,
        )

        await worker.present_notice()
        await worker.handle_notice_ack()
        await worker.handle_consent(True)
        await worker.handle_intake_event(CallEvent.INTAKE_COMPLETED)
        await worker.request_human_transfer()
        await worker.close()

        self.assertEqual(worker.state, CallState.CLOSED)
        self.assertEqual(len(gate.requests), 6)
        self.assertTrue(all(isinstance(item, PolicyRequest) for item in gate.requests))
        self.assertEqual(
            [item.action for item in gate.requests],
            [
                ActionCode.PRESENT_NOTICE,
                ActionCode.RECORD_NOTICE_ACK,
                ActionCode.RECORD_CONSENT,
                ActionCode.RECORD_INTAKE_EVENT,
                ActionCode.REQUEST_HUMAN_TRANSFER,
                ActionCode.CLOSE_CALL,
            ],
        )
        self.assertEqual(len(transport.requests), 2)
        self.assertEqual(len(gateway.requests), 4)
        self.assertTrue(
            all(isinstance(item, ActionRequest) for item in transport.requests)
        )
        self.assertTrue(
            all(isinstance(item, ActionRequest) for item in gateway.requests)
        )

    async def test_gate_exception_fails_closed(self):
        transport = RecordingCallable()
        gate = RecordingGate(error=RuntimeError("synthetic gate failure"))
        worker = VoiceAgentWorker(
            make_config(), transport=transport, policy_gate=gate
        )

        with self.assertRaises(PolicyDenied):
            await worker.present_notice()

        self.assertEqual(worker.state, CallState.INITIATED)
        self.assertEqual(transport.requests, [])

    async def test_illegal_transition_never_reaches_gate_or_transport(self):
        transport = RecordingCallable()
        gateway = RecordingCallable()
        gate = RecordingGate(decision=True)
        worker = VoiceAgentWorker(
            make_config(),
            transport=transport,
            gateway=gateway,
            policy_gate=gate,
        )

        with self.assertRaises(IllegalCallTransition):
            await worker.handle_consent(True)

        self.assertEqual(gate.requests, [])
        self.assertEqual(transport.requests, [])
        self.assertEqual(gateway.requests, [])

    async def test_intake_rejects_free_form_or_non_intake_codes(self):
        gateway = RecordingCallable()
        gate = RecordingGate(decision=True)
        worker = VoiceAgentWorker(
            make_config(),
            gateway=gateway,
            policy_gate=gate,
            state=CallStateMachine(CallState.INTAKE),
        )

        with self.assertRaises(UnknownCallEvent):
            await worker.handle_intake_event("patient_name")
        with self.assertRaises(ValueError):
            await worker.handle_intake_event(CallEvent.CONSENT_GRANTED)

        self.assertEqual(gate.requests, [])
        self.assertEqual(gateway.requests, [])

    async def test_start_livekit_refuses_disabled_provider(self):
        worker = VoiceAgentWorker(make_config())
        with self.assertRaisesRegex(RuntimeError, "disabled"):
            await worker.start_livekit()

    async def test_start_livekit_reports_missing_optional_dependency(self):
        worker = VoiceAgentWorker(make_livekit_config())
        original_import = builtins.__import__

        def blocked_import(name, globals=None, locals=None, fromlist=(), level=0):
            if name == "livekit.agents" or name.startswith("livekit."):
                raise ImportError("synthetic missing optional dependency")
            return original_import(name, globals, locals, fromlist, level)

        with patch("builtins.__import__", side_effect=blocked_import):
            with self.assertRaisesRegex(RuntimeError, "optional 'livekit-agents'"):
                await worker.start_livekit()


if __name__ == "__main__":
    unittest.main()
