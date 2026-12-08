"""Snapshot caching and live state-change event streaming for rakazo-vpn-manager."""

from __future__ import annotations

import json
import queue
import threading
import time

SNAPSHOT_TTL = 15.0
HEARTBEAT_SEC = 20.0

_LOCK = threading.RLock()
_CACHED_SNAPSHOT: dict | None = None
_CACHED_AT = 0.0
_LAST_FINGERPRINT: str | None = None
_SUBSCRIBERS: set[queue.Queue[str]] = set()


def snapshot_fingerprint(snap: dict) -> str:
    """Compact digest of fields that matter to clients and failover logic."""
    profiles = [
        (
            p.get("id"),
            bool(p.get("up")),
            p.get("exitIp"),
            p.get("exitCountry"),
            p.get("failReason"),
        )
        for p in snap.get("profiles", [])
    ]
    bridges = [
        (
            name,
            cfg.get("profile"),
            bool(cfg.get("locked")),
            bool(cfg.get("running")),
            cfg.get("state"),
            cfg.get("exitIp"),
            cfg.get("exitCountry"),
        )
        for name, cfg in sorted((snap.get("bridges") or {}).items())
    ]
    return json.dumps(
        {
            "hostIp": snap.get("hostIp"),
            "hostCountry": snap.get("hostCountry"),
            "profiles": profiles,
            "bridges": bridges,
        },
        separators=(",", ":"),
        sort_keys=True,
    )


def get_cached_snapshot(max_age: float = SNAPSHOT_TTL) -> dict | None:
    with _LOCK:
        if _CACHED_SNAPSHOT is None:
            return None
        if (time.monotonic() - _CACHED_AT) > max_age:
            return None
        return _CACHED_SNAPSHOT


def invalidate_snapshot() -> None:
    global _CACHED_SNAPSHOT, _CACHED_AT
    with _LOCK:
        _CACHED_SNAPSHOT = None
        _CACHED_AT = 0.0


def reset_events() -> None:
    """Reset cache and fingerprint state (used in unit tests)."""
    global _CACHED_SNAPSHOT, _CACHED_AT, _LAST_FINGERPRINT
    with _LOCK:
        _CACHED_SNAPSHOT = None
        _CACHED_AT = 0.0
        _LAST_FINGERPRINT = None


def publish_snapshot(snap: dict, *, force_broadcast: bool = False) -> bool:
    """Cache `snap` and notify SSE/NDJSON subscribers when observable state changed."""
    global _CACHED_SNAPSHOT, _CACHED_AT, _LAST_FINGERPRINT
    fp = snapshot_fingerprint(snap)
    with _LOCK:
        changed = force_broadcast or (_LAST_FINGERPRINT is not None and fp != _LAST_FINGERPRINT)
        _CACHED_SNAPSHOT = snap
        _CACHED_AT = time.monotonic()
        _LAST_FINGERPRINT = fp
        if not changed or not _SUBSCRIBERS:
            return changed
        line = json.dumps({"type": "snapshot", "updated": snap.get("updated", int(time.time()))}) + "\n"
        subscribers = list(_SUBSCRIBERS)

    for sub in subscribers:
        _enqueue_latest(sub, line)
    return changed


def broadcast_change(reason: str = "policy") -> None:
    """Immediately wake subscribers after a local write without waiting for the next monitor tick."""
    with _LOCK:
        if not _SUBSCRIBERS:
            return
        line = json.dumps({"type": "change", "reason": reason, "updated": int(time.time())}) + "\n"
        subscribers = list(_SUBSCRIBERS)
    for sub in subscribers:
        _enqueue_latest(sub, line)


def _enqueue_latest(sub: queue.Queue[str], line: str) -> None:
    try:
        sub.put_nowait(line)
    except queue.Full:
        try:
            sub.get_nowait()
        except queue.Empty:
            pass
        try:
            sub.put_nowait(line)
        except queue.Full:
            pass


def subscribe() -> queue.Queue[str]:
    sub: queue.Queue[str] = queue.Queue(maxsize=16)
    with _LOCK:
        _SUBSCRIBERS.add(sub)
    return sub


def unsubscribe(sub: queue.Queue[str]) -> None:
    with _LOCK:
        _SUBSCRIBERS.discard(sub)
