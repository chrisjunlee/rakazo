"""Building a profile's WireGuard tunnel on the host, and taking it down again."""

from __future__ import annotations

import os
import re
import sys
import tempfile
import time

# The running manager, set by rakazo-vpn-manager.py before it serves anything.
manager = None


def cleanup_legacy_single_tunnel() -> None:
    # Tear down the old single-tunnel wgrk setup cleanly if present.
    while manager.sh([*manager.IPT, "-t", "mangle", "-D", "PREROUTING", "-i", "rakazo-c+", "-j", "MARK", "--set-mark", "0x7100"])[0] == 0:
        pass
    while manager.sh([*manager.IPT, "-t", "nat", "-D", "POSTROUTING", "-o", "wgrk", "-j", "MASQUERADE"])[0] == 0:
        pass
    while manager.sh([*manager.IPT, "-t", "mangle", "-D", "FORWARD", "-o", "wgrk", "-p", "tcp", "--tcp-flags", "SYN,RST", "SYN", "-j", "TCPMSS", "--clamp-mss-to-pmtu"])[0] == 0:
        pass
    while manager.sh(["ip", "rule", "del", "fwmark", "0x7100", "lookup", "7100", "priority", manager.RULE_PRIO])[0] == 0:
        pass
    manager.sh(["ip", "route", "flush", "table", "7100"])
    manager.sh(["ip", "link", "del", "wgrk"])


def ensure_tunnel_up(profile: dict) -> None:
    iface = profile["iface"]
    conf = profile["path"]
    if not profile["addrV4"]:
        raise RuntimeError(f"Profile {profile['id']} missing IPv4 Address")

    rc, stripped, err = manager.sh(["wg-quick", "strip", conf])
    if rc != 0 or not stripped:
        raise RuntimeError(f"wg-quick strip failed for {conf}: {err}")
    stripped = manager.with_keepalive(stripped)

    try:
        configure_tunnel(profile, stripped)
    except Exception:
        # A half-built interface looks finished to retry_missing_tunnels, so it would never be
        # tried again. Without it the next pass starts over, and its table's blackhole route
        # keeps this VPN's traffic from leaving another way meanwhile.
        manager.sh(["ip", "link", "del", iface])
        raise


