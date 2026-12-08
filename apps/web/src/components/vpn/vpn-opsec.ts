import type { BotVpnStatus, ComputerVpnOverview } from "@rakazo/contracts";
import { countryNameFor, UNKNOWN_COUNTRY } from "./vpn-labels";

export type OpsecWarning = {
  /** Stable while the problem lasts, so a toast for it shows once. */
  id: string;
  kind: "shared-ip" | "leak" | "no-vpn" | "wrong-country";
  tone: "error" | "warning";
  botIds: string[];
  message: string;
};

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function isOnline(status: BotVpnStatus): boolean {
  return status.state !== "stopped" && status.state !== "blocked";
}

/** Where a bot's traffic comes out, or what it would share an address through. */
function egressKey(status: BotVpnStatus, hostIp: string | null): string | null {
  if (status.exitIp) return `ip:${status.exitIp}`;
  if (status.state === "vpn" && status.vpnProfile) return `vpn:${status.vpnProfile}`;
  if ((status.state === "direct" || status.state === "fallback") && hostIp) return `ip:${hostIp}`;
  return null;
}

export function vpnOpsecWarnings(
  overview: ComputerVpnOverview | null,
  botName: (botId: string) => string,
): OpsecWarning[] {
  if (!overview?.supported) return [];
  const warnings: OpsecWarning[] = [];
  const online = Object.values(overview.bots).filter(isOnline);
  // A team computer serves several bots from one machine: they count once.
  const byComputer = new Map<string, BotVpnStatus[]>();
  for (const status of online) {
    const list = byComputer.get(status.computerId) ?? [];
    list.push(status);
    byComputer.set(status.computerId, list);
  }

  const byEgress = new Map<string, BotVpnStatus[][]>();
  for (const group of byComputer.values()) {
    const first = group[0];
    if (!first) continue;
    const key = egressKey(first, overview.hostIp);
    if (!key) continue;
    byEgress.set(key, [...(byEgress.get(key) ?? []), group]);
  }
  for (const [key, computers] of byEgress) {
    if (computers.length < 2) continue;
    const bots = computers.flat();
    const names = bots.map((status) => botName(status.botId));
    const count = computers.length === 2 ? "These two bots are" : `These ${bots.length} bots are`;
    warnings.push({
      id: `shared-ip:${key}:${bots
        .map((status) => status.botId)
        .sort()
        .join(",")}`,
      kind: "shared-ip",
      tone: "warning",
      botIds: bots.map((status) => status.botId),
      message: `Warning: ${count} sharing the same IP address: ${listNames(names)}.`,
    });
  }

  const usesVpn = online.some((status) => status.vpnProfile);
  for (const status of online) {
    const name = botName(status.botId);
    const exitsFromHost = Boolean(status.exitIp) && status.exitIp === overview.hostIp;
    if (status.state === "fallback" || (status.vpnProfile && exitsFromHost)) {
      warnings.push({
        id: `leak:${status.botId}`,
        kind: "leak",
        tone: "error",
        botIds: [status.botId],
        message: `${name}'s VPN is down, so it is online from the server's own IP. Lock it to its VPN to stop this.`,
      });
      continue;
    }
    if (status.state === "direct" && usesVpn) {
      warnings.push({
        id: `no-vpn:${status.botId}`,
        kind: "no-vpn",
        tone: "warning",
        botIds: [status.botId],
        message: `${name} has no VPN: sites see the server's own IP.`,
      });
      continue;
    }
    const profile = overview.profiles.find((entry) => entry.id === status.vpnProfile);
    if (
      status.state === "vpn" &&
      profile &&
      profile.countryCode !== UNKNOWN_COUNTRY &&
      status.exitCountry &&
      status.exitCountry.toUpperCase() !== profile.countryCode.toUpperCase()
    ) {
      warnings.push({
        id: `wrong-country:${status.botId}:${status.exitCountry}`,
        kind: "wrong-country",
        tone: "warning",
        botIds: [status.botId],
        message: `${name}'s VPN is labelled ${countryNameFor(profile.countryCode)} but comes out in ${countryNameFor(status.exitCountry)}.`,
      });
    }
  }
  return warnings;
}

/** Whether a privacy warning can be dismissed by the user (live IP leaks stay non-dismissible). */
export function isOpsecWarningIgnorable(warning: OpsecWarning): boolean {
  return warning.kind !== "leak";
}

/** Filters out warnings the user has already dismissed. */
export function filterIgnoredOpsecWarnings(
  warnings: OpsecWarning[],
  ignoredIds: ReadonlySet<string>,
): OpsecWarning[] {
  if (ignoredIds.size === 0) return warnings;
  return warnings.filter(
    (warning) => !isOpsecWarningIgnorable(warning) || !ignoredIds.has(warning.id),
  );
}

/** Returns the IDs of all warnings in a list that can be dismissed. */
export function dismissibleOpsecWarningIds(warnings: readonly OpsecWarning[]): string[] {
  return warnings.filter(isOpsecWarningIgnorable).map((warning) => warning.id);
}

/** The VPNs whose last seen exit address is the same, which makes them one identity. */
export function duplicateProfileIps(overview: ComputerVpnOverview | null): Set<string> {
  const seen = new Map<string, number>();
  for (const profile of overview?.profiles ?? []) {
    if (profile.exitIp) seen.set(profile.exitIp, (seen.get(profile.exitIp) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, count]) => count > 1).map(([ip]) => ip));
}
