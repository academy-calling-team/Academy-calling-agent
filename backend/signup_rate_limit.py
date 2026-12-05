"""Bounded, per-process throttle for advisory username checks only."""

from math import ceil
from threading import Lock
from time import monotonic


class SignupAvailabilityLimiter:
    window_seconds = 60
    per_peer = 30
    total = 120

    def __init__(self):
        self._lock = Lock()
        self._expires = 0.0
        self._by_peer: dict[str, int] = {}
        self._used = 0

    def retry_after(self, peer: str) -> int | None:
        """Consume a check, or return seconds before this bucket resets."""
        with self._lock:
            now = monotonic()
            if now >= self._expires:
                self._expires = now + self.window_seconds
                self._by_peer.clear()
                self._used = 0
            used = self._by_peer.get(peer, 0)
            if used >= self.per_peer or self._used >= self.total:
                return max(1, ceil(self._expires - now))
            self._by_peer[peer] = used + 1
            self._used += 1
            return None
