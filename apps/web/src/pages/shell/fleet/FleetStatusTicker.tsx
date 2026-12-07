import { Activity, Bell, Grid3X3, ShieldAlert } from "lucide-react";
import type { FleetOverview } from "./fleet-api";
import { formatUsd } from "./fleet-api";

/**
 * Compact live fleet telemetry strip shown in the sidebar with one-click
 * access to Mission Control, Multiview / Fleet Wall, and the Needs You Inbox.
 */
export function FleetStatusTicker({
  overview,
  inboxCount,
  onOpenMissionControl,
  onOpenFleetWall,
  onOpenInbox,
}: {
  overview: FleetOverview;
  inboxCount: number;
  onOpenMissionControl: () => void;
  onOpenFleetWall: () => void;
  onOpenInbox: () => void;
}) {
  const needsYou = Math.max(overview.needsYouCount, inboxCount);
  const running = overview.runningCount;
  const vpnAlerts = overview.vpnAlertCount;
  const costLabel = formatUsd(overview.todayCostUsd);

  return (
    <div
      data-testid="fleet-status-ticker"
      className="mx-2.5 mb-2 rounded-xl border border-border/80 bg-card/80 px-2.5 py-2 shadow-xs"
    >
      <button
        type="button"
        onClick={onOpenMissionControl}
        data-testid="fleet-ticker-summary"
        className="flex w-full items-center justify-between gap-1.5 text-start text-caption leading-snug text-muted-foreground transition-colors hover:text-foreground"
        title="Open Mission Control"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <span
              aria-hidden="true"
              className={`size-1.5 rounded-full ${running > 0 ? "animate-pulse bg-emerald-500" : "bg-muted-foreground/40"}`}
            />
            {running} running
          </span>
          <span className={needsYou > 0 ? "font-semibold text-amber-500" : undefined}>
            {needsYou} need you
          </span>
          {vpnAlerts > 0 ? (
            <span className="font-semibold text-rose-500">{vpnAlerts} VPN alerts</span>
          ) : null}
          <span className="tabular-nums font-medium text-foreground/90">{costLabel} today</span>
        </span>
      </button>

      <div className="mt-1.5 flex items-center gap-1">
        <button
          type="button"
          onClick={onOpenMissionControl}
          data-testid="open-mission-control-btn"
          className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-muted/70 px-2 py-1 text-caption font-medium text-foreground transition-colors hover:bg-muted"
        >
          <Activity size={12} aria-hidden="true" />
          <span className="truncate">Mission</span>
        </button>
        <button
          type="button"
          onClick={onOpenFleetWall}
          data-testid="open-fleet-wall-btn"
          className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-muted/70 px-2 py-1 text-caption font-medium text-foreground transition-colors hover:bg-muted"
        >
          <Grid3X3 size={12} aria-hidden="true" />
          <span className="truncate">Wall</span>
        </button>
        <button
          type="button"
          onClick={onOpenInbox}
          data-testid="open-approvals-inbox-btn"
          className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-caption font-medium transition-colors ${
            needsYou > 0
              ? "bg-amber-500/15 text-amber-500 ring-1 ring-amber-500/35 hover:bg-amber-500/25"
              : vpnAlerts > 0
                ? "bg-rose-500/15 text-rose-500 ring-1 ring-rose-500/35 hover:bg-rose-500/25"
                : "bg-muted/70 text-foreground hover:bg-muted"
          }`}
        >
          {vpnAlerts > 0 && needsYou === 0 ? (
            <ShieldAlert size={12} aria-hidden="true" />
          ) : (
            <Bell size={12} aria-hidden="true" />
          )}
          <span className="truncate">Inbox</span>
          {needsYou > 0 ? (
            <span
              data-testid="fleet-inbox-badge"
              className="rounded-full bg-amber-500 px-1.5 text-caption font-bold leading-tight text-zinc-950 tabular-nums"
            >
              {needsYou}
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}