def configure_tunnel(profile: dict, stripped: str) -> None:
    iface = profile["iface"]
    table = str(profile["table"])
    mark = profile["markHex"]
    addr = profile["addrV4"]

    # Recreate cleanly if missing; if already present, update wg conf in place.
    rc_link, _, _ = manager.sh(["ip", "link", "show", "dev", iface])
    if rc_link != 0:
        rc, _, err = manager.sh(["ip", "link", "add", iface, "type", "wireguard"])
        if rc != 0:
            raise RuntimeError(f"ip link add {iface} failed: {err}")

    with tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=True) as tf:
        tf.write(stripped + "\n")
        tf.flush()
        rc, _, err = manager.sh(["wg", "setconf", iface, tf.name])
    if rc != 0:
        raise RuntimeError(f"wg setconf {iface} failed: {err}")

    manager.sh(["ip", "addr", "flush", "dev", iface])
    # Only the address itself: a prefix from the file would add a route for that whole range to
    # the host's main table and pull other traffic (another computer's subnet) into this tunnel.
    addr = addr.split("/", 1)[0] + "/32"
    rc, _, err = manager.sh(["ip", "addr", "add", addr, "dev", iface])
    if rc != 0:
        raise RuntimeError(f"ip addr add {addr} dev {iface} failed: {err}")
    rc, _, err = manager.sh(["ip", "link", "set", iface, "mtu", "1420", "up"])
    if rc != 0:
        raise RuntimeError(f"ip link set {iface} up failed: {err}")
    ensure_kernel_routing_sysctls(iface)

    rc, _, err = manager.sh(["ip", "route", "replace", "blackhole", "default", "table", table, "metric", "4000"])
    if rc != 0:
        raise RuntimeError(f"ip route blackhole table {table} failed: {err}")
    rc, _, err = manager.sh(["ip", "route", "replace", "default", "dev", iface, "table", table])
    if rc != 0:
        raise RuntimeError(f"ip route default dev {iface} table {table} failed: {err}")
    # Install a higher-priority guard rule before clearing stale rules at RULE_PRIO so marked
    # traffic can never fall through to the host main table during a tunnel rebuild.
    guard_prio = str(max(1, int(manager.RULE_PRIO) - 1))
    guard_added = (
        manager.sh(["ip", "rule", "add", "fwmark", f"{mark}/0xffff", "lookup", table, "priority", guard_prio])[0]
        == 0
    )
    try:
        # Any rule left for this mark, table, or interface (a profile removed, or numbers that moved
        # after a restart) would steer traffic into the wrong tunnel, so clear them before adding ours.
        clear_rules(mark, table, iface)
        rc, _, err = manager.sh(["ip", "rule", "add", "fwmark", f"{mark}/0xffff", "lookup", table, "priority", manager.RULE_PRIO])
        if rc != 0:
            raise RuntimeError(f"ip rule add fwmark {mark} table {table} failed: {err}")
    finally:
        if guard_added:
            manager.sh(["ip", "rule", "del", "fwmark", f"{mark}/0xffff", "lookup", table, "priority", guard_prio])
    # Bind host-originated tunnel probes (`curl --interface <iface>`) to this tunnel's table so
    # they do not fall through to the host's main table or Tailscale policy rules.
    rc, _, err = manager.sh(["ip", "rule", "add", "oif", iface, "lookup", table, "priority", manager.RULE_PRIO])
    if rc != 0:
        manager.log(f"ip rule add oif {iface} table {table} failed: {err}")

    if manager.sh([*manager.IPT, "-t", "nat", "-C", "POSTROUTING", "-o", iface, "-j", "MASQUERADE"])[0] != 0:
        rc, _, err = manager.sh([*manager.IPT, "-t", "nat", "-A", "POSTROUTING", "-o", iface, "-j", "MASQUERADE"])
        if rc != 0:
            raise RuntimeError(f"iptables MASQUERADE for {iface} failed: {err}")
    if manager.sh([*manager.IPT, "-t", "mangle", "-C", "FORWARD", "-o", iface, "-p", "tcp", "--tcp-flags", "SYN,RST", "SYN", "-j", "TCPMSS", "--clamp-mss-to-pmtu"])[0] != 0:
        rc, _, err = manager.sh([*manager.IPT, "-t", "mangle", "-A", "FORWARD", "-o", iface, "-p", "tcp", "--tcp-flags", "SYN,RST", "SYN", "-j", "TCPMSS", "--clamp-mss-to-pmtu"])
        if rc != 0:
            manager.log(f"TCPMSS clamp for {iface} failed: {err}")

    now = time.time()
    profile["upAt"] = now
    live = manager.PROFILES.get(profile["id"])
    if live is not None:
        live["upAt"] = now


def ensure_kernel_routing_sysctls(iface: str) -> None:
    """Keep IPv4 forwarding on and relax strict rp_filter, which drops policy-routed WireGuard replies."""
    manager.sh(["sysctl", "-qw", "net.ipv4.ip_forward=1"])
    manager.sh(["sysctl", "-qw", f"net.ipv4.conf.{iface}.rp_filter=2"])
    # Linux uses max(conf.all.rp_filter, conf.<iface>.rp_filter), so strict all.rp_filter=1
    # silently drops return packets even when the per-interface value is 2 (loose).
    rc, out, _ = manager.sh(["sysctl", "-n", "net.ipv4.conf.all.rp_filter"])
    if rc == 0 and out.strip() == "1":
        manager.sh(["sysctl", "-qw", "net.ipv4.conf.all.rp_filter=2"])


def clear_rules(mark: str, table: str, iface: str | None = None) -> None:
    selectors: list[list[str]] = [["fwmark", f"{mark}/0xffff"], ["lookup", table]]
    if iface:
        selectors.append(["oif", iface])
    for selector in selectors:
        for _ in range(64):
            if manager.sh(["ip", "rule", "del", *selector, "priority", manager.RULE_PRIO])[0] != 0:
                break


