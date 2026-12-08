import { getLogger } from "@rakazo/logging";
import { computerDns, computerEgressSetting, docker, screenNetworkMode } from "./context.js";
import {
  computerEgressMode,
  getComputerEgressMode,
  getEgressCheckState,
  recheckComputerEgress,
} from "./egress.js";
import { EgressNotEnforced } from "./egress-probe.js";
import { hasPublicIpv4Dns } from "./vpn-boot.js";
import { fetchHostVpnStatus, vpnSocketPath } from "./vpn-manager.js";

export function resolveDefaultVpnImage(env: NodeJS.ProcessEnv = process.env): string {
  const image = env.RAKAZO_VPN_IMAGE?.trim();
  if (!image) return "rakazo-vpn:local";
  // Preserve explicit tag or digest (e.g. ghcr.io/chrisjunlee/rakazo/vpn:latest or @sha256:...).
  const lastSlash = image.lastIndexOf("/");
  if (image.includes("@") || image.indexOf(":", lastSlash + 1) !== -1) {
    return image;
  }
  return `${image}:${env.RAKAZO_VPN_IMAGE_TAG?.trim() || "local"}`;
}

export const DEFAULT_VPN_IMAGE = resolveDefaultVpnImage();
export const DEFAULT_VPN_DNS = ["1.1.1.1", "1.0.0.1"];

const SYNC_RETRY_COOLDOWN_MS = 60_000;

export interface VpnSetupDiagnostics {
  dockerComputers: boolean;
  supervisorReachable: boolean;
  restrictedEgress: boolean;
  dnsConfigured: boolean;
  vpnManagerRunning: boolean;
  canAutoInstall: boolean;
  reason: string | null;
}

interface DockerHostCompatibility {
  supported: boolean;
  reason: string | null;
}

let cachedHostCompat: DockerHostCompatibility | undefined;
let startupVpnProbe: Promise<void> | undefined;
let lastSyncFailureAt = 0;
let lastSocketPresent = false;

async function checkDockerHostCompatibility(): Promise<DockerHostCompatibility> {
  if (cachedHostCompat) return cachedHostCompat;
  try {
    const info = (await docker.info()) as {
      OSType?: string;
      OperatingSystem?: string;
      SecurityOptions?: string[];
    };
    const osType = (info.OSType ?? "").toLowerCase();
    const osName = info.OperatingSystem ?? "";
    const security = info.SecurityOptions ?? [];
    if (osType && osType !== "linux") {
      cachedHostCompat = {
        supported: false,
        reason: "Per-bot VPNs require a Linux Docker host.",
      };
      return cachedHostCompat;
    }
    if (osName.includes("Docker Desktop")) {
      cachedHostCompat = {
        supported: false,
        reason:
          "Docker Desktop runs containers inside a VM and cannot enforce host WireGuard rules.",
      };
      return cachedHostCompat;
    }
    if (security.some((entry) => entry.toLowerCase().includes("rootless"))) {
      cachedHostCompat = {
        supported: false,
        reason: "Rootless Docker cannot manage host WireGuard interfaces or firewall chains.",
      };
      return cachedHostCompat;
    }
    cachedHostCompat = { supported: true, reason: null };
    return cachedHostCompat;
  } catch {
    return {
      supported: false,
      reason: "Could not inspect the Docker daemon to verify host VPN support.",
    };
  }
}

function missingPrereqReason(diag: {
  restrictedEgress: boolean;
  dnsConfigured: boolean;
  vpnManagerRunning: boolean;
}): string | null {
  const missing: string[] = [];
  if (!diag.restrictedEgress) {
    missing.push("run `sudo bash infra/compose/restrict-computer-egress.sh` on the host");
  }
  if (!diag.dnsConfigured) {
    missing.push("set `SANDBOX_COMPUTER_DNS=1.1.1.1,1.0.0.1` in `.env`");
  }
  if (!diag.vpnManagerRunning) {
    missing.push("start the Compose `vpn` service (`docker compose --profile vpn up -d vpn`)");
  }
  if (missing.length === 0) return null;
  return `Host VPN prerequisites missing: ${missing.join("; ")}.`;
}

