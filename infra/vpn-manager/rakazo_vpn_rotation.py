"""VPN profile cooldown tracking, conntrack cleanup, and collision-aware bridge rotation."""

from __future__ import annotations

import ipaddress
import re
import time

# The running manager, set by rakazo-vpn-manager.py before it serves anything.
manager = None

DOMAIN_RE = re.compile(r"^[a-z0-9.-]{1,253}\Z")
COOLDOWN_REASONS = frozenset({"403", "captcha", "timeout", "burned", "collision", "manual"})
DEFAULT_COOLDOWN_SEC = 1800
MAX_COOLDOWN_SEC = 86400


class NoAlternateVpnProfile(Exception):
    pass


def parse_cooldowns_dict(raw_cooldowns: object, now: int | None = None) -> dict[str, dict[str, dict]]:
    if not isinstance(raw_cooldowns, dict):
        return {}
    cutoff = int(time.time() if now is None else now)
    clean_cd: dict[str, dict[str, dict]] = {}
    for pid, scopes in raw_cooldowns.items():
        if not isinstance(pid, str) or not isinstance(scopes, dict):
            continue
        valid_scopes: dict[str, dict] = {}
        for scope, entry in scopes.items():
            if not isinstance(scope, str) or not isinstance(entry, dict):
                continue
            until = entry.get("until")
            if not isinstance(until, (int, float)) or int(until) <= cutoff:
                continue
            reason = str(entry.get("reason") or "manual")
            if reason not in COOLDOWN_REASONS:
                reason = "manual"
            valid_scopes[scope] = {
                "until": int(until),
                "reason": reason,
                "burnedAt": int(entry.get("burnedAt") or cutoff),
            }
        if valid_scopes:
            clean_cd[pid] = valid_scopes
    return clean_cd


def prune_cooldowns(now: float | None = None) -> None:
    """Drop expired cooldowns; remove the top-level key when empty to keep state minimal."""
    raw = manager.STATE.get("cooldowns")
    if not isinstance(raw, dict):
        manager.STATE.pop("cooldowns", None)
        return
    cutoff = int(time.time() if now is None else now)
    for pid in list(raw):
        scopes = raw.get(pid)
        if not isinstance(scopes, dict):
            raw.pop(pid, None)
            continue
        for scope in list(scopes):
            entry = scopes.get(scope)
            if not isinstance(entry, dict) or int(entry.get("until", 0)) <= cutoff:
                scopes.pop(scope, None)
        if not scopes:
            raw.pop(pid, None)
    if not raw:
        manager.STATE.pop("cooldowns", None)


def normalize_cooldown_domain(domain: object) -> str | None:
    if domain is None:
        return None
    if not isinstance(domain, str):
        raise ValueError("domain must be a string")
    cleaned = domain.strip().lower().rstrip(".")
    if not cleaned:
        return None
    if "://" in cleaned:
        cleaned = cleaned.split("://", 1)[1].split("/", 1)[0].split(":", 1)[0]
    cleaned = cleaned.removeprefix("www.")
    if not DOMAIN_RE.fullmatch(cleaned) or ".." in cleaned:
        raise ValueError(f"Invalid domain: {domain}")
    return cleaned


def active_cooldown_for(pid: str, domain: str | None = None, now: float | None = None) -> dict | None:
    """Return the active cooldown entry for a profile (global '*' or matching domain), or None."""
    raw = manager.STATE.get("cooldowns")
    if not isinstance(raw, dict):
        return None
    scopes = raw.get(pid)
    if not isinstance(scopes, dict):
        return None
    cutoff = int(time.time() if now is None else now)
    candidates: list[tuple[str, dict]] = []
    for scope in ("*", domain) if domain else ("*",):
        entry = scopes.get(scope)
        if isinstance(entry, dict) and int(entry.get("until", 0)) > cutoff:
            candidates.append((scope, entry))
    if not candidates:
        return None
    scope, best = max(candidates, key=lambda item: int(item[1].get("until", 0)))
    return {
        "scope": scope,
        "reason": best.get("reason", "manual"),
        "until": int(best["until"]),
        "burnedAt": int(best.get("burnedAt", cutoff)),
        "remainingSec": max(0, int(best["until"]) - cutoff),
    }


