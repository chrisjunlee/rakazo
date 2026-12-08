import type {
  BotVpnStatus,
  ComputerVpnOverview,
  ResolveVpnSwitchPromptInput,
  SetComputerVpnInput,
} from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { toast } from "@rakazo/ui-web";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { countryNameFor, UNKNOWN_COUNTRY, vpnProfileLabel } from "../../components/vpn/vpn-labels";
import type { OpsecWarning } from "../../components/vpn/vpn-opsec";
import {
  dismissibleOpsecWarningIds,
  filterIgnoredOpsecWarnings,
  vpnOpsecWarnings,
} from "../../components/vpn/vpn-opsec";
import type { createSpaceRpc } from "../../lib/query/rpc";
import { vpnChanges } from "../../lib/query/space-changes";
import { useEventListener } from "../../lib/use-event-listener";
import { playVpnSound, primeVpnAudio } from "../../lib/vpn-sounds";

export interface ComputerVpnController {
  overview: ComputerVpnOverview | null;
  pendingBotId: string | null;
  resolvingPromptId?: string | null;
  refreshVpn: () => Promise<void>;
  setBotVpn: (input: SetComputerVpnInput) => Promise<BotVpnStatus | null>;
  /** Approves switching to a fallback VPN or declines and keeps the current state/Kill Switch. */
  resolveSwitchPrompt?: (input: ResolveVpnSwitchPromptInput) => Promise<ComputerVpnOverview | null>;
  /** Applies a fresh overview returned by a mutation such as one-click VPN setup. */
  applyOverview?: (next: ComputerVpnOverview) => void;
  /** Optional override for tests; production uses `rpc.computer.setupVpn()` via `useSave`. */
  setupVpn?: () => Promise<ComputerVpnOverview | undefined>;
  loadError?: string | null;
  /** Privacy problems in the live VPN state: shared addresses, leaks, mislabelled VPNs. */
  opsec?: OpsecWarning[];
  /** Dismisses a single non-leak privacy warning across sessions. */
  dismissOpsecWarning?: (warningId: string) => void;
  /** Dismisses all non-leak privacy warnings (or the specified warning IDs) across sessions. */
  dismissAllOpsecWarnings?: (warningIds?: readonly string[]) => void;
  /** Opens Settings › VPN, where WireGuard files are uploaded and tested. */
  openVpnSettings?: () => void;
}

function activeTabOnline(): boolean {
  return document.visibilityState !== "hidden" && navigator.onLine !== false;
}

function vpnToastId(botId: string): string {
  return `vpn-down-${botId}`;
}

/** Privacy warnings already shown this browser session, so a reload does not repeat them. */
const OPSEC_SEEN_KEY = "rakazo.opsecSeen";
/** Privacy warnings the user explicitly dismissed across sessions. */
const OPSEC_IGNORED_KEY = "rakazo.opsecIgnored";

