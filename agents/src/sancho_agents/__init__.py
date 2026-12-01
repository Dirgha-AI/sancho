"""Sancho agent-side Python packages.

`redflags` is a pure, dependency-free port of `packages/core/src/redflags`. It is the
clinical gate: it decides escalation before a model is constructed, so it must never
grow an import that can fail, block, or reach the network.
"""

from .redflags import Verdict, evaluate

__all__ = ["Verdict", "evaluate"]