def profile_cooldown_summary(pid: str, now: float | None = None) -> dict | None:
    """Summary of any active global or domain cooldowns on a profile for status snapshots."""
    raw = manager.STATE.get("cooldowns")
    if not isinstance(raw, dict):
        return None
    scopes = raw.get(pid)
    if not isinstance(scopes, dict):
        return None
    cutoff = int(time.time() if now is None else now)
    active = [
        (scope, entry)
        for scope, entry in scopes.items()
        if isinstance(entry, dict) and int(entry.get("until", 0)) > cutoff
    ]
    if not active:
        return None
    scope, longest = max(active, key=lambda item: int(item[1].get("until", 0)))
    return {
        "scope": scope,
        "reason": longest.get("reason", "manual"),
        "until": int(longest["until"]),
        "remainingSec": max(0, int(longest["until"]) - cutoff),
        "domains": sorted(s for s, _ in active if s != "*"),
    }


def flush_bridge_conntrack(bridge: str) -> bool:
    """Drop stale NAT/conntrack flows for a bridge after switching its VPN profile (best-effort)."""
    if not manager.BRIDGE_RE.fullmatch(bridge):
        return False
    rc, out, _ = manager.sh(["ip", "-4", "-o", "addr", "show", "dev", bridge], timeout=5)
    if rc != 0 or not out:
        return False
    m = re.search(r"\binet\s+(\d+\.\d+\.\d+\.\d+/\d+)\b", out)
    if not m:
        return False
    try:
        subnet = str(ipaddress.ip_interface(m.group(1)).network)
    except ValueError:
        return False
    rc_ct, _, err_ct = manager.sh(["conntrack", "-D", "-s", subnet], timeout=6)
    if (
        rc_ct != 0
        and err_ct
        and "0 flow entries" not in err_ct.lower()
        and "no such file" not in err_ct.lower()
    ):
        manager.log(f"conntrack flush skipped for {bridge} ({subnet}): {err_ct}")
    return rc_ct == 0


def clear_profile_cooldown(pid: str, domain: object = None) -> dict:
    """Clear active cooldowns on a VPN profile (all scopes, or one domain)."""
    norm_domain = normalize_cooldown_domain(domain)
    with manager.LOCK:
        if pid not in manager.PROFILES:
            raise ValueError(f"Unknown VPN profile: {pid}")
        cooldowns = manager.STATE.get("cooldowns")
        cleared = False
        if isinstance(cooldowns, dict) and pid in cooldowns:
            if norm_domain:
                cleared = cooldowns[pid].pop(norm_domain, None) is not None
            else:
                cleared = bool(cooldowns.pop(pid, None))
            prune_cooldowns()
            manager.save_state()
            if hasattr(manager, "events"):
                manager.events.invalidate_snapshot()
    return {"ok": True, "profile": pid, "cleared": cleared}