function opsecSeen(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(OPSEC_SEEN_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function readIgnoredOpsec(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(OPSEC_IGNORED_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? new Set(parsed.filter((entry): entry is string => typeof entry === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function writeIgnoredOpsec(ignored: ReadonlySet<string>): void {
  try {
    localStorage.setItem(OPSEC_IGNORED_KEY, JSON.stringify([...ignored].slice(-500)));
  } catch {
    // Private mode or full storage: keep dismissing in memory for this session.
  }
}

/** Toasts each new shared-address or wrong-country warning once; outages have their own toast. */
function toastNewOpsecWarnings(
  warnings: OpsecWarning[],
  openBot?: (botId: string) => void,
  onDismiss?: (warningId: string) => void,
): void {
  const seen = opsecSeen();
  let changed = false;
  for (const warning of warnings) {
    if (warning.kind !== "shared-ip" && warning.kind !== "wrong-country") continue;
    if (seen.has(warning.id)) continue;
    seen.add(warning.id);
    changed = true;
    const botId = warning.botIds[0];
    toast.warning(warning.message, {
      id: `opsec-${warning.id}`,
      duration: 15_000,
      action: openBot && botId ? { label: "Change VPN", onClick: () => openBot(botId) } : undefined,
      cancel: onDismiss ? { label: "Dismiss", onClick: () => onDismiss(warning.id) } : undefined,
    });
  }
  if (!changed) return;
  try {
    sessionStorage.setItem(OPSEC_SEEN_KEY, JSON.stringify([...seen].slice(-200)));
  } catch {
    // Private mode: the toast may show again next load.
  }
}

export function vpnOutageLabel(status: BotVpnStatus, overview: ComputerVpnOverview): string | null {
  if (!status.vpnProfile) return null;
  const profile = overview.profiles.find((entry) => entry.id === status.vpnProfile);
  if (!profile) return status.vpnProfile;
  const country =
    profile.countryCode === UNKNOWN_COUNTRY ? profile.name : countryNameFor(profile.countryCode);
  return profile.serverLabel && profile.serverLabel !== country
    ? `${country} (${profile.serverLabel})`
    : country;
}

export function isBotVpnBroken(status: BotVpnStatus | undefined): boolean {
  return (
    Boolean(status?.vpnProfile || status?.vpnLocked) &&
    (status?.state === "blocked" || status?.state === "fallback")
  );
}

/**
 * Tracks live per-computer VPN state, exit IPs, and fallback switch prompts.
 * Updates reactively from server `"vpn"` Space signals and on tab focus/reconnect (no 15s polling).
 */
export function useComputerVpn({
  rpc,
  spaceId,
  refreshBots,
  openVpnSettings,
  botNames,
  onOpenBotVpn,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  spaceId: string | undefined;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  openVpnSettings?: () => void;
  botNames?: ReadonlyMap<string, string>;
  onOpenBotVpn?: (botId: string) => void;
}): ComputerVpnController {
  const [overview, setOverview] = useState<ComputerVpnOverview | null>(null);
  const overviewRef = useRef<ComputerVpnOverview | null>(null);
  overviewRef.current = overview;
  const [pendingBotId, setPendingBotId] = useState<string | null>(null);
  const [resolvingPromptId, setResolvingPromptId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ignoredOpsec, setIgnoredOpsec] = useState<Set<string>>(readIgnoredOpsec);
  const ignoredOpsecRef = useRef(ignoredOpsec);
  ignoredOpsecRef.current = ignoredOpsec;
  // Counts requests, so an answer arriving after a newer request (or a space change) is dropped.
  const latestRequest = useRef(0);
  const previousStates = useRef(new Map<string, BotVpnStatus["state"]>());
  const alertedOutages = useRef(new Map<string, string>());
  const hasLoaded = useRef(false);

  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const botNamesRef = useRef(botNames);
  botNamesRef.current = botNames;
  const onOpenBotVpnRef = useRef(onOpenBotVpn);
  onOpenBotVpnRef.current = onOpenBotVpn;
  const openSettings = useRef(openVpnSettings);
  openSettings.current = openVpnSettings;

  const dismissTrackedToasts = useCallback(() => {
    for (const botId of alertedOutages.current.keys()) {
      toast.dismiss(vpnToastId(botId));
    }
    alertedOutages.current.clear();
    previousStates.current.clear();
    hasLoaded.current = false;
  }, []);

  const notifyOutages = useCallback((next: ComputerVpnOverview) => {
    if (!next.supported) return;
    const seen = new Set<string>();
    const promptsByComputer = new Map(
      (next.pendingPrompts ?? []).map((prompt) => [prompt.computerId, prompt]),
    );
    let playedSound = false;
    for (const [botId, status] of Object.entries(next.bots)) {
      seen.add(botId);
      const prevState = previousStates.current.get(botId);
      previousStates.current.set(botId, status.state);
      if (!isBotVpnBroken(status)) {
        if (alertedOutages.current.delete(botId)) {
          toast.dismiss(vpnToastId(botId));
        }
        continue;
      }
      const prompt = promptsByComputer.get(status.computerId);
      const outageKey = `${status.state}:${status.vpnProfile ?? ""}:${prompt?.id ?? ""}`;
      if (alertedOutages.current.get(botId) === outageKey) continue;
      alertedOutages.current.set(botId, outageKey);

      if (hasLoaded.current && prevState && prevState !== "blocked" && prevState !== "fallback") {
        if (!playedSound) {
          playVpnSound("error");
          playedSound = true;
        }
      }
      const botName = botNamesRef.current?.get(botId) ?? "Bot";
      const label = vpnOutageLabel(status, next);
      const where = label ? ` (${label})` : "";
      const suggested = prompt?.suggestedProfile
        ? next.profiles.find((p) => p.id === prompt.suggestedProfile)
        : undefined;
      const message =
        suggested && status.state === "blocked"
          ? `${botName}'s VPN${where} stopped working. Switch to ${vpnProfileLabel(suggested)}?`
          : status.state === "blocked"
            ? `${botName}'s VPN${where} stopped working. Internet is blocked by Kill Switch.`
            : `${botName}'s VPN${where} dropped. Traffic fell back to direct connection.`;
      const action = onOpenBotVpnRef.current
        ? {
            label: suggested ? "Review switch" : "Fix VPN",
            onClick: () => onOpenBotVpnRef.current?.(botId),
          }
        : openSettings.current
          ? { label: "VPN settings", onClick: () => openSettings.current?.() }
          : undefined;
      const notify = status.state === "blocked" ? toast.error : toast.warning;
      notify(message, {
        id: vpnToastId(botId),
        duration: 10_000,
        action,
      });
    }
    for (const botId of [...alertedOutages.current.keys()]) {
      if (!seen.has(botId)) {
        alertedOutages.current.delete(botId);
        previousStates.current.delete(botId);
        toast.dismiss(vpnToastId(botId));
      }
    }
    hasLoaded.current = true;
  }, []);

  const dismissAllOpsecWarnings = useCallback((warningIds?: readonly string[]) => {
    const ids =
      warningIds ??
      dismissibleOpsecWarningIds(
        vpnOpsecWarnings(
          overviewRef.current,
          (botId) => botNamesRef.current?.get(botId) ?? "A bot",
        ),
      );
    if (ids.length === 0) return;
    setIgnoredOpsec((current) => {
      let next: Set<string> | null = null;
      for (const id of ids) {
        if (current.has(id)) continue;
        next ??= new Set(current);
        next.add(id);
      }
      if (!next) return current;
      ignoredOpsecRef.current = next;
      writeIgnoredOpsec(next);
      return next;
    });
    for (const id of ids) {
      toast.dismiss(`opsec-${id}`);
    }
  }, []);

  const dismissOpsecWarning = useCallback(
    (warningId: string) => {
      dismissAllOpsecWarnings([warningId]);
    },
    [dismissAllOpsecWarnings],
  );

  const commitOverview = useCallback(
    (next: ComputerVpnOverview) => {
      setLoadError(null);
      notifyOutages(next);
      toastNewOpsecWarnings(
        filterIgnoredOpsecWarnings(
          vpnOpsecWarnings(next, (botId) => botNamesRef.current?.get(botId) ?? "A bot"),
          ignoredOpsecRef.current,
        ),
        onOpenBotVpnRef.current,
        dismissOpsecWarning,
      );
      setOverview((current) =>
        current && JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    },
    [dismissOpsecWarning, notifyOutages],
  );

  const refreshVpn = useCallback(async () => {
    if (!spaceId) return;
    const request = ++latestRequest.current;
    try {
      const next = await rpcRef.current.computer.vpnState();
      if (request !== latestRequest.current) return;
      commitOverview(next);
    } catch (error) {
      if (request === latestRequest.current && !overviewRef.current) {
        setLoadError(
          error instanceof Error ? error.message : "Could not check the server's VPN status.",
        );
      }
      // Transient status fetch failure should not break the shell.
    }
  }, [commitOverview, spaceId]);

  // Another space's computers must not show while this one loads (or if it never answers).
  useEffect(() => {
    latestRequest.current += 1;
    dismissTrackedToasts();
    setOverview(null);
    setLoadError(null);
  }, [spaceId, dismissTrackedToasts]);

  useEffect(() => {
    if (spaceId && activeTabOnline()) void refreshVpn();
  }, [spaceId, refreshVpn]);

  useEffect(() => dismissTrackedToasts, [dismissTrackedToasts]);

  // Realtime updates from the server's VPN monitor and mutations, plus focus/reconnect catch-up.
  const handleWakeRefresh = useCallback(() => {
    if (spaceId && activeTabOnline()) void refreshVpn();
  }, [spaceId, refreshVpn]);
  useEventListener(vpnChanges, "change", handleWakeRefresh);
  useEventListener(document, "visibilitychange", handleWakeRefresh);
  useEventListener(window, "online", handleWakeRefresh);

  const setBotVpn = useCallback(
    async (input: SetComputerVpnInput): Promise<BotVpnStatus | null> => {
      primeVpnAudio();
      const previous = overviewRef.current?.bots[input.botId];
      setPendingBotId(input.botId);
      try {
        const updated = await rpcRef.current.computer.setVpn(input);
        if (input.profile === null) {
          playVpnSound("vpn-off");
        } else if (
          previous &&
          previous.vpnProfile === input.profile &&
          previous.vpnLocked !== input.locked
        ) {
          playVpnSound(input.locked ? "lock-on" : "lock-off");
        } else {
          playVpnSound("vpn-on");
        }
        if (input.switchToDedicated) {
          await bestEffort("refresh bots after a VPN change", refreshBots());
        }
        await refreshVpn();
        return updated;
      } catch (error) {
        playVpnSound("error");
        const message = error instanceof Error ? error.message : "Failed to update VPN settings";
        toast.error(message);
        return null;
      } finally {
        setPendingBotId((current) => (current === input.botId ? null : current));
      }
    },
    [refreshBots, refreshVpn],
  );

  const resolveSwitchPrompt = useCallback(
    async (input: ResolveVpnSwitchPromptInput): Promise<ComputerVpnOverview | null> => {
      primeVpnAudio();
      setResolvingPromptId(input.promptId);
      try {
        const next = await rpcRef.current.computer.resolveVpnSwitchPrompt(input);
        latestRequest.current += 1;
        commitOverview(next);
        if (input.action === "switch") {
          playVpnSound("vpn-on");
        } else {
          playVpnSound("lock-on");
        }
        return next;
      } catch (error) {
        playVpnSound("error");
        const message =
          error instanceof Error ? error.message : "Could not update the fallback VPN";
        toast.error(message);
        return null;
      } finally {
        setResolvingPromptId((current) => (current === input.promptId ? null : current));
      }
    },
    [commitOverview],
  );

  const applyOverview = useCallback(
    (next: ComputerVpnOverview) => {
      // Advance request counter so an older in-flight vpnState() response cannot overwrite this.
      latestRequest.current += 1;
      commitOverview(next);
    },
    [commitOverview],
  );

  const openVpnSettingsStable = useCallback(() => openSettings.current?.(), []);
  const opsec = useMemo(
    () =>
      filterIgnoredOpsecWarnings(
        vpnOpsecWarnings(overview, (botId) => botNames?.get(botId) ?? "A bot"),
        ignoredOpsec,
      ),
    [overview, botNames, ignoredOpsec],
  );
  return useMemo(
    () => ({
      overview,
      pendingBotId,
      resolvingPromptId,
      refreshVpn,
      setBotVpn,
      resolveSwitchPrompt,
      applyOverview,
      loadError,
      opsec,
      dismissOpsecWarning,
      dismissAllOpsecWarnings,
      openVpnSettings: openVpnSettingsStable,
    }),
    [
      overview,
      pendingBotId,
      resolvingPromptId,
      refreshVpn,
      setBotVpn,
      resolveSwitchPrompt,
      applyOverview,
      loadError,
      opsec,
      dismissOpsecWarning,
      dismissAllOpsecWarnings,
      openVpnSettingsStable,
    ],
  );
}
