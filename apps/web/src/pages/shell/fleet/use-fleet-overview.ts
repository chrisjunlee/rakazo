import { useNow } from "@rakazo/chat-ui/hooks";
import type { Bot } from "@rakazo/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageVisible } from "../../../lib/use-page-visible";
import type { FleetBotSummary, FleetOverview } from "./fleet-api";
import { fetchFleetOverview } from "./fleet-api";

const POLL_INTERVAL_MS = 5_000;

function deriveFallbackOverview(bots: readonly Bot[]): FleetOverview {
  const summaries: FleetBotSummary[] = bots
    .filter((bot) => !bot.archivedAt)
    .map((bot) => {
      const raw = bot.status ?? bot.threadStatus ?? "idle";
      const working = raw === "running" || raw === "queued" || raw === "working";
      const needsYou = raw === "waiting_input";
      const status = needsYou
        ? "needs_you"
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
        vpnCountryCode: null,
        vpnCountryName: null,
        vpnExitIp: null,
        vpnOpsecStatus: "off",
        vpnAlert: null,
        unreadCount: bot.unread ? 1 : 0,
        todayCostUsd: 0,
        needsYouCount: needsYou ? 1 : 0,
        computerState: null,
      };
    });

  return {
    runningCount: summaries.filter((item) => item.status === "working").length,
    needsYouCount: summaries.reduce((sum, item) => sum + item.needsYouCount, 0),
    vpnAlertCount: 0,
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
}: {
  enabled?: boolean;
  bots: readonly Bot[];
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

  const fallback = useMemo(() => deriveFallbackOverview(bots), [bots]);
  const overview = remote && remote.bots.length > 0 ? remote : fallback;

  return {
    overview,
    remoteLoaded: remote !== null,
    loading,
    lastError,
    refresh,
  };
}