def teardown_tunnel(profile: dict) -> None:
    """Undo ensure_tunnel_up for a profile that is being removed."""
    iface = profile["iface"]
    clear_rules(profile["markHex"], str(profile["table"]), iface)
    manager.sh(["ip", "route", "flush", "table", str(profile["table"])])
    while manager.sh([*manager.IPT, "-t", "nat", "-D", "POSTROUTING", "-o", iface, "-j", "MASQUERADE"])[0] == 0:
        pass
    while manager.sh([*manager.IPT, "-t", "mangle", "-D", "FORWARD", "-o", iface, "-p", "tcp", "--tcp-flags", "SYN,RST", "SYN", "-j", "TCPMSS", "--clamp-mss-to-pmtu"])[0] == 0:
        pass
    manager.sh(["ip", "link", "del", iface])


def remove_orphan_tunnels() -> None:
    """Take down tunnels whose file is gone, so a removed VPN stops holding a connection."""
    rc, out, _ = manager.sh(["ip", "-o", "link", "show", "type", "wireguard"])
    if rc != 0:
        return
    known = {p["iface"] for p in manager.PROFILES.values()}
    for iface in set(re.findall(r"^\d+:\s+(wgrk_[0-9a-f]{6})[:@]", out, re.MULTILINE)) - known:
        for _ in range(64):
            if manager.sh(["ip", "rule", "del", "oif", iface, "priority", manager.RULE_PRIO])[0] != 0:
                break
        while manager.sh([*manager.IPT, "-t", "nat", "-D", "POSTROUTING", "-o", iface, "-j", "MASQUERADE"])[0] == 0:
            pass
        while manager.sh([*manager.IPT, "-t", "mangle", "-D", "FORWARD", "-o", iface, "-p", "tcp", "--tcp-flags", "SYN,RST", "SYN", "-j", "TCPMSS", "--clamp-mss-to-pmtu"])[0] == 0:
            pass
        manager.sh(["ip", "link", "del", iface])
        manager.log(f"removed leftover tunnel {iface}")


def ensure_jump(base: list[str], chain: str, jump: str) -> None:
    """Keep exactly one `-i rakazo-c+ -j <jump>` rule at the top of `chain`.

    The new rule goes in before any stale copy is deleted (by index), so the jump is never absent.
    """
    wanted = f"-A {chain} -i rakazo-c+ -j {jump}"
    rc, out, err = manager.sh([*base, "-S", chain])
    if rc != 0:
        raise RuntimeError(f"{base[0]} -S {chain} failed: {err}")
    rules = [l.strip() for l in out.splitlines() if l.strip().startswith(f"-A {chain} ")]
    hits = [i for i, l in enumerate(rules, 1) if l == wanted]
    if not hits or hits[0] != 1:
        rc, _, err = manager.sh([*base, "-I", chain, "1", "-i", "rakazo-c+", "-j", jump])
        if rc != 0:
            raise RuntimeError(f"{base[0]} -I {chain} failed: {err}")
        hits = [1] + [h + 1 for h in hits]
    for idx in reversed(hits[1:]):
        rc, _, err = manager.sh([*base, "-D", chain, str(idx)])
        if rc != 0:
            raise RuntimeError(f"{base[0]} -D {chain} {idx} failed: {err}")


def has_docker_user(base: list[str]) -> bool:
    rc_f, fwd_out, _ = manager.sh([*base, "-S", "FORWARD"])
    if rc_f != 0 or "-j DOCKER-USER" not in fwd_out:
        return False
    return manager.sh([*base, "-S", "DOCKER-USER"])[0] == 0


def remove_jumps(base: list[str], chain: str, jump: str) -> None:
    wanted = f"-A {chain} -i rakazo-c+ -j {jump}"
    rc, out, _ = manager.sh([*base, "-S", chain])
    if rc != 0:
        return
    rules = [l.strip() for l in out.splitlines() if l.strip().startswith(f"-A {chain} ")]
    hits = [i for i, l in enumerate(rules, 1) if l == wanted]
    for idx in reversed(hits):
        manager.sh([*base, "-D", chain, str(idx)])


