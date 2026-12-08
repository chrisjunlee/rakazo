import { isIPv4 } from "node:net";
import { bestEffort } from "@rakazo/logging";
import type Docker from "dockerode";
import { computerControlEndpoint, controlEnsureGeo } from "./computer-control.js";
import { computerBridgeNameFor, containerNameFor } from "./computer-spec.js";
import { computerDns, docker } from "./context.js";
import { computerEgressMode } from "./egress.js";
import type { VpnGeoInput } from "./vpn-geo.js";
import { syncContainerGeoProfile } from "./vpn-geo.js";
import type { HostVpnStatusResponse } from "./vpn-manager.js";
import { fetchHostVpnStatus, isVpnRequired, vpnSocketPath } from "./vpn-manager.js";

/** Returns true if a container's Sysctls match the desired IPv6 disable policy. */
export function computerIpv6SysctlsMatch(
  sysctls: Record<string, string> | null | undefined,
  disableIpv6: boolean,
): boolean {
  const current = sysctls ?? {};
  if (!disableIpv6) {
    return (
      current["net.ipv6.conf.all.disable_ipv6"] !== "1" &&
      current["net.ipv6.conf.default.disable_ipv6"] !== "1"
    );
  }
  return (
    current["net.ipv6.conf.all.disable_ipv6"] === "1" &&
    current["net.ipv6.conf.default.disable_ipv6"] === "1"
  );
}

/** Returns true if `ip` is a public IPv4 address (not RFC1918, CGNAT, loopback, link-local, multicast, or reserved). */
export function isPublicIpv4DnsServer(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a >= 224) return false;
  return true;
}

/**
 * Docker forwards container DNS queries to at most the first 3 servers in `HostConfig.Dns`,
 * and `restrict-computer-egress.sh` blocks all non-public IPv4 ranges and IPv6.
 * Require at least one public IPv4 server in the first 3 entries of `SANDBOX_COMPUTER_DNS`.
 */
export function hasPublicIpv4Dns(servers: readonly string[] | undefined): boolean {
  if (!servers || servers.length === 0) return false;
  return servers.slice(0, 3).some((server) => isPublicIpv4DnsServer(server));
}

function geoInputFromStatus(status: HostVpnStatusResponse, homeKey: string): VpnGeoInput | null {
  const bridge = computerBridgeNameFor(homeKey);
  const bridgeState = status.bridges[bridge];
  if (!bridgeState?.profile) return null;
  const prof = status.profiles.find((p) => p.id === bridgeState.profile);
  const countryCode =
    (bridgeState.exitCountry && bridgeState.exitCountry !== "UN"
      ? bridgeState.exitCountry
      : prof?.countryCode) ?? null;
  return {
    countryCode,
    serverLabel: prof?.serverLabel ?? null,
    profileName: prof?.name ?? prof?.id ?? null,
    exitIp: bridgeState.exitIp ?? prof?.exitIp ?? null,
  };
}

/**
 * Pre-start kill-switch verification when booting a VPN-locked bot computer.
 * Refuses to start a VPN-locked container unless restricted egress and public IPv4
 * SANDBOX_COMPUTER_DNS are active, preventing boot-race and DNS leaks.
 * Also fails closed when `RAKAZO_VPN_REQUIRED=true` or `.vpn-active` is present while
 * the VPN manager socket is absent (e.g. host reboot / manager restart race).
 */
export async function verifyBotVpnBeforeStart(botId: string): Promise<VpnGeoInput | null> {
  const socketPath = vpnSocketPath();
  if (!socketPath) {
    if (isVpnRequired()) {
      throw new Error(
        `Refusing to start computer ${botId}: VPN is required (RAKAZO_VPN_REQUIRED or active lock marker) but host VPN manager socket is absent`,
      );
    }
    return null;
  }
  let status: HostVpnStatusResponse;
  try {
    status = await fetchHostVpnStatus();
  } catch (error) {
    // Fail closed when the host VPN socket is configured: never start a potentially VPN-locked
    // computer unchecked while the VPN manager is unreachable or restarting.
    throw new Error(
      `Refusing to start computer ${botId}: host VPN manager is unreachable (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (!status.supported) return null;
  const bridge = computerBridgeNameFor(botId);
  const bridgeState = status.bridges[bridge];
  if (!bridgeState) return null;
  if (bridgeState.locked) {
    if (computerEgressMode !== "restricted") {
      throw new Error(
        `Refusing to start VPN-locked computer ${botId}: restricted computer egress is not active`,
      );
    }
    if (!hasPublicIpv4Dns(computerDns)) {
      throw new Error(
        `Refusing to start VPN-locked computer ${botId}: SANDBOX_COMPUTER_DNS must include a public IPv4 resolver (e.g. 1.1.1.1,1.0.0.1)`,
      );
    }
  }
  return geoInputFromStatus(status, botId);
}

/**
 * Push or clear `/tmp/rakazo/geo-profile.json` inside a running container right after
 * start/resume or VPN policy reconcile, and notify its persistent CDP daemon if running.
 */
export async function syncBotContainerGeo(
  container: Docker.Container,
  geoInput: VpnGeoInput | null,
  info?: Docker.ContainerInspectInfo,
): Promise<void> {
  await syncContainerGeoProfile(container, geoInput);
  if (info) {
    const endpoint = computerControlEndpoint(info);
    if (endpoint) {
      await controlEnsureGeo(endpoint);
    }
  }
}

export async function syncBotVpnGeoOnBoot(
  botId: string,
  container: Docker.Container,
  preResolvedGeo: VpnGeoInput | null,
): Promise<void> {
  if (!vpnSocketPath() && !preResolvedGeo) return;
  let geo = preResolvedGeo;
  if (!geo && vpnSocketPath()) {
    try {
      const status = await fetchHostVpnStatus();
      if (status.supported) geo = geoInputFromStatus(status, botId);
    } catch {
      return;
    }
  }
  const info = await bestEffort("inspect container before syncing geo", container.inspect());
  await bestEffort("sync container geo profile on boot", syncBotContainerGeo(container, geo, info));
}

export async function syncRunningContainersGeoFromStatus(
  homeKeys: readonly string[],
  status: HostVpnStatusResponse,
): Promise<void> {
  await Promise.all(
    homeKeys.map(async (homeKey) => {
      const name = containerNameFor(homeKey);
      try {
        const container = docker.getContainer(name);
        const info = await container.inspect();
        if (!info.State?.Running) return;
        const geo = geoInputFromStatus(status, homeKey);
        await syncBotContainerGeo(container, geo, info);
      } catch {
        // Container may be stopped or not yet created; next boot will sync geo profile.
      }
    }),
  );
}
