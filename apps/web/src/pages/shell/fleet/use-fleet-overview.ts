import { useNow } from "@rakazo/chat-ui/hooks";
import type { Bot } from "@rakazo/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageVisible } from "../../../lib/use-page-visible";
import type { ComputerVpnController } from "../use-computer-vpn";
import { isBotVpnBroken, vpnOutageLabel } from "../use-computer-vpn";
import type { FleetBotSummary, FleetOverview } from "./fleet-api";
import { fetchFleetOverview } from "./fleet-api";

const POLL_INTERVAL_MS = 5_000;

function deriveFallbackOverview(
  bots: readonly Bot[],
  vpn: ComputerVpnController | undefined,
): FleetOverview {
  const summaries: FleetBotSummary[] = bots
    .filter((bot) => !bot.archivedAt)
    .map((bot) => {
      const botVpn = vpn?.overview?.supported ? vpn.overview.bots[bot.id] : undefined;
      const vpnProfile =
        botVpn?.vpnProfile && vpn?.overview?.supported
          ? vpn.overview.profiles.find((profile) => profile.id === botVpn.vpnProfile)
          : undefined;
      const vpnBroken = Boolean(botVpn && isBotVpnBroken(botVpn));
      const vpnAlert =
        vpnBroken && botVpn && vpn?.overview ? vpnOutageLabel(botVpn, vpn.overview) : null;
      const raw = bot.status ?? bot.threadStatus ?? "idle";
      const working = raw === "running" || raw === "queued" || raw === "working";
      const needsYou = raw === "waiting_input";
      const status = needsYou
        ? "needs_you"
        : vpnBroken
          ? "vpn_alert"
          : working
            ? "working"
            : raw === "error"
              ? "error"
              : "idle";
      return {
        botId: bot.id,
        name: bot.name,
        spaceId: bot.spaceId,
        color: bot.color,
        status,
        rawStatus: raw,
        activeToolStep: null,
        model: bot.modelId ?? null,
        vpnCountryCode: botVpn?.exitCountry ?? vpnProfile?.countryCode ?? null,
        vpnCountryName: vpnProfile?.countryName ?? botVpn?.exitCountry ?? null,
        vpnExitIp: botVpn?.exitIp ?? null,
        vpnOpsecStatus: vpnBroken ? "alert" : botVpn?.state === "vpn" ? "verified" : "off",
        vpnAlert,
        unreadCount: bot.unread ? 1 : 0,
        lastCompletedRunAt: bot.lastCompletedRunAt ?? null,
        lastReadAt: bot.lastReadAt ?? null,
        hasUnseenCompletedRun: bot.hasUnseenCompletedRun,
        todayCostUsd: 0,
        needsYouCount: needsYou ? 1 : 0,
        computerState: null,
      };
    });

  return {
    runningCount: summaries.filter((item) => item.status === "working").length,
    needsYouCount: summaries.reduce((sum, item) => sum + item.needsYouCount, 0),
    vpnAlertCount: summaries.filter((item) => item.status === "vpn_alert" || Boolean(item.vpnAlert))
      .length,
    todayCostUsd: 0,
    bots: summaries,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Polls `GET /api/fleet/overview` every 5 seconds while the window is visible,
 * pausing automatically when `document.hidden` or Electron hides the window.
 */
export function useFleetOverview({
  enabled = true,
  bots,
  vpn,
}: {
  enabled?: boolean;
  bots: readonly Bot[];
  vpn?: ComputerVpnController;
}) {
  const visible = usePageVisible();
  const pollTick = useNow(enabled && visible ? POLL_INTERVAL_MS : null);
  const [remote, setRemote] = useState<FleetOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    try {
      const data = await fetchFleetOverview();
      if (data) {
        setRemote(data);
        setLastError(null);
      }
    } catch (error) {
      setLastError(error instanceof Error ? error.message : "Could not load fleet overview");
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !visible) return;
    void refresh();
  }, [enabled, visible, pollTick, refresh]);

  const fallback = useMemo(() => deriveFallbackOverview(bots, vpn), [bots, vpn]);
  const overview = remote && remote.bots.length > 0 ? remote : fallback;

  return {
    overview,
    remoteLoaded: remote !== null,
    loading,
    lastError,
    refresh,
  };
}
