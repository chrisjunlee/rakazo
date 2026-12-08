import { abortableDelay, fallbackProfilesAfterSwitch, nextHealthyFallback } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  LeaseHeldError,
  LeaseLostError,
  readVpnFallbackProfiles,
  resolvePendingPromptsForComputer,
  runAsSystem,
  upsertPendingVpnSwitchPrompt,
  withLease,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import type { SupervisorVpnEnv, SupervisorVpnStatusResponse } from "../computer-vpn.js";
import {
  bridgeNameForHomeKey,
  fetchSupervisorVpnStatus,
  reconcileAllComputerVpns,
  setSupervisorHomeVpn,
  supervisorVpnCredentials,
} from "../computer-vpn.js";

const VPN_MONITOR_LEASE_KEY = "vpn:monitor";
const LEASE_TTL_MS = 30_000;
const LEASE_RETRY_MS = 15_000;
const SAFETY_SWEEP_MS = 60_000;
const STREAM_RECONNECT_MS = 5_000;
const EVENT_DEBOUNCE_MS = 250;

interface VpnMonitorDeps {
  prisma: PrismaClient;
  env: SupervisorVpnEnv;
  events: Pick<ThreadEvents, "publishSpaceChange">;
  setHomeVpn?: typeof setSupervisorHomeVpn;
}

function spaceStatusFingerprint(
  status: SupervisorVpnStatusResponse,
  spaceId: string,
  bridgeNames: readonly string[],
): string {
  const profiles = status.profiles
    .filter((p) => !p.owner || p.owner === spaceId)
    .map((p) => [p.id, p.up, p.exitIp ?? null, p.failReason ?? null]);
  const bridges = [...bridgeNames].sort().map((bridge) => {
    const b = status.bridges[bridge];
    return b
      ? [bridge, b.profile, b.locked, b.running, b.state, b.exitIp, b.exitCountry]
      : [bridge, null];
  });
  return JSON.stringify({
    supported: status.supported,
    killSwitch: Boolean(status.killSwitchAvailable),
    hostIp: status.hostIp,
    profiles,
    bridges,
  });
}

/**
 * Evaluates a fresh host VPN status snapshot across all Spaces:
 * - Auto-switches computers that opted into `vpnAutoFallback` and have a healthy configured fallback.
 * - Creates/updates persisted switch-permission prompts for computers that require permission (while keeping Kill Switch intact).
 * - Resolves open prompts when a primary tunnel recovers.
 * - Publishes `"vpn"` Space change signals whenever observable state changes so clients update live without polling.
 */