def ensure_forward_hook_position() -> None:
    """Keep RAKAZO-VPN-KS in DOCKER-USER (so Docker restarts never preempt it), or FORWARD if absent."""
    if has_docker_user(manager.IPT):
        manager.ensure_jump(manager.IPT, "DOCKER-USER", manager.KS_CHAIN)
        remove_jumps(manager.IPT, "FORWARD", manager.KS_CHAIN)
    else:
        manager.ensure_jump(manager.IPT, "FORWARD", manager.KS_CHAIN)
    manager.ensure_jump([*manager.IPT, "-t", "mangle"], "PREROUTING", manager.MANGLE_CHAIN)
    try:
        if has_docker_user(manager.IPT6):
            manager.ensure_jump(manager.IPT6, "DOCKER-USER", "DROP")
            remove_jumps(manager.IPT6, "FORWARD", "DROP")
        else:
            manager.ensure_jump(manager.IPT6, "FORWARD", "DROP")
    except RuntimeError as exc:
        # Hosts without usable ip6tables never carried IPv6 for the computers; do not block IPv4 policy on it.
        manager.log(f"ipv6 FORWARD drop not ensured: {exc}")


def restore_table(payload: str) -> None:
    """Apply one table's rules in a single atomic iptables-restore transaction (only declared chains are touched)."""
    rc, _, err = manager.sh(["iptables-restore", "-w", "--noflush"], timeout=20, input_text=payload)
    if rc != 0:
        raise RuntimeError(f"iptables-restore failed (rc={rc}), previous rules kept: {err}")


def build_policy_payloads(tunnels: dict[str, dict]) -> tuple[str, str]:
    """iptables-restore payloads (filter, mangle) for RAKAZO-VPN-KS and RAKAZO-VPN-MANGLE from STATE + tunnel health."""
    mangle_rules: list[str] = []
    ks_rules = [f"-A {manager.KS_CHAIN} -o rakazo-c+ -j RETURN"]

    for bridge, cfg in sorted(manager.STATE["bridges"].items()):
        if not manager.BRIDGE_RE.fullmatch(bridge):
            continue
        pid = cfg.get("profile")
        locked = bool(cfg.get("locked", False))
        prof = manager.PROFILES.get(pid) if pid else None
        t_info = tunnels.get(pid) if pid else None

        if prof and (locked or (t_info and t_info["up"])):
            mangle_rules.append(
                f"-A {manager.MANGLE_CHAIN} -i {bridge} -j MARK --set-xmark {prof['markHex']}/0xffff"
            )

        if locked:
            if prof:
                ks_rules.append(f"-A {manager.KS_CHAIN} -i {bridge} -o {prof['iface']} -j RETURN")
            ks_rules.append(f"-A {manager.KS_CHAIN} -i {bridge} -j DROP")

    def table(name: str, chain: str, rules: list[str]) -> str:
        return "\n".join([f"*{name}", f":{chain} - [0:0]", f"-F {chain}", *rules, "COMMIT"]) + "\n"

    return table("filter", manager.KS_CHAIN, ks_rules), table("mangle", manager.MANGLE_CHAIN, mangle_rules)


