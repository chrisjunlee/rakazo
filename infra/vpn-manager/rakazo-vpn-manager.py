#!/usr/bin/env python3
"""Host-side multi-tunnel WireGuard VPN manager for Rakazo bot computers.

Manages one WireGuard interface per .conf file in RAKAZO_VPN_PROFILES_DIR and applies
per-bridge (rakazo-c<hash>) fwmark routing + optional per-bridge fail-closed kill-switch
rules in iptables without interrupting host traffic or restarting containers.

Profiles come from two places: files the operator drops into the folder (shared by every
Space) and files people upload in the app (POST /profiles), which are written next to them
with a <id>.json sidecar naming the Space that owns them. Private keys never leave this host.

Serves:
  - Unix socket (RAKAZO_VPN_SOCK) for rakazo-supervisor
  - Local read-only HTTP dashboard on 127.0.0.1:5174
"""

from __future__ import annotations

import concurrent.futures
import glob
import hashlib
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import threading
import time
from http.server import ThreadingHTTPServer

# The sibling modules ship beside this file. A root daemon on a boot drive leaves no bytecode there.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import rakazo_vpn_events as events  # noqa: E402
import rakazo_vpn_http  # noqa: E402
import rakazo_vpn_rotation  # noqa: E402
import rakazo_vpn_tunnels  # noqa: E402
from rakazo_vpn_rotation import (  # noqa: E402,F401
    COOLDOWN_REASONS,
    DEFAULT_COOLDOWN_SEC,
    DOMAIN_RE,
    MAX_COOLDOWN_SEC,
    NoAlternateVpnProfile,
    active_cooldown_for,
    clear_profile_cooldown,
    flush_bridge_conntrack,
    normalize_cooldown_domain,
    parse_cooldowns_dict,
    profile_cooldown_summary,
    prune_cooldowns,
    rotate_bridge_profile,
)
from rakazo_vpn_health import (  # noqa: E402
    FALLBACK_IP_URLS,
    parse_plain_ip,
    probe_tunnels,
    record_tunnel_probe,
    trace_through,
    tunnel_probe_info,
    tunnel_reachable,
)
from rakazo_vpn_http import (  # noqa: E402,F401
    ApiHandler,
    TcpApiHandler,
    ThreadingUnixStreamServer,
    render_dashboard_html,
)
from rakazo_vpn_profiles import (  # noqa: E402,F401
    COUNTRY_NAMES,
    MAX_CONFIG_BYTES,
    OWNER_RE,
    clean_name,
    label_from_text,
    log,
    meta_path_for,
    parse_profile_file,
    parse_trace,
    private_key_of,
    profile_public,
    read_meta,
    valid_country,
    validate_config,
    with_keepalive,
    write_private,
)

from rakazo_vpn_tunnels import (  # noqa: E402,F401
    bootstrap,
    build_policy_payloads,
    cleanup_legacy_single_tunnel,
    clear_rules,
    collect_tunnel_statuses,
    configure_tunnel,
    ensure_forward_hook_position,
    ensure_jump,
    ensure_tunnel_up,
    monitor_loop,
    remove_orphan_tunnels,
    restore_table,
    retry_missing_tunnels,
    sync_active_lock_marker,
    teardown_tunnel,
    tunnel_status,
)

PROFILES_DIR = os.environ.get("RAKAZO_VPN_PROFILES_DIR", "/boot/config/wireguard/rakazo-profiles")
STATE_PATH = os.environ.get("RAKAZO_VPN_STATE_PATH", "/boot/config/rakazo-vpn-state.json")
SOCK_PATH = os.environ.get("RAKAZO_VPN_SOCK", "/var/run/rakazo-vpn/vpn.sock")
HTTP_PORT = int(os.environ.get("RAKAZO_VPN_HTTP_PORT", "5174"))
# Host headers the TCP dashboard answers to. Anything else (DNS rebinding, a proxy
# in front) is refused; add e.g. the tailscale serve name via RAKAZO_VPN_ALLOWED_HOSTS.
ALLOWED_HOSTS = {f"127.0.0.1:{HTTP_PORT}", f"localhost:{HTTP_PORT}"} | {
    h.strip().lower() for h in os.environ.get("RAKAZO_VPN_ALLOWED_HOSTS", "").split(",") if h.strip()
}

