"""Admission control for concurrent Sancho voice calls.

The worker in this service is fail-closed: a call it cannot admit is refused, not
queued indefinitely and never admitted by evicting a call that is already in
flight. This module is the single place that decides whether a call may run, and
it decides with a reason code rather than a wall-clock guess:

    tenant_limit   the calling tenant already holds its whole quota
    global_limit   the worker holds as many calls as it may, in this class
    closed         the worker is shutting down and admits nothing new

Three properties are deliberate and tested:

- **No silent eviction.** A rejected acquire leaves every live lease untouched.
  Capacity is only ever freed by the holder calling ``release``.
- **Reserved emergency slots are a partition, not a hope.** Ordinary traffic is
  capped at ``global_limit - reserved_emergency`` even while no emergency call is
  running, so an emergency call always has somewhere to land. Emergency calls are
  ordinary-tenant-quota-exempt and consume only the reserved headroom.
- **The clock is injected.** Nothing here calls ``time.monotonic`` implicitly on
  a path a test cannot reach; pass ``now`` to pin a lease timestamp exactly.

Tenant ids are opaque tokens. This module never parses, normalises, truncates or
logs them beyond their role as a dictionary key, and holds no PHI: a lease is a
count, a tenant token, a flag and a timestamp.
"""

from __future__ import annotations

import time
from typing import Callable, Dict, Optional

__all__ = [
    "AdmissionController",
    "AdmissionRejected",
    "Lease",
    "CLOSED",
    "GLOBAL_LIMIT",
    "REASON_CODES",
    "TENANT_LIMIT",
]

#: The tenant's own concurrent-call quota is exhausted.
TENANT_LIMIT = "tenant_limit"
#: The worker's concurrent-call quota is exhausted (including reserved headroom
#: for an emergency acquire).
GLOBAL_LIMIT = "global_limit"
#: The controller has been closed and admits nothing new.
CLOSED = "closed"

#: The complete, closed set of rejection reasons. A reason outside this set is a
#: programming error, not a runtime condition.
REASON_CODES = frozenset({TENANT_LIMIT, GLOBAL_LIMIT, CLOSED})


class AdmissionRejected(Exception):
    """A call was refused. ``reason`` is always one of :data:`REASON_CODES`."""

    def __init__(
        self,
        reason: str,
        *,
        tenant_id: Optional[str] = None,
        emergency: bool = False,
    ) -> None:
        if reason not in REASON_CODES:
            raise ValueError(f"unknown admission reason: {reason!r}")
        super().__init__(f"admission rejected: {reason}")
        self.reason = reason
        self.tenant_id = tenant_id
        self.emergency = emergency

    @property
    def reason_code(self) -> str:
        return self.reason