def retry_missing_tunnels(now: float) -> None:
    """Bring up missing tunnels and rebuild stalled/unhealthy ones, backing off to 5 min."""
    with manager.LOCK:
        profiles = [dict(p) for p in manager.PROFILES.values()]
    for pid in set(manager.TUNNEL_RETRY) - {p["id"] for p in profiles}:
        del manager.TUNNEL_RETRY[pid]
    for prof in profiles:
        pid = prof["id"]
        fails, next_at = manager.TUNNEL_RETRY.get(pid, (0, 0.0))
        if now < next_at:
            continue
        link_exists = manager.sh(["ip", "link", "show", "dev", prof["iface"]])[0] == 0
        with manager.LOCK:
            probe_info = manager.tunnel_probe_info(manager.TUNNEL_PROBE_CACHE, pid)
            probe_failed = (
                manager.tunnel_reachable(manager.TUNNEL_PROBE_CACHE, pid) is False
                and probe_info["fails"] >= 2
            )
        if link_exists and not probe_failed:
            continue
        try:
            affected_bridges: list[str] = []
            with manager.LOCK:
                if pid in manager.PROFILES:
                    manager.ensure_tunnel_up(prof)
                    if probe_failed:
                        manager.TUNNEL_PROBE_CACHE.pop(pid, None)
                    affected_bridges = sorted(
                        b
                        for b, cfg in manager.STATE["bridges"].items()
                        if cfg.get("profile") == pid
                    )
            for bridge in affected_bridges:
                manager.flush_bridge_conntrack(bridge)
            manager.TUNNEL_RETRY[pid] = (0, now + 30) if probe_failed else (0, 0.0)
            if not probe_failed:
                manager.TUNNEL_RETRY.pop(pid, None)
            else:
                manager.log(f"rebuilt stalled tunnel for profile {pid}")
        except Exception as exc:
            manager.TUNNEL_RETRY[pid] = (fails + 1, now + min(300, 15 * 2**fails))
            manager.log(f"profile {pid} tunnel retry failed: {exc}")


def monitor_loop(stop_event) -> None:
    while not stop_event.is_set():
        try:
            retry_missing_tunnels(time.time())
            host_ip, _ = manager.refresh_host_ip()
            with manager.LOCK:
                profile_list = list(manager.PROFILES.values())
            manager.probe_tunnels(
                profile_list,
                manager.TUNNEL_PROBE_CACHE,
                host_ip,
                manager.sh,
                time.time(),
                manager.LOCK,
                active_profiles=manager.PROFILES,
            )
            manager.apply_iptables_policies()
        except Exception as exc:
            print(f"[rakazo-vpn-manager] monitor apply error: {exc}", file=sys.stderr, flush=True)
        try:
            manager.probe_bridges(None)
            manager.events.publish_snapshot(manager.build_snapshot())
        except Exception as exc:
            print(f"[rakazo-vpn-manager] monitor error: {exc}", file=sys.stderr, flush=True)
        stop_event.wait(12)


def bootstrap() -> None:
    manager.STARTED_AT = time.time()
    manager.cleanup_legacy_single_tunnel()
    with manager.LOCK:
        manager.PROFILES = manager.load_profiles()
        manager.STATE = manager.load_state()
        manager.sync_active_lock_marker()
        manager.remove_orphan_tunnels()
        # Policy first: locked bridges are dropped (fail closed) before any tunnel exists.
        # A failure here is retried by the monitor loop and must not stop the manager.
        try:
            manager.apply_iptables_policies()
        except Exception as exc:
            manager.log(f"initial policy apply failed: {exc}")
        for prof in manager.PROFILES.values():
            try:
                manager.ensure_tunnel_up(prof)
            except Exception as exc:
                manager.log(f"profile {prof['id']} skipped, tunnel not brought up: {exc}")
        try:
            manager.apply_iptables_policies()
        except Exception as exc:
            manager.log(f"policy apply after tunnels failed: {exc}")


def sync_active_lock_marker() -> None:
    """Keep a `.vpn-active` marker beside SOCK_PATH whenever any bridge is locked or state is corrupt."""
    sock_dir = os.path.dirname(manager.SOCK_PATH)
    if not sock_dir:
        return
    marker = os.path.join(sock_dir, ".vpn-active")
    has_locked = manager.STATE_CORRUPT or any(
        bool(cfg.get("locked")) for cfg in manager.STATE.get("bridges", {}).values()
    )
    try:
        if has_locked:
            os.makedirs(sock_dir, exist_ok=True)
            with open(marker, "w", encoding="utf-8") as f:
                f.write("locked\n")
        else:
            try:
                os.unlink(marker)
            except FileNotFoundError:
                pass
    except OSError:
        pass