def rotate_bridge_profile(
    bridge: str,
    *,
    country: object = None,
    reason: object = "manual",
    domain: object = None,
    cooldown_sec: object = DEFAULT_COOLDOWN_SEC,
    owner: object = None,
) -> dict:
    """Rotate a bridge to a clean, non-colliding healthy VPN profile and cool down the previous one."""
    if not manager.BRIDGE_RE.fullmatch(bridge):
        raise ValueError(f"Invalid bridge name: {bridge}")
    wanted_country: str | None = None
    if country is not None and str(country).strip():
        wanted_country = manager.valid_country(str(country).strip())
        if not wanted_country:
            raise ValueError(f"Invalid country code: {country}")
    reason_str = str(reason or "manual").strip().lower()
    if reason_str not in COOLDOWN_REASONS:
        raise ValueError(f"Invalid cooldown reason: {reason}")
    norm_domain = normalize_cooldown_domain(domain)
    if not isinstance(cooldown_sec, (int, float)) or isinstance(cooldown_sec, bool):
        raise ValueError("cooldownSec must be an integer")
    cooldown_int = int(cooldown_sec)
    if cooldown_int < 0 or cooldown_int > MAX_COOLDOWN_SEC:
        raise ValueError(f"cooldownSec must be between 0 and {MAX_COOLDOWN_SEC}")
    if owner is not None and (not isinstance(owner, str) or not manager.OWNER_RE.fullmatch(owner)):
        raise ValueError("Invalid owner")

    with manager.LOCK:
        profile_list = list(manager.PROFILES.values())
    tunnels = {t["id"]: t for t in manager.collect_tunnel_statuses(profile_list)}

    with manager.LOCK:
        now = int(time.time())
        prune_cooldowns(now)
        current_cfg = manager.STATE["bridges"].get(bridge) or {"profile": None, "locked": False}
        previous_profile = current_cfg.get("profile")
        locked = bool(current_cfg.get("locked", False))
        prev_country = (
            manager.PROFILES[previous_profile]["countryCode"]
            if previous_profile in manager.PROFILES
            else None
        )

        usage_counts: dict[str, int] = {}
        used_exit_ips: set[str] = set()
        for other_bridge, cfg in manager.STATE["bridges"].items():
            if other_bridge == bridge:
                continue
            other_pid = cfg.get("profile")
            if other_pid:
                usage_counts[other_pid] = usage_counts.get(other_pid, 0) + 1
            probe = manager.PROBE_CACHE.get(other_bridge)
            if probe and probe.get("exitIp"):
                used_exit_ips.add(probe["exitIp"])

        profile_known_ips: dict[str, set[str]] = {}
        for other_bridge, probe in manager.PROBE_CACHE.items():
            other_pid = (manager.STATE["bridges"].get(other_bridge) or {}).get("profile")
            if other_pid and probe.get("exitIp"):
                profile_known_ips.setdefault(other_pid, set()).add(probe["exitIp"])

        candidates: list[tuple[tuple, dict]] = []
        for pid, prof in manager.PROFILES.items():
            if pid == previous_profile:
                continue
            if owner and prof.get("owner") and prof["owner"] != owner:
                continue
            if wanted_country and prof.get("countryCode") != wanted_country:
                continue
            t_info = tunnels.get(pid)
            if not t_info or not t_info.get("up"):
                continue
            if active_cooldown_for(pid, norm_domain, now):
                continue
            used = usage_counts.get(pid, 0)
            collides = bool(profile_known_ips.get(pid, set()) & used_exit_ips)
            same_country_penalty = 0 if (prev_country and prof.get("countryCode") == prev_country) else 1
            rank = (1 if collides else 0, used, same_country_penalty, pid)
            candidates.append((rank, prof))

        if not candidates:
            scope_note = f" in {wanted_country}" if wanted_country else ""
            raise NoAlternateVpnProfile(
                f"No healthy alternate VPN profile available{scope_note} (others may be down or on cooldown)."
            )

        candidates.sort(key=lambda item: item[0])
        chosen = dict(candidates[0][1])

        # Hold RLock across policy/state commit and cooldown persistence so concurrent rotations
        # cannot pick the same profile or overwrite a Kill Switch update, then release before slow I/O.
        manager._apply_bridge_policy_locked(bridge, chosen["id"], locked)
        if previous_profile and cooldown_int > 0:
            now_after = int(time.time())
            cd_map = manager.STATE.setdefault("cooldowns", {})
            scope_key = norm_domain or "*"
            cd_map.setdefault(previous_profile, {})[scope_key] = {
                "until": now_after + cooldown_int,
                "reason": reason_str,
                "burnedAt": now_after,
            }
            try:
                manager.save_state()
                if hasattr(manager, "events"):
                    manager.events.invalidate_snapshot()
            except Exception as exc:
                manager.log(f"cooldown save failed after rotation: {exc}")

    bridge_state = manager._finalize_bridge_policy(bridge, chosen["id"], locked)

    manager.log(
        f"rotated {bridge}: {previous_profile or 'direct'} -> {chosen['id']} "
        f"({chosen['countryCode']}) reason={reason_str}"
        + (f" domain={norm_domain}" if norm_domain else "")
    )
    return {
        "previousProfile": previous_profile,
        "profile": chosen["id"],
        "profileName": chosen.get("name") or chosen.get("serverLabel") or chosen["id"],
        "countryCode": chosen["countryCode"],
        "countryName": chosen["countryName"],
        "bridge": bridge_state,
    }
