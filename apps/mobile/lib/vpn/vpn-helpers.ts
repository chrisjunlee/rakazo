import type {
  BotVpnStatus,
  ComputerVpnRuntimeState,
  VpnProfileInfo,
  VpnTestResult,
} from "@rakazo/contracts";

export function vpnRuntimeLabel(state: ComputerVpnRuntimeState): string {
  switch (state) {
    case "direct":
      return "Direct";
    case "vpn":
      return "VPN";
    case "starting":
      return "Starting";
    case "fallback":
      return "Fallback";
    case "blocked":
      return "Blocked";
    case "stopped":
      return "Stopped";
  }
}

export function vpnProfileSummary(profile: VpnProfileInfo): string {
  const parts: string[] = [];
  if (profile.countryCode) parts.push(profile.countryCode.toUpperCase());
  if (profile.up) {
    if (typeof profile.latencyMs === "number") {
      parts.push(`${profile.latencyMs}ms`);
    } else {
      parts.push("Up");
    }
  } else {
    parts.push("Down");
  }
  if (profile.cooldown && profile.cooldown.remainingSec > 0) {
    const mins = Math.ceil(profile.cooldown.remainingSec / 60);
    parts.push(`Cooldown ${mins}m`);
  }
  return parts.join(" · ");
}

export function botVpnRowValue(
  status: BotVpnStatus | undefined,
  profiles: readonly VpnProfileInfo[],
): string | undefined {
  if (!status) return undefined;
  if (!status.vpnProfile) return "Direct";
  const matched = profiles.find((p) => p.id === status.vpnProfile);
  const name = matched?.name ?? status.vpnProfile;
  if (status.state === "blocked") return `${name} · Blocked`;
  if (status.state === "fallback") return `${name} · Fallback`;
  if (status.vpnLocked) return `${name} · Locked`;
  return name;
}

export function vpnTestOutcomeText(result: VpnTestResult): string {
  switch (result.outcome) {
    case "connected": {
      const details = [
        result.exitIp ?? "OK",
        result.exitCountry?.toUpperCase(),
        typeof result.latencyMs === "number" ? `${result.latencyMs}ms` : null,
      ].filter(Boolean);
      return `Connected (${details.join(" · ")})`;
    }
    case "no_handshake":
      return "No handshake — server did not respond.";
    case "no_internet":
      return "Connected, but no internet traffic got through.";
    case "not_private":
      return "Warning — traffic exited from the server IP.";
  }
}