def tunnel_status(profile: dict) -> dict:
    iface = profile["iface"]
    rc, out, _ = manager.sh(["wg", "show", iface, "latest-handshakes"])
    age = None
    if rc == 0 and out:
        parts = out.split()
        try:
            ts = int(parts[-1])
            if ts > 0:
                age = max(0, int(time.time() - ts))
        except ValueError:
            age = None

    _, ep_out, _ = manager.sh(["wg", "show", iface, "endpoints"])
    endpoint = ep_out.split()[-1] if ep_out else None

    rc_link, link_out, _ = manager.sh(["ip", "link", "show", "dev", iface])
    link_up = rc_link == 0 and "UP" in link_out

    if not link_up:
        up = False
    elif age is not None:
        up = age < manager.STALE_AFTER
    else:
        up = (time.time() - float(profile.get("upAt", manager.STARTED_AT))) < manager.STARTUP_GRACE
    if up and manager.tunnel_reachable(manager.TUNNEL_PROBE_CACHE, profile["id"]) is False:
        up = False
    probe_info = manager.tunnel_probe_info(manager.TUNNEL_PROBE_CACHE, profile["id"])

    return {
        **manager.profile_public(profile),
        "up": up,
        "handshakeAgeSec": age,
        "endpoint": endpoint,
        "exitIp": probe_info["exitIp"],
        "exitCountry": probe_info["exitCountry"],
        "latencyMs": probe_info["latencyMs"],
        "failReason": probe_info["failReason"],
    }


def collect_tunnel_statuses(profiles: list[dict]) -> list[dict]:
    """Query all WireGuard tunnels in 2 batched commands instead of 3*N, outside LOCK."""
    if not profiles:
        return []
    if manager.tunnel_status is not tunnel_status:
        return [manager.tunnel_status(p) for p in profiles]

    rc_wg, wg_out, _ = manager.sh(["wg", "show", "all", "dump"], timeout=8)
    rc_link, link_out, _ = manager.sh(["ip", "link", "show"], timeout=8)
    if rc_wg != 0 or rc_link != 0:
        return [manager.tunnel_status(p) for p in profiles]

    handshakes: dict[str, int] = {}
    endpoints: dict[str, str] = {}
    for line in wg_out.splitlines():
        cols = line.split("\t")
        if len(cols) >= 6:
            iface = cols[0]
            ep = cols[3]
            if ep and ep != "(none)":
                endpoints[iface] = ep
            try:
                ts = int(cols[5])
                if ts > 0:
                    handshakes[iface] = max(handshakes.get(iface, 0), ts)
            except ValueError:
                pass

    up_ifaces: set[str] = set()
    for line in link_out.splitlines():
        m = re.match(r"^\d+:\s+([^:@\s]+)(?:@[^:\s]+)?:\s+<([^>]*)>", line)
        if m and "UP" in m.group(2).split(","):
            up_ifaces.add(m.group(1))

    now = time.time()
    out: list[dict] = []
    for profile in profiles:
        iface = profile["iface"]
        ts = handshakes.get(iface)
        age = max(0, int(now - ts)) if ts else None
        link_up = iface in up_ifaces
        if not link_up:
            up = False
        elif age is not None:
            up = age < manager.STALE_AFTER
        else:
            up = (now - float(profile.get("upAt", manager.STARTED_AT))) < manager.STARTUP_GRACE
        if up and manager.tunnel_reachable(manager.TUNNEL_PROBE_CACHE, profile["id"]) is False:
            up = False
        probe_info = manager.tunnel_probe_info(manager.TUNNEL_PROBE_CACHE, profile["id"])
        out.append({
            **manager.profile_public(profile),
            "up": up,
            "handshakeAgeSec": age,
            "endpoint": endpoints.get(iface),
            "exitIp": probe_info["exitIp"],
            "exitCountry": probe_info["exitCountry"],
            "latencyMs": probe_info["latencyMs"],
            "failReason": probe_info["failReason"],
        })
    return out