# tailscale serve forwards the tailnet name as the Host header (e.g. cccbox.<tailnet>.ts.net[:port]).
TAILSCALE_HOST_RE = re.compile(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?")

MANGLE_CHAIN = "RAKAZO-VPN-MANGLE"
KS_CHAIN = "RAKAZO-VPN-KS"
RULE_PRIO = "100"
IPT = ["iptables", "-w"]
IPT6 = ["ip6tables", "-w"]
STALE_AFTER = 180
STARTUP_GRACE = 25
TRACE_URL = "https://1.1.1.1/cdn-cgi/trace"
# wg-quick only reads a file whose name is a valid interface name: 15 characters at most.
UPLOAD_ID_RE = re.compile(r"^vpn-[a-f0-9]{10}\Z")


# \Z, not $: "$" would also accept a trailing newline.
BRIDGE_RE = re.compile(r"^rakazo-c[a-f0-9]{7}\Z")
BOT_CONTAINER_RE = re.compile(r"^rakazo-bot-([a-z0-9-]+)$")
CONTAINER_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}\Z")

LOCK = threading.RLock()
STATE: dict[str, dict] = {"bridges": {}}
STATE_CORRUPT = False
PROFILES: dict[str, dict] = {}
PROBE_CACHE: dict[str, dict] = {}
# Local change 2026-11-21: one failed internet check no longer flips a computer to "blocked".
# The last good result is kept until FAIL_TOLERANCE checks in a row fail. Tunnel health is unaffected:
# a down tunnel still shows blocked at once, and the kill switch (iptables) is untouched.
PROBE_FAILS: dict[str, int] = {}
LAST_GOOD: dict[str, dict] = {}
LAST_RUNNING: dict[str, str] = {}
TUNNEL_PROBE_CACHE: dict[str, dict] = {}
FAIL_TOLERANCE = 2
LAST_GOOD_MAX_AGE = 120
# A bot whose last check passed is checked again this often; a new or failing one on every pass.
PROBE_EVERY = 60
# A bot that stays unreachable (blocked on purpose, say) is logged once per this many failures.
PROBE_LOG_EVERY = 25
HOST_IP_LOCK = threading.Lock()
HOST_IP_CACHE: dict[str, object] = {"ip": None, "country": None, "at": 0.0}
STARTED_AT = time.time()