export async function evaluateVpnStatusSnapshot(
  deps: VpnMonitorDeps,
  status: SupervisorVpnStatusResponse,
  lastSpaceFingerprints: Map<string, string>,
): Promise<Set<string>> {
  const dirtySpaces = new Set<string>();
  if (!status.supported) return dirtySpaces;

  const applyHomeVpn = deps.setHomeVpn ?? setSupervisorHomeVpn;
  const computers = await runAsSystem("vpn.monitor.evaluate", () =>
    deps.prisma.computer.findMany({
      where: {
        OR: [
          { vpnProfile: { not: null } },
          { vpnLocked: true },
          { vpnSwitchPrompts: { some: { status: "pending" } } },
        ],
      },
      select: {
        id: true,
        spaceId: true,
        homeKey: true,
        state: true,
        vpnProfile: true,
        vpnLocked: true,
        vpnFallbackProfiles: true,
        vpnAutoFallback: true,
        bots: {
          where: { archivedAt: null },
          orderBy: { createdAt: "asc" },
          take: 1,
          select: { id: true },
        },
      },
    }),
  );

  const profileById = new Map(status.profiles.map((p) => [p.id, p]));
  const bridgesBySpace = new Map<string, string[]>();

  for (const computer of computers) {
    const bridge = bridgeNameForHomeKey(computer.homeKey);
    const list = bridgesBySpace.get(computer.spaceId) ?? [];
    list.push(bridge);
    bridgesBySpace.set(computer.spaceId, list);

    const bridgeState = status.bridges[bridge];
    const primaryId = computer.vpnProfile;

    if (!primaryId) {
      const closed = await runAsSystem("vpn.monitor.clear_prompts", () =>
        resolvePendingPromptsForComputer(deps.prisma, computer.id, "recovered"),
      );
      if (closed > 0) dirtySpaces.add(computer.spaceId);
      continue;
    }

    // Stopped or newly booting computers must not trigger failure prompts.
    if (
      !bridgeState?.running ||
      bridgeState.state === "stopped" ||
      bridgeState.state === "starting"
    ) {
      continue;
    }

    const primaryProfile = profileById.get(primaryId);
    const isBroken =
      bridgeState.state === "blocked" || bridgeState.state === "fallback" || !primaryProfile?.up;

    if (!isBroken && bridgeState.state === "vpn") {
      const recovered = await runAsSystem("vpn.monitor.recover_prompts", () =>
        resolvePendingPromptsForComputer(deps.prisma, computer.id, "recovered"),
      );
      if (recovered > 0) dirtySpaces.add(computer.spaceId);
      continue;
    }

    if (!isBroken) continue;

    const visibleProfiles = status.profiles.filter((p) => !p.owner || p.owner === computer.spaceId);
    const configuredFallbacks = readVpnFallbackProfiles(computer.id, computer.vpnFallbackProfiles);
    const selection = nextHealthyFallback(primaryId, configuredFallbacks, visibleProfiles);
    const botId = computer.bots[0]?.id ?? null;
    const failureReason = primaryProfile?.failReason ?? bridgeState.state;

    if (computer.vpnAutoFallback && selection?.isConfiguredFallback) {
      try {
        await applyHomeVpn(deps.env, computer.homeKey, {
          profile: selection.profileId,
          locked: computer.vpnLocked,
        });
        const nextFallbacks = fallbackProfilesAfterSwitch(
          primaryId,
          selection.profileId,
          configuredFallbacks,
        );
        await runAsSystem("vpn.monitor.auto_switch", async () => {
          await deps.prisma.computer.update({
            where: { id: computer.id },
            data: {
              vpnProfile: selection.profileId,
              vpnFallbackProfiles: nextFallbacks,
            },
          });
          await resolvePendingPromptsForComputer(deps.prisma, computer.id, "auto_switched", {
            resolvedProfile: selection.profileId,
          });
          await deps.prisma.vpnSwitchPrompt.create({
            data: {
              spaceId: computer.spaceId,
              computerId: computer.id,
              botId,
              failedProfile: primaryId,
              suggestedProfile: selection.profileId,
              status: "auto_switched",
              failureReason,
              resolvedProfile: selection.profileId,
              resolvedAt: new Date(),
            },
          });
        });
        dirtySpaces.add(computer.spaceId);
        getLogger().info("auto-switched computer VPN to healthy fallback", {
          computerId: computer.id,
          from: primaryId,
          to: selection.profileId,
        });
        continue;
      } catch (error) {
        getLogger().warn("auto-switch to fallback VPN failed; falling back to user prompt", {
          computerId: computer.id,
          from: primaryId,
          to: selection.profileId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Default behavior (permission required): keep Kill Switch active and ask the user.
    const { changed } = await runAsSystem("vpn.monitor.upsert_prompt", () =>
      upsertPendingVpnSwitchPrompt(deps.prisma, {
        spaceId: computer.spaceId,
        computerId: computer.id,
        botId,
        failedProfile: primaryId,
        suggestedProfile: selection?.profileId ?? null,
        failureReason,
      }),
    );
    if (changed) dirtySpaces.add(computer.spaceId);
  }

  for (const [spaceId, bridgeNames] of bridgesBySpace) {
    const nextFp = spaceStatusFingerprint(status, spaceId, bridgeNames);
    const prevFp = lastSpaceFingerprints.get(spaceId);
    lastSpaceFingerprints.set(spaceId, nextFp);
    if (prevFp !== undefined && prevFp !== nextFp) {
      dirtySpaces.add(spaceId);
    }
  }

  for (const spaceId of dirtySpaces) {
    await deps.events.publishSpaceChange?.(spaceId, "vpn");
  }
  return dirtySpaces;
}

async function readSupervisorEventStream(
  creds: { url: string; token: string },
  signal: AbortSignal,
  onEvent: () => void,
): Promise<void> {
  const res = await fetch(`${creds.url}/vpn/events`, {
    headers: { authorization: `Bearer ${creds.token}`, accept: "text/event-stream" },
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`Supervisor VPN event stream answered ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || signal.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const chunk = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const dataLine = chunk
          .split("\n")
          .find((line) => line.startsWith("data:"))
          ?.slice(5)
          .trim();
        if (dataLine) {
          try {
            const parsed = JSON.parse(dataLine) as { type?: string };
            if (parsed.type === "snapshot" || parsed.type === "change") {
              onEvent();
            }
          } catch {
            // Ignore malformed keep-alive frames.
          }
        }
        sep = buffer.indexOf("\n\n");
      }
    }
  } finally {
    await bestEffort("cancel VPN event stream reader", reader.cancel());
  }
}

export async function runMonitorLeader(deps: VpnMonitorDeps, signal: AbortSignal): Promise<void> {
  const creds = supervisorVpnCredentials(deps.env);
  if (!creds) return;
  const fingerprints = new Map<string, string>();
  let evaluateInFlight: Promise<boolean> | undefined;
  let streaming = false;
  let pendingTrigger = false;

  const triggerSweep = () => {
    if (signal.aborted) return;
    if (evaluateInFlight) {
      pendingTrigger = true;
      return evaluateInFlight;
    }
    evaluateInFlight = (async () => {
      let supported = false;
      do {
        pendingTrigger = false;
        try {
          const status = await fetchSupervisorVpnStatus(deps.env);
          supported = status.supported;
          if (!signal.aborted) {
            await evaluateVpnStatusSnapshot(deps, status, fingerprints);
          }
        } catch (error) {
          if (!signal.aborted) {
            getLogger().warn("vpn monitor sweep failed", { error: String(error) });
          }
        }
        if (pendingTrigger && !signal.aborted) {
          await abortableDelay(EVENT_DEBOUNCE_MS, signal);
        }
      } while (pendingTrigger && !signal.aborted);
      return supported;
    })().finally(() => {
      evaluateInFlight = undefined;
    });
    return evaluateInFlight;
  };

  // Check for missed updates while the event stream is open. The reconnect loop checks status otherwise.
  const safetyLoop = (async () => {
    while (!signal.aborted) {
      await abortableDelay(SAFETY_SWEEP_MS, signal);
      if (streaming) triggerSweep();
    }
  })();

  const streamLoop = (async () => {
    while (!signal.aborted) {
      const supported = await (evaluateInFlight ?? triggerSweep());
      if (signal.aborted) break;
      if (!supported) {
        await abortableDelay(SAFETY_SWEEP_MS, signal);
        continue;
      }
      try {
        streaming = true;
        await readSupervisorEventStream(creds, signal, triggerSweep);
      } catch (error) {
        if (signal.aborted) break;
        getLogger().debug("vpn event stream disconnected, reconnecting", { error: String(error) });
      } finally {
        streaming = false;
      }
      if (!signal.aborted) {
        await abortableDelay(STREAM_RECONNECT_MS, signal);
      }
    }
  })();

  await Promise.allSettled([safetyLoop, streamLoop, evaluateInFlight]);
}

/**
 * Starts initial VPN policy reconciliation and the leader-elected VPN health & fallback monitor.
 * Stops cleanly when `signal` aborts.
 */
export function startComputerVpnRuntime(deps: VpnMonitorDeps & { signal: AbortSignal }): void {
  const creds = supervisorVpnCredentials(deps.env);
  if (!creds) return;
  void reconcileAllComputerVpns(deps.prisma, deps.env);
  void (async () => {
    while (!deps.signal.aborted) {
      try {
        await withLease(
          deps.prisma,
          VPN_MONITOR_LEASE_KEY,
          { ttlMs: LEASE_TTL_MS, signal: deps.signal },
          async (lease) => {
            await runMonitorLeader(deps, lease.signal);
          },
        );
      } catch (error) {
        if (deps.signal.aborted) break;
        if (!(error instanceof LeaseHeldError || error instanceof LeaseLostError)) {
          getLogger().warn("vpn monitor loop error", { error: String(error) });
        }
      }
      if (!deps.signal.aborted) {
        await abortableDelay(LEASE_RETRY_MS, deps.signal);
      }
    }
  })();
}
