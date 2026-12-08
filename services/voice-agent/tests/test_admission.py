"""Tests for the fail-closed Sancho call admission controller.

Every test is deterministic: no sleeping, no real clock, no network. The clock is
either the injected fake or a timestamp passed straight into ``acquire``.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from sancho_voice_agent.admission import (  # noqa: E402
    CLOSED,
    GLOBAL_LIMIT,
    REASON_CODES,
    TENANT_LIMIT,
    AdmissionController,
    AdmissionRejected,
)


class FakeClock:
    """A monotonic stand-in the test advances by hand."""

    def __init__(self, start: float = 1_000.0) -> None:
        self.value = float(start)

    def __call__(self) -> float:
        return self.value

    def advance(self, delta: float) -> float:
        self.value += delta
        return self.value


class ExplodingClock:
    """A clock that must never be consulted; proves ``now`` really wins."""

    def __call__(self) -> float:
        raise AssertionError("clock() was consulted even though now was given")


def controller(**kwargs) -> AdmissionController:
    defaults = {"tenant_limit": 4, "global_limit": 8, "reserved_emergency": 0}
    defaults.update(kwargs)
    return AdmissionController(clock=FakeClock(), **defaults)


class TestConfiguration(unittest.TestCase):
    def test_reserved_headroom_is_subtracted_from_ordinary_capacity(self):
        c = controller(global_limit=8, reserved_emergency=2)
        self.assertEqual(c.ordinary_capacity, 6)
        self.assertEqual(c.reserved_emergency, 2)
        self.assertEqual(c.emergency_capacity_remaining, 2)

    def test_rejects_negative_quota(self):
        with self.assertRaises(ValueError):
            controller(global_limit=-1)
        with self.assertRaises(ValueError):
            controller(tenant_limit=-1)

    def test_rejects_bool_as_a_count(self):
        with self.assertRaises(ValueError):
            controller(global_limit=True)

    def test_rejects_reservation_larger_than_global_limit(self):
        with self.assertRaises(ValueError):
            controller(global_limit=2, reserved_emergency=3)

    def test_rejects_non_callable_clock(self):
        with self.assertRaises(ValueError):
            AdmissionController(tenant_limit=1, global_limit=1, clock=1234)

    def test_rejects_reason_outside_the_closed_set(self):
        with self.assertRaises(ValueError):
            AdmissionRejected("made_up")


class TestTenantLimit(unittest.TestCase):
    def test_third_call_of_a_two_call_tenant_is_rejected(self):
        c = controller(tenant_limit=2, global_limit=10)
        first = c.acquire("tenant-a")
        second = c.acquire("tenant-a")
        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-a")

        self.assertEqual(caught.exception.reason, TENANT_LIMIT)
        self.assertEqual(caught.exception.reason_code, TENANT_LIMIT)
        self.assertIn(caught.exception.reason, REASON_CODES)
        self.assertTrue(first.active)
        self.assertTrue(second.active)
        self.assertEqual(c.active_for("tenant-a"), 2)

    def test_tenants_are_independent(self):
        c = controller(tenant_limit=2, global_limit=10)
        c.acquire("tenant-a")
        c.acquire("tenant-a")
        with self.assertRaises(AdmissionRejected):
            c.acquire("tenant-a")

        b_one = c.acquire("tenant-b")
        b_two = c.acquire("tenant-b")

        self.assertTrue(b_one.active)
        self.assertTrue(b_two.active)
        self.assertEqual(c.active_for("tenant-a"), 2)
        self.assertEqual(c.active_for("tenant-b"), 2)
        self.assertEqual(c.active_total, 4)

    def test_zero_tenant_limit_means_that_tenant_admits_nothing(self):
        c = controller(tenant_limit=0, global_limit=4)
        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-a")
        self.assertEqual(caught.exception.reason, TENANT_LIMIT)


class TestGlobalLimit(unittest.TestCase):
    def test_global_cap_rejects_across_tenants(self):
        c = controller(tenant_limit=5, global_limit=2)
        c.acquire("tenant-a")
        c.acquire("tenant-b")
        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-c")

        self.assertEqual(caught.exception.reason, GLOBAL_LIMIT)
        self.assertEqual(c.active_total, 2)

    def test_tenant_limit_wins_when_both_quotas_are_exhausted(self):
        c = controller(tenant_limit=1, global_limit=1)
        c.acquire("tenant-a")

        with self.assertRaises(AdmissionRejected) as same_tenant:
            c.acquire("tenant-a")
        self.assertEqual(same_tenant.exception.reason, TENANT_LIMIT)

        with self.assertRaises(AdmissionRejected) as other_tenant:
            c.acquire("tenant-b")
        self.assertEqual(other_tenant.exception.reason, GLOBAL_LIMIT)


class TestReservedEmergencySlots(unittest.TestCase):
    def test_ordinary_traffic_cannot_spend_the_reserved_headroom(self):
        c = controller(tenant_limit=10, global_limit=4, reserved_emergency=1)
        c.acquire("tenant-a")
        c.acquire("tenant-b")
        c.acquire("tenant-c")

        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-d")

        self.assertEqual(caught.exception.reason, GLOBAL_LIMIT)
        self.assertEqual(c.active_ordinary, 3)
        self.assertEqual(c.emergency_capacity_remaining, 1)
        self.assertEqual(c.active_total, 3)

    def test_emergency_call_lands_when_ordinary_capacity_is_full(self):
        c = controller(tenant_limit=10, global_limit=4, reserved_emergency=1)
        ordinary = [c.acquire(f"tenant-{i}") for i in range(3)]

        emergency = c.acquire("tenant-a", emergency=True)

        self.assertTrue(emergency.active)
        self.assertTrue(emergency.emergency)
        self.assertEqual(c.active_total, 4)
        self.assertEqual(c.active_emergency, 1)
        self.assertEqual(c.emergency_capacity_remaining, 0)
        self.assertTrue(all(lease.active for lease in ordinary))

    def test_second_emergency_call_is_rejected_once_headroom_is_spent(self):
        c = controller(tenant_limit=10, global_limit=4, reserved_emergency=1)
        for i in range(3):
            c.acquire(f"tenant-{i}")
        c.acquire("tenant-a", emergency=True)

        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-b", emergency=True)

        self.assertEqual(caught.exception.reason, GLOBAL_LIMIT)
        self.assertTrue(caught.exception.emergency)
        self.assertEqual(c.active_total, 4)

    def test_emergency_call_is_exempt_from_the_tenant_quota(self):
        c = controller(tenant_limit=1, global_limit=5, reserved_emergency=2)
        c.acquire("tenant-a")

        emergency = c.acquire("tenant-a", emergency=True)
        self.assertTrue(emergency.active)

        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-a")
        self.assertEqual(caught.exception.reason, TENANT_LIMIT)
        self.assertEqual(c.active_for("tenant-a"), 2)


class TestRelease(unittest.TestCase):
    def test_release_frees_the_slot(self):
        c = controller(tenant_limit=1, global_limit=1)
        lease = c.acquire("tenant-a")

        self.assertTrue(lease.release())
        self.assertFalse(lease.active)
        self.assertEqual(c.active_total, 0)

        replacement = c.acquire("tenant-b")
        self.assertTrue(replacement.active)

    def test_double_release_is_a_no_op(self):
        c = controller(tenant_limit=1, global_limit=1)
        lease = c.acquire("tenant-a")

        self.assertTrue(lease.release())
        for _ in range(3):
            self.assertFalse(lease.release())

        self.assertEqual(c.active_total, 0)
        self.assertEqual(c.active_for("tenant-a"), 0)

        # A second tenant must still see exactly its own fresh quota, not an
        # underflowed or inflated counter.
        c.acquire("tenant-a")
        with self.assertRaises(AdmissionRejected):
            c.acquire("tenant-a")
        self.assertEqual(c.active_for("tenant-a"), 1)

    def test_release_after_close_still_frees_capacity(self):
        c = controller(tenant_limit=1, global_limit=1)
        lease = c.acquire("tenant-a")
        c.close()

        self.assertTrue(lease.release())
        self.assertEqual(c.active_total, 0)

    def test_release_records_the_injected_release_time(self):
        clock = FakeClock(500.0)
        c = AdmissionController(tenant_limit=1, global_limit=1, clock=clock)
        lease = c.acquire("tenant-a")
        clock.advance(30.0)

        self.assertTrue(lease.release())
        self.assertEqual(lease.released_at, 530.0)
        self.assertEqual(lease.held_seconds(), 30.0)

    def test_release_with_an_invalid_timestamp_changes_nothing(self):
        c = controller(tenant_limit=1, global_limit=1)
        lease = c.acquire("tenant-a")

        with self.assertRaises(TypeError):
            lease.release(now="soon")  # type: ignore[arg-type]

        # The failed call must not have freed the registry entry or left the
        # counters drifted: the lease is still active and still releasable.
        self.assertTrue(lease.active)
        self.assertEqual(c.active_total, 1)
        self.assertTrue(lease.release())
        self.assertEqual(c.active_total, 0)

    def test_context_manager_releases_on_normal_exit(self):
        c = controller(tenant_limit=1, global_limit=1)
        with c.acquire("tenant-a") as lease:
            self.assertTrue(lease.active)
            self.assertEqual(c.active_total, 1)

        self.assertFalse(lease.active)
        self.assertEqual(c.active_total, 0)

    def test_context_manager_releases_when_the_body_raises(self):
        c = controller(tenant_limit=1, global_limit=1)
        with self.assertRaises(RuntimeError):
            with c.acquire("tenant-a") as lease:
                raise RuntimeError("call failed")

        self.assertFalse(lease.active)
        self.assertEqual(c.active_total, 0)


class TestClosed(unittest.TestCase):
    def test_closed_controller_rejects_new_calls(self):
        c = controller(tenant_limit=10, global_limit=10)
        c.close()
        self.assertTrue(c.closed)

        for emergency in (False, True):
            with self.assertRaises(AdmissionRejected) as caught:
                c.acquire("tenant-a", emergency=emergency)
            self.assertEqual(caught.exception.reason, CLOSED)

        self.assertEqual(c.active_total, 0)

    def test_close_is_idempotent(self):
        c = controller()
        c.close()
        c.close()
        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-a")
        self.assertEqual(caught.exception.reason, CLOSED)

    def test_close_does_not_evict_live_calls(self):
        c = controller(tenant_limit=10, global_limit=10)
        lease = c.acquire("tenant-a")
        c.close()

        self.assertTrue(lease.active)
        self.assertEqual(c.active_total, 1)


class TestNoSilentEviction(unittest.TestCase):
    def test_rejection_leaves_every_live_lease_untouched(self):
        c = controller(tenant_limit=2, global_limit=3)
        a_one = c.acquire("tenant-a")
        a_two = c.acquire("tenant-a")
        b_one = c.acquire("tenant-b")

        for tenant in ("tenant-b", "tenant-c", "tenant-a"):
            with self.assertRaises(AdmissionRejected):
                c.acquire(tenant)

        self.assertEqual(c.active_total, 3)
        self.assertTrue(a_one.active and a_two.active and b_one.active)
        self.assertEqual(c.active_for("tenant-a"), 2)
        self.assertEqual(c.active_for("tenant-b"), 1)
        self.assertEqual(c.active_for("tenant-c"), 0)

    def test_capacity_never_exceeds_the_global_limit(self):
        c = controller(tenant_limit=3, global_limit=6, reserved_emergency=2)
        admitted = []
        for i in range(12):
            tenant = f"tenant-{i % 4}"
            emergency = i % 3 == 0
            try:
                admitted.append(c.acquire(tenant, emergency=emergency))
            except AdmissionRejected as rejected:
                self.assertIn(rejected.reason, REASON_CODES)
            self.assertLessEqual(c.active_total, 6)
            self.assertLessEqual(c.active_emergency, 2)

        self.assertEqual(c.active_total, 6)
        self.assertEqual(c.active_emergency, 2)
        self.assertEqual(c.active_ordinary, 4)

        for lease in admitted:
            lease.release()
        self.assertEqual(c.active_total, 0)
        self.assertEqual(c.active_emergency, 0)
        self.assertEqual(c.active_ordinary, 0)


class TestClockInjection(unittest.TestCase):
    def test_now_is_recorded_verbatim_and_the_clock_is_not_consulted(self):
        c = AdmissionController(
            tenant_limit=1, global_limit=1, clock=ExplodingClock()
        )
        lease = c.acquire("tenant-a", now=42.5)
        self.assertEqual(lease.acquired_at, 42.5)

        self.assertTrue(lease.release(now=50.0))
        self.assertEqual(lease.released_at, 50.0)

    def test_injected_clock_supplies_the_default_timestamp(self):
        clock = FakeClock(7.0)
        c = AdmissionController(tenant_limit=2, global_limit=2, clock=clock)

        first = c.acquire("tenant-a")
        clock.advance(12.5)
        second = c.acquire("tenant-b")

        self.assertEqual(first.acquired_at, 7.0)
        self.assertEqual(second.acquired_at, 19.5)
        self.assertEqual(first.held_seconds(), 12.5)

    def test_rejects_non_numeric_now(self):
        c = controller()
        with self.assertRaises(TypeError):
            c.acquire("tenant-a", now="soon")  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            c.acquire("tenant-a", now=float("nan"))


class TestValidation(unittest.TestCase):
    def test_tenant_id_must_be_a_non_empty_string(self):
        c = controller()
        for bad in ("", None, 42, b"tenant"):
            with self.assertRaises(ValueError):
                c.acquire(bad)  # type: ignore[arg-type]

    def test_emergency_must_be_a_bool(self):
        c = controller()
        with self.assertRaises(ValueError):
            c.acquire("tenant-a", emergency="yes")  # type: ignore[arg-type]

    def test_rejection_carries_its_reason_and_tenant(self):
        c = controller(tenant_limit=0, global_limit=1)
        with self.assertRaises(AdmissionRejected) as caught:
            c.acquire("tenant-a")
        self.assertEqual(caught.exception.reason, TENANT_LIMIT)
        self.assertEqual(caught.exception.tenant_id, "tenant-a")
        self.assertEqual(str(caught.exception), f"admission rejected: {TENANT_LIMIT}")


if __name__ == "__main__":
    unittest.main()