def _require_count(name: str, value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an int, got {type(value).__name__}")
    if value < 0:
        raise ValueError(f"{name} must be >= 0, got {value}")
    return value


def _require_timestamp(name: str, value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be a number, got {type(value).__name__}")
    if value != value:  # NaN
        raise ValueError(f"{name} must not be NaN")
    return float(value)


class Lease:
    """One admitted call.

    Call :meth:`release` when the call ends, or use the lease as a context
    manager. Release is idempotent: only the first call frees capacity and
    returns ``True``; every later call returns ``False`` and changes nothing.
    """

    __slots__ = (
        "lease_id",
        "tenant_id",
        "emergency",
        "acquired_at",
        "_controller",
        "_released_at",
    )

    def __init__(
        self,
        controller: "AdmissionController",
        lease_id: int,
        tenant_id: str,
        emergency: bool,
        acquired_at: float,
    ) -> None:
        self.lease_id = lease_id
        self.tenant_id = tenant_id
        self.emergency = emergency
        self.acquired_at = acquired_at
        self._controller = controller
        self._released_at: Optional[float] = None

    @property
    def active(self) -> bool:
        """True while this lease still holds capacity."""
        return self._released_at is None

    @property
    def released_at(self) -> Optional[float]:
        return self._released_at

    def held_seconds(self, now: Optional[float] = None) -> float:
        """Seconds from acquisition to release, or to ``now`` if still active."""
        end = self._released_at
        if end is None:
            end = self._controller._resolve_now(now)
        return end - self.acquired_at

    def release(self, now: Optional[float] = None) -> bool:
        """Free this lease's capacity. Returns True only for the first call."""
        return self._controller._retire(self, now)

    def __enter__(self) -> "Lease":
        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> bool:
        self.release()
        return False

    def __repr__(self) -> str:
        state = "active" if self.active else "released"
        return (
            f"Lease(id={self.lease_id}, tenant_id={self.tenant_id!r}, "
            f"emergency={self.emergency}, {state})"
        )


class AdmissionController:
    """Fail-closed concurrent-call admission with per-tenant and global quotas.

    ``reserved_emergency`` slots are carved out of ``global_limit`` for emergency
    acquires; they are never reachable by ordinary traffic. All quotas are fixed
    at construction: admission limits that move under load are not auditable, and
    this controller does not pretend otherwise.

    Concurrency contract: this object keeps no locks and is meant to be called
    from one thread (a single event loop). Sharing one instance across threads
    is not supported. It also enforces no timeout: a lease held and never
    released keeps its capacity until ``release`` is called, and that leak is
    visible in ``active_total`` rather than silently reclaimed.
    """

    def __init__(
        self,
        *,
        tenant_limit: int,
        global_limit: int,
        reserved_emergency: int = 0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._tenant_limit = _require_count("tenant_limit", tenant_limit)
        self._global_limit = _require_count("global_limit", global_limit)
        self._reserved_emergency = _require_count(
            "reserved_emergency", reserved_emergency
        )
        if self._reserved_emergency > self._global_limit:
            raise ValueError(
                "reserved_emergency must not exceed global_limit "
                f"({self._reserved_emergency} > {self._global_limit})"
            )
        if not callable(clock):
            raise ValueError("clock must be callable and return a number")

        self._clock = clock
        self._closed = False

        # The registry is the truth for "still holding capacity"; counters are
        # maintained only alongside an insert or a successful pop.
        self._active: Dict[int, Lease] = {}
        self._tenant_active: Dict[str, int] = {}
        self._active_ordinary = 0
        self._active_emergency = 0
        self._next_lease_id = 1

    # -- configuration ----------------------------------------------------

    @property
    def tenant_limit(self) -> int:
        return self._tenant_limit

    @property
    def global_limit(self) -> int:
        return self._global_limit

    @property
    def reserved_emergency(self) -> int:
        return self._reserved_emergency

    @property
    def closed(self) -> bool:
        return self._closed

    @property
    def ordinary_capacity(self) -> int:
        """Slots ordinary traffic may use; the reserved headroom is excluded."""
        return self._global_limit - self._reserved_emergency

    # -- observation ------------------------------------------------------

    @property
    def active_total(self) -> int:
        return self._active_ordinary + self._active_emergency

    @property
    def active_ordinary(self) -> int:
        return self._active_ordinary

    @property
    def active_emergency(self) -> int:
        return self._active_emergency

    @property
    def emergency_capacity_remaining(self) -> int:
        return self._reserved_emergency - self._active_emergency

    def active_for(self, tenant_id: str) -> int:
        """Live leases held by one tenant. Opaque id used only as a key."""
        return self._tenant_active.get(tenant_id, 0)

    # -- admission --------------------------------------------------------

    def acquire(
        self,
        tenant_id: str,
        now: Optional[float] = None,
        *,
        emergency: bool = False,
    ) -> Lease:
        """Admit one call or raise :class:`AdmissionRejected`.

        Rejection never evicts or disturbs an existing lease. ``now`` overrides
        the injected clock for the lease timestamp; precedence for an ordinary
        acquire is ``closed`` > ``tenant_limit`` > ``global_limit``.
        """
        if not isinstance(tenant_id, str) or not tenant_id:
            raise ValueError("tenant_id must be a non-empty string token")
        if not isinstance(emergency, bool):
            raise ValueError("emergency must be a bool")

        acquired_at = self._resolve_now(now)

        if self._closed:
            raise AdmissionRejected(CLOSED, tenant_id=tenant_id, emergency=emergency)

        held = self._tenant_active.get(tenant_id, 0)

        if emergency:
            if self._active_emergency >= self._reserved_emergency:
                raise AdmissionRejected(
                    GLOBAL_LIMIT, tenant_id=tenant_id, emergency=True
                )
        else:
            if held >= self._tenant_limit:
                raise AdmissionRejected(TENANT_LIMIT, tenant_id=tenant_id)
            if self._active_ordinary >= self.ordinary_capacity:
                raise AdmissionRejected(GLOBAL_LIMIT, tenant_id=tenant_id)

        # Defensive: the global cap holds even if a caller found a way past the
        # two checks above. An over-cap admit is worse than a rejection.
        if self.active_total >= self._global_limit:
            raise AdmissionRejected(GLOBAL_LIMIT, tenant_id=tenant_id, emergency=emergency)

        return self._admit(tenant_id, emergency, acquired_at)

    def close(self) -> None:
        """Stop admitting new calls. Live leases stay valid and releasable."""
        self._closed = True

    # -- internals --------------------------------------------------------

    def _resolve_now(self, now: Optional[float]) -> float:
        if now is not None:
            return _require_timestamp("now", now)
        return _require_timestamp("clock()", self._clock())

    def _admit(self, tenant_id: str, emergency: bool, acquired_at: float) -> Lease:
        lease = Lease(self, self._next_lease_id, tenant_id, emergency, acquired_at)
        self._next_lease_id += 1
        self._active[lease.lease_id] = lease
        self._tenant_active[tenant_id] = self._tenant_active.get(tenant_id, 0) + 1
        if emergency:
            self._active_emergency += 1
        else:
            self._active_ordinary += 1
        return lease

    def _retire(self, lease: Lease, now: Optional[float]) -> bool:
        # Validate the timestamp before touching any state. If this raised after
        # the lease left the registry, the counters would stay inflated forever
        # and the lease could never be released again.
        released_at = self._resolve_now(now)

        # Presence in the registry is the idempotency anchor: a lease that is
        # already gone frees nothing, and a second release cannot underflow a
        # counter.
        if self._active.pop(lease.lease_id, None) is None:
            return False

        lease._released_at = released_at

        remaining = self._tenant_active[lease.tenant_id] - 1
        if remaining > 0:
            self._tenant_active[lease.tenant_id] = remaining
        else:
            del self._tenant_active[lease.tenant_id]

        if lease.emergency:
            self._active_emergency -= 1
        else:
            self._active_ordinary -= 1
        return True

    def __repr__(self) -> str:
        return (
            "AdmissionController("
            f"tenant_limit={self._tenant_limit}, "
            f"global_limit={self._global_limit}, "
            f"reserved_emergency={self._reserved_emergency}, "
            f"active_ordinary={self._active_ordinary}, "
            f"active_emergency={self._active_emergency}, "
            f"closed={self._closed})"
        )
