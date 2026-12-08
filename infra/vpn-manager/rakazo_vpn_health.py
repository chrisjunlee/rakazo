"""Active end-to-end tunnel reachability probes for rakazo-vpn-manager."""

from __future__ import annotations

import concurrent.futures
import ipaddress
import re
import time

from rakazo_vpn_profiles import parse_trace

TUNNEL_PROBE_INTERVAL = 30
TUNNEL_FAIL_TOLERANCE = 2
TRACE_URL = "https://1.1.1.1/cdn-cgi/trace"
FALLBACK_IP_URLS = (
    "https://api.ipify.org",
    "https://ifconfig.co/ip",
)


def parse_plain_ip(text: str) -> str | None:
    """Extract a valid IPv4 address from a plain-text IP echo endpoint."""
    for line in text.splitlines():
        token = line.strip()
        if not token or "=" in token:
            continue
        try:
            addr = ipaddress.IPv4Address(token)
            return str(addr)
        except ValueError:
            continue
    return None


def _extract_latency_ms(out: str) -> int | None:
    m = re.search(r"^time_connect=([0-9]+(?:\.[0-9]+)?)$", out, re.MULTILINE)
    seconds = float(m.group(1)) if m else 0.0
    return max(1, round(seconds * 1000)) if seconds > 0 else None


def trace_through(sh_fn, iface: str, max_time: int) -> tuple[str | None, str | None, int | None]:
    """One request out of the tunnel: where it came out, and the TCP round trip in ms."""
    rc, out, _ = sh_fn(
        ["curl", "-4", "-s", "--max-time", str(max_time), "--interface", iface,
         "-w", "\ntime_connect=%{time_connect}\n", TRACE_URL],
        timeout=max_time + 4,
    )
    if rc == 0 and out:
        exit_ip, exit_country = parse_trace(out)
        if exit_ip:
            return exit_ip, exit_country, _extract_latency_ms(out)

    # Secondary IP probes guard against Cloudflare edge blocks or transient 1.1.1.1 drops
    # and also verify DNS resolution over the tunnel.
    fallback_time = max(2, min(max_time, 4))
    for url in FALLBACK_IP_URLS:
        rc, out, _ = sh_fn(
            ["curl", "-4", "-s", "--max-time", str(fallback_time), "--interface", iface,
             "-w", "\ntime_connect=%{time_connect}\n", url],
            timeout=fallback_time + 4,
        )
        if rc == 0 and out:
            exit_ip = parse_plain_ip(out)
            if exit_ip:
                return exit_ip, None, _extract_latency_ms(out)
    return None, None, None


def record_tunnel_probe(
    cache: dict[str, dict],
    pid: str,
    ok: bool,
    now: float,
    *,
    immediate: bool = False,
    exit_ip: str | None = None,
    exit_country: str | None = None,
    latency_ms: int | None = None,
    fail_reason: str | None = None,
) -> None:
    """Update cached tunnel reachability, tolerating one transient blip for live tunnels."""
    prev = cache.get(pid)
    if ok:
        cache[pid] = {
            "ok": True,
            "at": now,
            "fails": 0,
            "exitIp": exit_ip if exit_ip is not None else (prev.get("exitIp") if prev else None),
            "exitCountry": (
                exit_country if exit_country is not None else (prev.get("exitCountry") if prev else None)
            ),
            "latencyMs": latency_ms if latency_ms is not None else (prev.get("latencyMs") if prev else None),
            "failReason": None,
        }
        return
    fails = (int(prev.get("fails", 0)) if prev else 0) + 1
    was_ok = bool(prev and prev.get("ok"))
    still_ok = (not immediate) and was_ok and fails < TUNNEL_FAIL_TOLERANCE
    cache[pid] = {
        "ok": still_ok,
        "at": now,
        "fails": fails,
        "exitIp": prev.get("exitIp") if prev else None,
        "exitCountry": prev.get("exitCountry") if prev else None,
        "latencyMs": prev.get("latencyMs") if prev and still_ok else None,
        "failReason": fail_reason or ("transient_error" if still_ok else "unreachable"),
    }


def tunnel_reachable(cache: dict[str, dict], pid: str) -> bool | None:
    """Return cached reachability for `pid`, or None when not yet probed."""
    entry = cache.get(pid)
    return bool(entry["ok"]) if entry is not None else None


def tunnel_probe_info(cache: dict[str, dict], pid: str) -> dict:
    """Return last recorded probe telemetry for `pid`."""
    entry = cache.get(pid) or {}
    return {
        "exitIp": entry.get("exitIp"),
        "exitCountry": entry.get("exitCountry"),
        "latencyMs": entry.get("latencyMs"),
        "failReason": entry.get("failReason"),
        "fails": int(entry.get("fails", 0)),
    }


def probe_tunnels(
    profiles: list[dict],
    cache: dict[str, dict],
    host_ip: str | None,
    sh_fn,
    now: float,
    lock,
    active_profiles: dict | None = None,
) -> None:
    """Probe due WireGuard interfaces through trace_through and record whether they pass traffic."""
    active_ids = {p["id"] for p in profiles}
    with lock:
        for stale in set(cache) - active_ids:
            del cache[stale]
        due = [
            dict(p)
            for p in profiles
            if p["id"] not in cache
            or not cache[p["id"]].get("ok")
            or int(cache[p["id"]].get("fails", 0)) > 0
            or (now - float(cache[p["id"]].get("at", 0.0))) >= TUNNEL_PROBE_INTERVAL
        ]
    if not due:
        return

    started = time.monotonic()
    outcomes: dict[str, tuple[bool, str | None, str | None, int | None, str | None]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(trace_through, sh_fn, p["iface"], 4): p["id"] for p in due}
        for fut, pid in futs.items():
            try:
                exit_ip, exit_country, latency = fut.result()
                if exit_ip and host_ip and exit_ip == host_ip:
                    outcomes[pid] = (False, None, None, None, "host_ip_leak")
                elif exit_ip:
                    outcomes[pid] = (True, exit_ip, exit_country, latency, None)
                else:
                    outcomes[pid] = (False, None, None, None, "unreachable")
            except Exception:
                outcomes[pid] = (False, None, None, None, "probe_error")

    recorded_at = now + (time.monotonic() - started)
    with lock:
        for pid, (ok, exit_ip, exit_country, latency, reason) in outcomes.items():
            if active_profiles is not None and pid not in active_profiles:
                continue
            record_tunnel_probe(
                cache,
                pid,
                ok,
                recorded_at,
                exit_ip=exit_ip,
                exit_country=exit_country,
                latency_ms=latency,
                fail_reason=reason,
            )
