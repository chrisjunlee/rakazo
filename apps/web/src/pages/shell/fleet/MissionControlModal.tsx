import type { Bot } from "@rakazo/contracts";
import {
  BotAvatar,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from "@rakazo/ui-web";
import {
  Activity,
  ExternalLink,
  LayoutGrid,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import type { FleetBotStatus, FleetBotSummary, FleetOverview } from "./fleet-api";
import { formatUsd } from "./fleet-api";

type StatusFilter = "all" | "working" | "needs_you" | "vpn_alert" | "idle";

const FILTERS: ReadonlyArray<{ id: StatusFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "working", label: "Working" },
  { id: "needs_you", label: "Needs You" },
  { id: "vpn_alert", label: "VPN Alert" },
  { id: "idle", label: "Idle" },
];

function countryFlag(code: string | null | undefined): string {
  if (code?.length !== 2) return "";
  const upper = code.toUpperCase();
  const points = [...upper].map((ch) => 127397 + ch.charCodeAt(0));
  return String.fromCodePoint(...points);
}

function statusPillClass(status: FleetBotStatus): string {
  switch (status) {
    case "working":
      return "bg-emerald-500/15 text-emerald-500 ring-1 ring-emerald-500/30";
    case "needs_you":
      return "bg-amber-500/15 text-amber-500 ring-1 ring-amber-500/30";
    case "vpn_alert":
    case "error":
      return "bg-rose-500/15 text-rose-500 ring-1 ring-rose-500/30";
    default:
      return "bg-muted text-muted-foreground";
  }
}

function statusLabel(status: FleetBotStatus): string {
  switch (status) {
    case "working":
      return "Working";
    case "needs_you":
      return "Needs You";
    case "vpn_alert":
      return "VPN Alert";
    case "error":
      return "Error";
    default:
      return "Idle";
  }
}

/**
 * Full-fleet Mission Control dashboard listing all bots across Spaces with live
 * status, tool step, model, optional VPN exit + OPSEC state, unread count, spend, and quick controls.
 */
export function MissionControlModal({
  open,
  onOpenChange,
  overview,
  loading,
  bots,
  rpc,
  onRefresh,
  onJumpToChat,
  onOpenInMultiview,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  overview: FleetOverview;
  loading: boolean;
  bots: readonly Bot[];
  rpc: ReturnType<typeof createSpaceRpc>;
  onRefresh: () => Promise<void>;
  onJumpToChat: (botId: string, spaceId?: string) => void;
  onOpenInMultiview: (botId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());

  const localBotsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return overview.bots.filter((bot) => {
      if (filter === "working" && bot.status !== "working") return false;
      if (filter === "needs_you" && bot.status !== "needs_you" && bot.needsYouCount === 0)
        return false;
      if (filter === "vpn_alert" && bot.status !== "vpn_alert" && !bot.vpnAlert) return false;
      if (filter === "idle" && bot.status !== "idle") return false;
      if (!q) return true;
      const haystack = [
        bot.name,
        bot.spaceName,
        bot.model,
        bot.activeToolStep,
        bot.vpnCountryName,
        bot.vpnCountryCode,
        bot.vpnExitIp,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [overview.bots, filter, query]);

  async function handleStopBot(bot: FleetBotSummary) {
    if (stoppingIds.has(bot.botId)) return;
    setStoppingIds((prev) => new Set(prev).add(bot.botId));
    try {
      await rpc.threads.stop({ botId: bot.botId }, { context: { spaceId: bot.spaceId } });
      toast.success(`Stopped ${bot.name}.`);
      await onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : `Could not stop ${bot.name}`);
    } finally {
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(bot.botId);
        return next;
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="mission-control-modal"
        className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-5xl"
      >
        <DialogHeader>
          <div className="flex items-center justify-between gap-3 pe-6">
            <div>
              <DialogTitle className="flex items-center gap-2">
                <Activity size={18} className="text-primary" aria-hidden="true" />
                <span>Mission Control</span>
              </DialogTitle>
              <DialogDescription>
                Live fleet status, VPN OPSEC, active tool steps, and today&apos;s spend across
                Spaces.
              </DialogDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void onRefresh()}
            >
              <RefreshCw
                size={14}
                className={loading ? "animate-spin" : undefined}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </Button>
          </div>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <MetricCard
            label="Running"
            value={String(overview.runningCount)}
            accent="text-emerald-500"
          />
          <MetricCard
            label="Needs You"
            value={String(overview.needsYouCount)}
            accent={overview.needsYouCount > 0 ? "text-amber-500" : undefined}
          />
          <MetricCard
            label="VPN Alerts"
            value={String(overview.vpnAlertCount)}
            accent={overview.vpnAlertCount > 0 ? "text-rose-500" : undefined}
          />
          <MetricCard
            label={
              overview.todayTimezone ? `Today's Spend (${overview.todayTimezone})` : "Today's Spend"
            }
            value={`${formatUsd(overview.todayCostUsd)}${overview.todayCostComplete === false ? "+" : ""}`}
            title={
              overview.todayCostComplete === false
                ? "Partial total: one or more calls today have unpriced usage"
                : undefined
            }
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1">
            <Search
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search bots, Space, model, tool step, VPN IP..."
              aria-label="Search fleet bots"
              className="ps-8"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1">
            {FILTERS.map((item) => {
              const active = filter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`mission-filter-${item.id}`}
                  aria-pressed={active}
                  onClick={() => setFilter(item.id)}
                  className={`rounded-md px-2.5 py-1 text-label font-medium transition-colors ${
                    active
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rk-scroll min-h-0 flex-1 overflow-auto rounded-xl border border-border">
          {filtered.length === 0 ? (
            <div className="grid place-items-center py-12 text-center text-body-sm text-muted-foreground">
              No bots match the current filter.
            </div>
          ) : (
            <Table className="w-full border-collapse text-start text-body-sm">
              <TableHeader className="sticky top-0 z-10 bg-muted/90 text-caption uppercase tracking-wider text-muted-foreground backdrop-blur-sm">
                <TableRow>
                  <TableHead className="px-3 py-2 text-start font-medium">Bot</TableHead>
                  <TableHead className="px-3 py-2 text-start font-medium">
                    Status &amp; Active Step
                  </TableHead>
                  <TableHead className="px-3 py-2 text-start font-medium">Model</TableHead>
                  <TableHead className="px-3 py-2 text-start font-medium">VPN / OPSEC</TableHead>
                  <TableHead className="px-3 py-2 text-end font-medium">Unread</TableHead>
                  <TableHead
                    className="px-3 py-2 text-end font-medium"
                    title={
                      overview.todayTimezone
                        ? `Since midnight (${overview.todayTimezone})`
                        : "Since 00:00 UTC"
                    }
                  >
                    Today
                  </TableHead>
                  <TableHead className="px-3 py-2 text-end font-medium">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y divide-border/70">
                {filtered.map((bot) => {
                  const local = localBotsById.get(bot.botId);
                  const stopping = stoppingIds.has(bot.botId);
                  const flag = countryFlag(bot.vpnCountryCode);
                  return (
                    <TableRow
                      key={bot.botId}
                      data-testid={`mission-row-${bot.botId}`}
                      className="transition-colors hover:bg-muted/35"
                    >
                      <TableCell className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <BotAvatar
                            avatarSet={local?.avatarSet}
                            color={bot.color ?? local?.color ?? "blue"}
                            identity={bot.botId}
                            size={24}
                            status={local?.status}
                          />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">{bot.name}</div>
                            {bot.spaceName ? (
                              <div className="truncate text-caption text-muted-foreground">
                                {bot.spaceName}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="px-3 py-2.5">
                        <div className="flex flex-col gap-0.5">
                          <span
                            className={`inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-caption font-medium ${statusPillClass(bot.status)}`}
                          >
                            {statusLabel(bot.status)}
                          </span>
                          {bot.activeToolStep ? (
                            <span className="max-w-56 truncate text-caption text-muted-foreground">
                              {bot.activeToolStep}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-label text-muted-foreground">
                        <span className="block max-w-36 truncate">{bot.model || "Default"}</span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5">
                        {bot.vpnAlert ? (
                          <div className="inline-flex items-center gap-1 text-label font-medium text-rose-500">
                            <ShieldAlert size={13} aria-hidden="true" />
                            <span className="max-w-40 truncate">{bot.vpnAlert}</span>
                          </div>
                        ) : bot.vpnCountryCode || bot.vpnExitIp ? (
                          <div className="flex items-center gap-1.5 text-label">
                            {flag ? <span aria-hidden="true">{flag}</span> : null}
                            <span className="font-mono text-caption text-foreground">
                              {bot.vpnExitIp || bot.vpnCountryCode}
                            </span>
                            {bot.vpnOpsecStatus === "verified" ? (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-caption font-medium text-emerald-500">
                                <ShieldCheck size={10} aria-hidden="true" />
                                OPSEC
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-label text-muted-foreground/70">Direct</span>
                        )}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-end tabular-nums">
                        {bot.unreadCount > 0 ? (
                          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-label font-semibold text-primary">
                            {bot.unreadCount}
                          </span>
                        ) : (
                          <span className="text-label text-muted-foreground">0</span>
                        )}
                      </TableCell>
                      <TableCell
                        className="px-3 py-2.5 text-end text-label tabular-nums text-foreground"
                        title={
                          bot.todayCostComplete === false
                            ? "Partial total: one or more calls today have unpriced usage"
                            : undefined
                        }
                      >
                        {formatUsd(bot.todayCostUsd)}
                        {bot.todayCostComplete === false ? "+" : ""}
                      </TableCell>
                      <TableCell className="px-3 py-2.5">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              onOpenChange(false);
                              onJumpToChat(bot.botId, bot.spaceId);
                            }}
                            title="Jump to Chat"
                          >
                            <ExternalLink size={12} aria-hidden="true" />
                            <span>Chat</span>
                          </Button>
                          {bot.status === "working" ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={stopping}
                              onClick={() => void handleStopBot(bot)}
                              className="text-rose-500 hover:text-rose-500"
                              title="Stop Bot"
                            >
                              <Square size={11} className="fill-current" aria-hidden="true" />
                              <span>Stop</span>
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              onOpenChange(false);
                              onOpenInMultiview(bot.botId);
                            }}
                            title="Open in Multiview"
                          >
                            <LayoutGrid size={12} aria-hidden="true" />
                            <span>Tile</span>
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MetricCard({
  label,
  value,
  accent,
  title,
}: {
  label: string;
  value: string;
  accent?: string;
  title?: string;
}) {
  return (
    <div className="rounded-xl border border-border/80 bg-muted/35 px-3 py-2" title={title}>
      <div className="text-caption text-muted-foreground">{label}</div>
      <div className={`text-body-lg font-semibold tabular-nums ${accent ?? "text-foreground"}`}>
        {value}
      </div>
    </div>
  );
}