export async function getVpnSetupDiagnostics(): Promise<VpnSetupDiagnostics> {
  const host = await checkDockerHostCompatibility();
  const restrictedEgress = computerEgressMode === "restricted";
  const dnsConfigured = hasPublicIpv4Dns(computerDns);
  const vpnManagerRunning = Boolean(vpnSocketPath());

  let reason = host.reason;
  if (host.supported && screenNetworkMode === "internal") {
    reason = "Bot computers use a shared internal network (`SANDBOX_SCREEN_NETWORK=internal`).";
  } else if (!reason) {
    reason = missingPrereqReason({ restrictedEgress, dnsConfigured, vpnManagerRunning });
  }

  return {
    dockerComputers: true,
    supervisorReachable: true,
    restrictedEgress,
    dnsConfigured,
    vpnManagerRunning,
    // Privileged runtime container spawning is intentionally disabled; deploy via Compose `--profile vpn`.
    canAutoInstall: false,
    reason,
  };
}

/**
 * If the VPN manager socket is already present at supervisor startup while
 * `SANDBOX_COMPUTER_EGRESS=auto`, verify the host egress rules immediately so
 * restricted mode is ready before the first locked computer starts.
 * Never mutates `computerDns` in memory: `SANDBOX_COMPUTER_DNS` must be persisted in `.env`.
 */
export async function syncActiveVpnRuntime(): Promise<void> {
  const socketPresent = Boolean(vpnSocketPath());
  if (!socketPresent) {
    lastSocketPresent = false;
    return;
  }
  if (!lastSocketPresent) {
    lastSocketPresent = true;
    lastSyncFailureAt = 0;
  }
  if (screenNetworkMode === "internal" || computerEgressSetting === "open") return;
  if (!hasPublicIpv4Dns(computerDns)) {
    getLogger().warn(
      "VPN manager is active without a public IPv4 SANDBOX_COMPUTER_DNS server; Kill Switch requires persisted SANDBOX_COMPUTER_DNS (e.g. 1.1.1.1,1.0.0.1)",
    );
  }
  if (getEgressCheckState() !== "pending") return;
  if (lastSyncFailureAt > 0 && Date.now() - lastSyncFailureAt < SYNC_RETRY_COOLDOWN_MS) {
    return;
  }
  startupVpnProbe ??= (async () => {
    try {
      const verdict = await recheckComputerEgress(computerDns);
      lastSyncFailureAt = verdict === "verified" ? 0 : Date.now();
    } catch (error) {
      lastSyncFailureAt = Date.now();
      if (!(error instanceof EgressNotEnforced)) {
        getLogger().warn("active VPN egress check failed", { error: String(error) });
      }
    }
  })().finally(() => {
    startupVpnProbe = undefined;
  });
  await startupVpnProbe;
}

/**
 * Verifies that all host VPN prerequisites (Linux Docker Engine, host egress rules,
 * persisted public IPv4 SANDBOX_COMPUTER_DNS, and Compose `vpn` manager socket) are active.
 * Refuses to spawn privileged containers at runtime; operators must configure Compose `--profile vpn`.
 */
export async function setupHostVpn(): Promise<void> {
  const host = await checkDockerHostCompatibility();
  if (!host.supported) {
    throw new Error(host.reason ?? "Host VPN is not supported on this Docker host.");
  }
  if (screenNetworkMode === "internal") {
    throw new Error(
      "Bot computers use a shared internal network (`SANDBOX_SCREEN_NETWORK=internal`); per-bot VPNs require isolated bridges.",
    );
  }
  if (computerEgressSetting === "open") {
    throw new Error(
      "Host VPN requires `SANDBOX_COMPUTER_EGRESS=restricted` (or `auto` with host rules installed).",
    );
  }
  if (getComputerEgressMode() !== "restricted") {
    await recheckComputerEgress(computerDns).catch((error) => {
      if (error instanceof EgressNotEnforced) {
        throw new Error(error.message);
      }
      throw error;
    });
    if (getComputerEgressMode() !== "restricted") {
      throw new Error(
        "Host firewall rules are not active. Run `sudo bash infra/compose/restrict-computer-egress.sh` on the host.",
      );
    }
  }
  if (!hasPublicIpv4Dns(computerDns)) {
    throw new Error(
      "Persisted public IPv4 `SANDBOX_COMPUTER_DNS` (e.g. `1.1.1.1,1.0.0.1`) is required in `.env` before enabling VPNs.",
    );
  }
  if (!vpnSocketPath()) {
    throw new Error(
      "Host VPN manager is not running. Start it with `docker compose --profile vpn up -d vpn`.",
    );
  }
  const status = await fetchHostVpnStatus();
  if (!status.supported) {
    throw new Error("Host VPN manager socket did not respond as ready.");
  }
}