def sh(args: list[str], timeout: int = 12, input_text: str | None = None) -> tuple[int, str, str]:
    try:
        r = subprocess.run(
            args,
            input=input_text,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return r.returncode, r.stdout.strip(), r.stderr.strip()
    except Exception as exc:
        return 1, "", str(exc)


def bridge_for_home_key(home_key: str) -> str:
    return "rakazo-c" + hashlib.sha256(home_key.encode("utf-8")).hexdigest()[:7]


def load_profiles() -> dict[str, dict]:
    used_tables: set[int] = set()
    used_marks: set[int] = set()
    loaded: dict[str, dict] = {}
    if not os.path.isdir(PROFILES_DIR):
        return loaded
    for path in sorted(glob.glob(os.path.join(PROFILES_DIR, "*.conf"))):
        try:
            p = parse_profile_file(path, used_tables, used_marks)
        except Exception as exc:
            log(f"skipping unreadable profile {path}: {exc}")
            continue
        loaded[p["id"]] = p
    return loaded


def read_state_file(path: str) -> dict[str, dict]:
    """Parse one state file; raises if it is unreadable or not a state document."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    bridges = data["bridges"]
    if not isinstance(bridges, dict):
        raise ValueError("bridges is not an object")
    clean: dict[str, dict] = {}
    for bridge, cfg in bridges.items():
        if not BRIDGE_RE.fullmatch(bridge) or not isinstance(cfg, dict):
            continue
        profile = cfg.get("profile")
        locked = bool(cfg.get("locked", False)) and bool(profile)
        clean[bridge] = {
            "profile": str(profile) if profile else None,
            "locked": locked,
        }
    out: dict[str, dict] = {"bridges": clean}
    clean_cd = parse_cooldowns_dict(data.get("cooldowns"))
    if clean_cd:
        out["cooldowns"] = clean_cd
    return out


def load_state() -> dict[str, dict]:
    global STATE_CORRUPT
    # A damaged state file must never turn into "no locks": fall back to the previous copy.
    failed = False
    for path in (STATE_PATH, f"{STATE_PATH}.bak"):
        if not os.path.exists(path):
            continue
        try:
            state = read_state_file(path)
        except Exception as exc:
            failed = True
            log(f"state file {path} is unusable: {exc}")
            continue
        if path != STATE_PATH:
            log(f"using backup state {path}")
        STATE_CORRUPT = False
        return state
    if failed:
        STATE_CORRUPT = True
        log("ERROR: no usable state file, preserving existing fail-closed protections until reconciled from the API")
        try:
            os.replace(STATE_PATH, f"{STATE_PATH}.corrupt")
        except OSError:
            pass
    else:
        STATE_CORRUPT = False
    return {"bridges": {}}


def save_state() -> None:
    prune_cooldowns()
    tmp = f"{STATE_PATH}.tmp"
    bak = f"{STATE_PATH}.bak"
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(STATE, f, indent=2, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    # Keep the previous good state as .bak (never overwrite it with a damaged file).
    try:
        read_state_file(STATE_PATH)
        with open(STATE_PATH, "rb") as src, open(f"{bak}.tmp", "wb") as dst:
            dst.write(src.read())
            dst.flush()
            os.fsync(dst.fileno())
        os.replace(f"{bak}.tmp", bak)
    except Exception:
        pass
    os.replace(tmp, STATE_PATH)
    sync_active_lock_marker()


class ProfileInUse(Exception):
    pass


def stored_private_key(profile: dict) -> str | None:
    try:
        with open(profile["path"], "r", encoding="utf-8", errors="replace") as f:
            return private_key_of(f.read())
    except OSError:
        return None


def add_profile(config: object, name: object, owner: object) -> dict:
    """Store an uploaded file, bring its tunnel up and return what callers may see of it."""
    if not isinstance(owner, str) or not OWNER_RE.fullmatch(owner):
        raise ValueError("owner is required")
    text = validate_config(config)
    label = clean_name(name)
    with LOCK:
        # Two tunnels with one key take the VPN's connection from each other, and both stall.
        key = private_key_of(text)
        if any(stored_private_key(p) == key for p in PROFILES.values()):
            raise ValueError("This VPN file is already added.")
        pid = f"vpn-{secrets.token_hex(5)}"
        while pid in PROFILES:
            pid = f"vpn-{secrets.token_hex(5)}"
        os.makedirs(PROFILES_DIR, mode=0o700, exist_ok=True)
        conf_path = os.path.join(PROFILES_DIR, f"{pid}.conf")
        meta = {"name": label, "owner": owner, "createdAt": int(time.time())}
        write_private(meta_path_for(conf_path), json.dumps(meta))
        write_private(conf_path, text)
        prof = None
        try:
            prof = parse_profile_file(
                conf_path,
                {p["table"] for p in PROFILES.values()},
                {p["mark"] for p in PROFILES.values()},
            )
            rc, _, err = sh(["wg-quick", "strip", conf_path])
            if rc != 0:
                raise ValueError("This WireGuard file could not be read. Download it from your VPN again.")
            ensure_tunnel_up(prof)
        except Exception:
            if prof:
                teardown_tunnel(prof)
            for path in (conf_path, meta_path_for(conf_path)):
                try:
                    os.unlink(path)
                except OSError:
                    pass
            raise
        PROFILES[pid] = prof
        events.invalidate_snapshot()
        events.broadcast_change("profile_added")
        log(f"profile {pid} added for {owner}")
        return profile_public(prof)


def remove_profile(pid: str, owner: object) -> None:
    with LOCK:
        prof = PROFILES.get(pid)
        if not prof:
            raise ValueError(f"Unknown VPN profile: {pid}")
        if not prof.get("owner"):
            raise ValueError("This VPN file was added on the server. Remove it from the server's VPN folder.")
        if owner != prof["owner"]:
            raise ValueError(f"Unknown VPN profile: {pid}")
        if any(cfg.get("profile") == pid for cfg in STATE["bridges"].values()):
            raise ProfileInUse("A bot still uses this VPN. Give it another VPN first.")
        teardown_tunnel(prof)
        for path in (prof["path"], meta_path_for(prof["path"])):
            try:
                os.unlink(path)
            except FileNotFoundError:
                pass
        PROFILES.pop(pid, None)
        TUNNEL_PROBE_CACHE.pop(pid, None)
        if isinstance(STATE.get("cooldowns"), dict) and pid in STATE["cooldowns"]:
            STATE["cooldowns"].pop(pid, None)
            prune_cooldowns()
            save_state()
        events.invalidate_snapshot()
        events.broadcast_change("profile_removed")
        log(f"profile {pid} removed")


def test_profile(pid: str) -> dict:
    """Send one request through the tunnel and say whether it came out somewhere else.

    result: "connected", "no_handshake" (the server never answered: an old, revoked or
    mistyped file), "no_internet" (the server answered but nothing got through) or
    "not_private" (the request left from this host's own address).
    """
    with LOCK:
        prof = PROFILES.get(pid)
        if not prof:
            raise ValueError(f"Unknown VPN profile: {pid}")
        prof = dict(prof)
    if sh(["ip", "link", "show", "dev", prof["iface"]])[0] != 0:
        with LOCK:
            ensure_tunnel_up(prof)
    host_ip, _ = refresh_host_ip()
    exit_ip, exit_country, latency = trace_through(sh, prof["iface"], 8)
    if exit_ip:
        # The first request may have waited for the tunnel's handshake: keep the quicker one.
        again = trace_through(sh, prof["iface"], 4)[2]
        latency = min((ms for ms in (latency, again) if ms is not None), default=None)
    status = collect_tunnel_statuses([prof])[0]
    if exit_ip and host_ip and exit_ip == host_ip:
        result = "not_private"
    elif exit_ip:
        result = "connected"
    elif status["handshakeAgeSec"] is None:
        result = "no_handshake"
    else:
        result = "no_internet"
    with LOCK:
        record_tunnel_probe(
            TUNNEL_PROBE_CACHE,
            pid,
            result == "connected",
            time.time(),
            immediate=True,
            exit_ip=exit_ip if result == "connected" else None,
            exit_country=exit_country if result == "connected" else None,
            latency_ms=latency if result == "connected" else None,
            fail_reason=None if result == "connected" else result,
        )
    if result == "connected" and exit_country and prof["countryCode"] == "UN" and prof.get("owner"):
        # The file did not say where it goes: remember where the test came out.
        with LOCK:
            live = PROFILES.get(pid)
            if live:
                meta = read_meta(live["path"])
                meta["countryCode"] = exit_country
                try:
                    write_private(meta_path_for(live["path"]), json.dumps(meta))
                except OSError as exc:
                    log(f"could not save the country of {pid}: {exc}")
                live["countryCode"] = exit_country
                live["countryName"] = COUNTRY_NAMES.get(exit_country, exit_country)
                prof = dict(live)
    events.invalidate_snapshot()
    events.broadcast_change("profile_tested")
    return {
        "profile": {
            **profile_public(prof),
            "up": status["up"] and result == "connected",
            "handshakeAgeSec": status["handshakeAgeSec"],
        },
        "result": result,
        "exitIp": exit_ip if result == "connected" else None,
        "exitCountry": exit_country if result == "connected" else None,
        "latencyMs": latency if result == "connected" else None,
    }


def apply_iptables_policies() -> dict[str, dict]:
    """Rewrite RAKAZO-VPN-MANGLE and RAKAZO-VPN-KS from STATE + tunnel health, one atomic restore per table.

    Raises RuntimeError if a table could not be applied; that table then keeps its previous rules.
    """
    with LOCK:
        profile_list = list(PROFILES.values())
    tunnel_list = collect_tunnel_statuses(profile_list)
    tunnels = {t["id"]: t for t in tunnel_list}
    with LOCK:
        if STATE_CORRUPT and not STATE["bridges"]:
            # Fail closed on corrupt state: keep any existing kill-switch rules in the kernel,
            # or install a blanket drop on rakazo-c+ if no chain rules exist yet, until reconcile.
            rc_ks, existing_ks, _ = sh([*IPT, "-S", KS_CHAIN])
            has_existing_rules = rc_ks == 0 and any(
                line.strip().startswith(f"-A {KS_CHAIN} ") for line in existing_ks.splitlines()
            )
            if not has_existing_rules:
                lockdown_filter = "\n".join([
                    "*filter",
                    f":{KS_CHAIN} - [0:0]",
                    f"-F {KS_CHAIN}",
                    f"-A {KS_CHAIN} -o rakazo-c+ -j RETURN",
                    f"-A {KS_CHAIN} -i rakazo-c+ -j DROP",
                    "COMMIT",
                ]) + "\n"
                restore_table(lockdown_filter)
            _, mangle_payload = build_policy_payloads(tunnels)
            restore_table(mangle_payload)
            ensure_forward_hook_position()
            return tunnels

        filter_payload, mangle_payload = build_policy_payloads(tunnels)

        # Kill switch first: a newly locked bridge is dropped before its traffic is marked.
        restore_table(filter_payload)
        restore_table(mangle_payload)

        ensure_forward_hook_position()
        return tunnels


def refresh_host_ip() -> tuple[str | None, str | None]:
    now = time.time()
    with HOST_IP_LOCK:
        age = now - float(HOST_IP_CACHE["at"])
        # A failed lookup waits a minute too, so status reads never each block on a slow curl.
        needs_refresh = age > 300 or (not HOST_IP_CACHE["ip"] and age > 60)
        if needs_refresh:
            HOST_IP_CACHE["at"] = now
    if needs_refresh:
        rc, out, _ = sh(["curl", "-4", "-s", "--max-time", "5", "https://1.1.1.1/cdn-cgi/trace"], timeout=8)
        if rc == 0 and out:
            info = dict(l.split("=", 1) for l in out.splitlines() if "=" in l)
            ip = info.get("ip")
            loc = valid_country(info.get("loc"))
            if ip and re.fullmatch(r"[0-9.]{7,15}", ip):
                with HOST_IP_LOCK:
                    HOST_IP_CACHE.update(ip=ip, country=loc, at=now)
    with HOST_IP_LOCK:
        return HOST_IP_CACHE["ip"], HOST_IP_CACHE["country"]  # type: ignore[return-value]


def list_bot_containers_checked() -> tuple[bool, dict[str, str]]:
    """Return (ok, mapping of bridge_name -> container_name) for running bot containers."""
    if os.environ.get("RAKAZO_VPN_DISABLE_DOCKER_PROBES") == "1":
        return True, {}
    rc, out, err = sh(["docker", "ps", "--format", '{{.Names}}\t{{.Label "rakazo.botId"}}'], timeout=6)
    if rc != 0:
        log(f"docker ps failed (rc={rc}): {err}")
        return False, {}
    mapping: dict[str, str] = {}
    for line in out.splitlines():
        raw = line.strip()
        if not raw:
            continue
        parts = raw.split("\t", 1)
        name = parts[0].strip()
        label_id = parts[1].strip() if len(parts) > 1 else ""
        if label_id:
            home_key = label_id
        else:
            m = BOT_CONTAINER_RE.match(name)
            if not m:
                continue
            home_key = m.group(1)
        mapping[bridge_for_home_key(home_key)] = name
    return True, mapping


def list_bot_containers() -> dict[str, str]:
    """Return mapping of bridge_name -> container_name for running bot containers."""
    _, mapping = list_bot_containers_checked()
    return mapping


def probe_one_container(bridge: str, container_name: str) -> tuple[str, dict]:
    if not CONTAINER_NAME_RE.fullmatch(container_name):
        return bridge, {
            "containerName": container_name,
            "exitIp": None,
            "exitCountry": None,
            "reachable": False,
            "probedAt": int(time.time()),
            "failReason": "invalid container name",
        }
    t0 = time.time()
    rc, out, err = sh(
        [
            "docker", "exec", "--user", "1000:1000", "-e", "PATH=/usr/bin:/bin", container_name,
            "/usr/bin/curl", "-4", "-s", "--max-time", "6", "https://1.1.1.1/cdn-cgi/trace",
        ],
        timeout=9,
    )
    took = time.time() - t0
    if rc == 0 and out:
        info = dict(l.split("=", 1) for l in out.splitlines() if "=" in l)
        ip = info.get("ip")
        loc = valid_country(info.get("loc"))
        if ip and re.fullmatch(r"[0-9.]{7,15}", ip):
            return bridge, {
                "containerName": container_name,
                "exitIp": ip,
                "exitCountry": loc,
                "reachable": True,
                "probedAt": int(time.time()),
            }
    # Fallback probe over DNS-named endpoint when 1.1.1.1 edge blocks the VPN IP.
    rc2, out2, _ = sh(
        [
            "docker", "exec", "--user", "1000:1000", "-e", "PATH=/usr/bin:/bin", container_name,
            "/usr/bin/curl", "-4", "-s", "--max-time", "5", FALLBACK_IP_URLS[0],
        ],
        timeout=8,
    )
    if rc2 == 0 and out2:
        ip2 = parse_plain_ip(out2)
        if ip2:
            return bridge, {
                "containerName": container_name,
                "exitIp": ip2,
                "exitCountry": None,
                "reachable": True,
                "probedAt": int(time.time()),
            }
    return bridge, {
        "containerName": container_name,
        "exitIp": None,
        "exitCountry": None,
        "reachable": False,
        "probedAt": int(time.time()),
        "failReason": f"rc={rc} took={took:.1f}s out={out[:60]!r} err={err[:120]!r}",
    }


def probe_due(bridge: str, container_name: str, now: float) -> bool:
    last = PROBE_CACHE.get(bridge)
    return (
        not last
        or not last.get("reachable")
        or last.get("containerName") != container_name
        or PROBE_FAILS.get(bridge, 0) > 0
        or now - last["probedAt"] >= PROBE_EVERY
    )


def probe_bridges(target_bridges: set[str] | None = None) -> None:
    ok, containers = list_bot_containers_checked()
    if not ok:
        # docker ps failed/timed out: keep existing PROBE_CACHE instead of flipping bots to blocked.
        return
    with LOCK:
        LAST_RUNNING.clear()
        LAST_RUNNING.update(containers)
        now = time.time()
        to_probe = [
            (b, c)
            for b, c in containers.items()
            if (b in target_bridges if target_bridges is not None else probe_due(b, c, now))
        ]
    results: dict[str, dict] = {}
    if to_probe:
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(probe_one_container, b, c) for b, c in to_probe]
            for fut in concurrent.futures.as_completed(futs):
                try:
                    b, res = fut.result()
                    results[b] = res
                except Exception:
                    pass
    with LOCK:
        now = time.time()
        for b, res in list(results.items()):
            if target_bridges is not None:
                # A policy change: earlier results say nothing about the new setup.
                LAST_GOOD.pop(b, None)
                PROBE_FAILS.pop(b, None)
            if res.get("reachable"):
                PROBE_FAILS[b] = 0
                LAST_GOOD[b] = res
                continue
            PROBE_FAILS[b] = PROBE_FAILS.get(b, 0) + 1
            pid = (STATE["bridges"].get(b) or {}).get("profile")
            if pid and pid in TUNNEL_PROBE_CACHE:
                TUNNEL_PROBE_CACHE[pid]["at"] = 0.0
            if PROBE_FAILS[b] % PROBE_LOG_EVERY == 1:
                print(
                    f"[rakazo-vpn-manager] probe failed {time.strftime('%F %T')} bridge={b} "
                    f"container={res.get('containerName')} streak={PROBE_FAILS[b]} {res.get('failReason')}",
                    flush=True,
                )
            good = LAST_GOOD.get(b)
            if (
                target_bridges is None
                and good
                and PROBE_FAILS[b] < FAIL_TOLERANCE
                and now - good["probedAt"] < LAST_GOOD_MAX_AGE
                and good.get("containerName") == res.get("containerName")
            ):
                results[b] = dict(good)
        if target_bridges is None:
            # Bots that stopped leave the list; ones not due this pass keep their last result.
            stale_bridges = (set(PROBE_CACHE) | set(LAST_GOOD) | set(PROBE_FAILS)) - set(containers)
            for b in stale_bridges:
                PROBE_CACHE.pop(b, None)
                LAST_GOOD.pop(b, None)
                PROBE_FAILS.pop(b, None)
        PROBE_CACHE.update(results)


def build_snapshot() -> dict:
    host_ip, host_country = refresh_host_ip()
    with LOCK:
        profile_list = list(PROFILES.values())
    tunnels = collect_tunnel_statuses(profile_list)
    docker_ok, running_fresh = list_bot_containers_checked()
    with LOCK:
        if docker_ok:
            LAST_RUNNING.clear()
            LAST_RUNNING.update(running_fresh)
            running = running_fresh
        else:
            running = dict(LAST_RUNNING)
        tunnel_map = {t["id"]: t for t in tunnels}
        all_bridges = set(STATE["bridges"].keys()) | set(running.keys()) | set(PROBE_CACHE.keys())

        bridges_out: dict[str, dict] = {}
        for bridge in sorted(all_bridges):
            cfg = STATE["bridges"].get(bridge, {"profile": None, "locked": False})
            profile_id = cfg.get("profile")
            locked = bool(cfg.get("locked", False))
            probe = PROBE_CACHE.get(bridge)
            cname = running.get(bridge) or (probe["containerName"] if probe else None)
            is_running = bridge in running
            t_info = tunnel_map.get(profile_id) if profile_id else None
            exit_ip = probe.get("exitIp") if probe else None
            exit_country = probe.get("exitCountry") if probe else None
            reachable = bool(probe.get("reachable")) if probe else False

            if not is_running:
                status = "stopped"
            elif locked:
                if not t_info or not t_info["up"]:
                    status = "blocked"
                elif probe is None:
                    status = "starting"
                elif not reachable or (host_ip and exit_ip == host_ip):
                    status = "blocked"
                else:
                    status = "vpn"
            elif profile_id:
                if not t_info or not t_info["up"]:
                    status = "fallback"
                elif probe is None:
                    status = "starting"
                elif not reachable or (host_ip and exit_ip == host_ip):
                    status = "fallback"
                else:
                    status = "vpn"
            else:
                # A running bridge without a VPN profile or Kill Switch is always direct, even if
                # its internet probe failed or has not run yet.
                status = "direct"

            bridges_out[bridge] = {
                "bridge": bridge,
                "profile": profile_id,
                "locked": locked,
                "running": is_running,
                "containerName": cname,
                "state": status,
                "exitIp": exit_ip,
                "exitCountry": exit_country,
                "probedAt": probe.get("probedAt") if probe else None,
            }

        now_ts = int(time.time())
        tunnels_out = [
            {**t, "cooldown": profile_cooldown_summary(t["id"], now_ts)}
            for t in tunnels
        ]
        return {
            "hostIp": host_ip,
            "hostCountry": host_country,
            "profiles": tunnels_out,
            "bridges": bridges_out,
            "updated": now_ts,
        }


_DEFAULT_BUILD_SNAPSHOT = build_snapshot


def get_snapshot(force: bool = False) -> dict:
    """Serve a fresh cached snapshot so frequent status reads do not serialize on shell probes."""
    if build_snapshot is not _DEFAULT_BUILD_SNAPSHOT:
        return build_snapshot()
    if not force:
        cached = events.get_cached_snapshot()
        if cached is not None:
            return cached
    snap = build_snapshot()
    events.publish_snapshot(snap)
    return snap


def _probe_bridge_async(bridge: str) -> None:
    try:
        probe_bridges({bridge})
        events.publish_snapshot(build_snapshot(), force_broadcast=True)
    except Exception as exc:
        log(f"async probe for {bridge} failed: {exc}")


def _commit_bridge_state(previous: dict[str, dict], prev_corrupt: bool) -> None:
    global STATE_CORRUPT
    try:
        save_state()
        apply_iptables_policies()
    except Exception:
        # Not applied: keep the old policy (rules and state) and let the caller see the error.
        STATE["bridges"] = previous
        STATE_CORRUPT = prev_corrupt
        try:
            save_state()
        except Exception as exc:
            log(f"state rollback save failed: {exc}")
        try:
            # A partially applied change (one table restored) must not outlive the rolled-back state.
            apply_iptables_policies()
        except Exception as exc:
            log(f"rules rollback apply failed: {exc}")
        raise


def _apply_bridge_policy_locked(bridge: str, profile_id: str | None, locked: bool) -> None:
    """Validate, persist, and apply iptables policy while caller holds LOCK."""
    global STATE_CORRUPT
    if not BRIDGE_RE.fullmatch(bridge):
        raise ValueError(f"Invalid bridge name: {bridge}")
    if profile_id is not None and profile_id not in PROFILES:
        raise ValueError(f"Unknown VPN profile: {profile_id}")
    if locked and not profile_id:
        raise ValueError("Cannot lock a bridge without a VPN profile")
    previous = dict(STATE["bridges"])
    prev_corrupt = STATE_CORRUPT
    if profile_id is None and not locked:
        STATE["bridges"].pop(bridge, None)
    else:
        STATE["bridges"][bridge] = {"profile": profile_id, "locked": locked}
    STATE_CORRUPT = False
    _commit_bridge_state(previous, prev_corrupt)
    # Clear cached reachability immediately even if the container is currently stopped.
    LAST_GOOD.pop(bridge, None)
    PROBE_FAILS.pop(bridge, None)
    PROBE_CACHE.pop(bridge, None)
    events.invalidate_snapshot()


def _finalize_bridge_policy(bridge: str, profile_id: str | None, locked: bool) -> dict:
    """Flush stale conntrack flows, refresh snapshot, and schedule an async probe outside LOCK."""
    flush_bridge_conntrack(bridge)
    snap = get_snapshot(force=True)
    events.broadcast_change("bridge_policy")
    threading.Thread(target=_probe_bridge_async, args=(bridge,), daemon=True).start()
    return snap["bridges"].get(bridge, {"bridge": bridge, "profile": profile_id, "locked": locked, "state": "stopped"})


def set_bridge_policy(bridge: str, profile_id: str | None, locked: bool) -> dict:
    if not BRIDGE_RE.fullmatch(bridge):
        raise ValueError(f"Invalid bridge name: {bridge}")
    with LOCK:
        _apply_bridge_policy_locked(bridge, profile_id, locked)
    return _finalize_bridge_policy(bridge, profile_id, locked)


def reconcile_bridges(desired: dict[str, dict]) -> dict:
    global STATE_CORRUPT
    changed_bridges: list[str] = []
    with LOCK:
        previous = dict(STATE["bridges"])
        prev_corrupt = STATE_CORRUPT
        next_bridges: dict[str, dict] = {}
        explicit: set[str] = set()
        for bridge, cfg in desired.items():
            if not BRIDGE_RE.fullmatch(bridge) or not isinstance(cfg, dict):
                continue
            explicit.add(bridge)
            profile_id = cfg.get("profile")
            locked = bool(cfg.get("locked", False))
            if profile_id and profile_id not in PROFILES:
                # Unknown profile: keep locked bridges fail-closed if profile missing!
                if locked:
                    next_bridges[bridge] = {"profile": str(profile_id), "locked": True}
                continue
            if profile_id:
                next_bridges[bridge] = {"profile": str(profile_id), "locked": locked}
            elif locked:
                next_bridges[bridge] = {"profile": None, "locked": True}
        # Locks are a union: only an explicit payload entry may change or unlock a bridge.
        for bridge, cfg in previous.items():
            if bridge not in explicit and cfg.get("locked"):
                next_bridges[bridge] = dict(cfg)
        changed_bridges = sorted(
            b for b in (set(previous) | set(next_bridges)) if previous.get(b) != next_bridges.get(b)
        )
        STATE["bridges"] = next_bridges
        STATE_CORRUPT = False
        _commit_bridge_state(previous, prev_corrupt)
    for bridge in changed_bridges:
        flush_bridge_conntrack(bridge)
    with LOCK:
        LAST_GOOD.clear()
        PROBE_FAILS.clear()
        events.invalidate_snapshot()
    probe_bridges(None)
    snap = get_snapshot(force=True)
    events.broadcast_change("reconcile")
    return snap


class _Manager:
    """This module as the HTTP handlers see it, read at call time."""

    def __getattr__(self, name: str):
        try:
            return globals()[name]
        except KeyError:
            raise AttributeError(name) from None

    def __setattr__(self, name: str, value) -> None:
        globals()[name] = value


rakazo_vpn_http.manager = rakazo_vpn_tunnels.manager = rakazo_vpn_rotation.manager = _Manager()


TUNNEL_RETRY: dict[str, tuple[int, float]] = {}  # profile id -> (failures, next attempt)


def main() -> int:
    bootstrap()
    stop_event = threading.Event()

    def handle_sig(*_args) -> None:
        stop_event.set()
        sys.exit(0)

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)

    threading.Thread(target=monitor_loop, args=(stop_event,), daemon=True).start()

    if os.path.exists(SOCK_PATH):
        os.unlink(SOCK_PATH)
    os.makedirs(os.path.dirname(SOCK_PATH), exist_ok=True)
    unix_srv = ThreadingUnixStreamServer(SOCK_PATH, ApiHandler)
    # Socket is bind-mounted into rakazo-supervisor-1 (root)
    os.chmod(SOCK_PATH, 0o660)
    threading.Thread(target=unix_srv.serve_forever, daemon=True).start()

    if HTTP_PORT > 0:
        http_srv = ThreadingHTTPServer(("127.0.0.1", HTTP_PORT), TcpApiHandler)
        print(f"rakazo-vpn-manager ready: {len(PROFILES)} profiles loaded, unix={SOCK_PATH}, http=127.0.0.1:{HTTP_PORT}", flush=True)
        http_srv.serve_forever()
    else:
        print(f"rakazo-vpn-manager ready: {len(PROFILES)} profiles loaded, unix={SOCK_PATH}, http=disabled", flush=True)
        stop_event.wait()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
