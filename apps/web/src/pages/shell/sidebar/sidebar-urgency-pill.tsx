import { useLingui } from "@lingui/react/macro";
import type { AgentUrgency } from "../../../lib/chat/urgency";
import { computeBotUrgency, rollupUrgency, urgencyRollupCount } from "../../../lib/chat/urgency";
import { isBotVpnBroken } from "../use-computer-vpn";

const URGENCY_TONE_CLASSES: Record<Exclude<AgentUrgency, "idle">, { pill: string; dot: string }> = {
  blocked: { pill: "bg-destructive/12 text-destructive", dot: "bg-destructive" },
  done: { pill: "bg-success/12 text-success", dot: "bg-success" },
  working: { pill: "bg-status-working/12 text-status-working", dot: "bg-status-working" },
};

export function useUrgencyAriaLabel(urgency: AgentUrgency, count: number): string | null {
  const { t } = useLingui();
  const display = count > 0 ? count : 1;
  if (urgency === "blocked") return t`${display} blocked`;
  if (urgency === "done") return t`${display} done`;
  if (urgency === "working") return t`${display} working`;
  return null;
}

export function SidebarUrgencyPill({
  urgency,
  count = 0,
  scope,
  className = "",
}: {
  urgency: AgentUrgency;
  count?: number;
  scope: "space" | "section";
  className?: string;
}) {
  const { t } = useLingui();
  if (urgency === "idle") return null;
  const tone = URGENCY_TONE_CLASSES[urgency];
  const fallback = urgency === "blocked" ? t`Blocked` : urgency === "done" ? t`Done` : t`Working`;
  return (
    <span
      aria-hidden="true"
      data-space-urgency={scope === "space" ? urgency : undefined}
      data-section-urgency={scope === "section" ? urgency : undefined}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-caption font-medium tabular-nums ${tone.pill} ${className}`}
    >
      <span className={`inline-block size-1.5 rounded-full ${tone.dot}`} />
      {count > 0 ? count : fallback}
    </span>
  );
}

type UrgencyItem = {
  kind: "bot" | "group";
  chat: {
    id: string;
    status?: string | null;
    runErrorId?: string | null;
    unread?: boolean;
    hasUnseenCompletedRun?: boolean;
    lastCompletedRunAt?: string | null;
    lastReadAt?: string | null;
  };
};

type UrgencyCtx = {
  inGroup: boolean;
  activeBotId: string | undefined;
  selectedBotIds: ReadonlySet<string> | undefined;
  dismissedRunErrorIds: ReadonlySet<string>;
  displayedRunError: string | null;
  vpnBots: Record<string, Parameters<typeof isBotVpnBroken>[0]> | undefined;
};

export function sidebarItemUrgency(item: UrgencyItem, ctx: UrgencyCtx): AgentUrgency {
  if (item.kind !== "bot") return "idle";
  const selected = ctx.selectedBotIds
    ? ctx.selectedBotIds.has(item.chat.id)
    : !ctx.inGroup && ctx.activeBotId === item.chat.id;
  return computeBotUrgency({
    status: item.chat.status,
    runErrorId: item.chat.runErrorId,
    dismissedRunErrorIds: ctx.dismissedRunErrorIds,
    hasDisplayedRunError: ctx.activeBotId === item.chat.id && Boolean(ctx.displayedRunError),
    vpnBroken: isBotVpnBroken(ctx.vpnBots?.[item.chat.id]),
    unread: item.chat.unread,
    hasUnseenCompletedRun: item.chat.hasUnseenCompletedRun,
    lastCompletedRunAt: item.chat.lastCompletedRunAt,
    lastReadAt: item.chat.lastReadAt,
    focused: selected,
  });
}

export function sectionUrgencySummary(
  group: { spaceId: string; sectionId: string | null; bots: readonly UrgencyItem[] },
  groups: readonly {
    spaceId: string;
    ancestorIds?: readonly string[];
    bots: readonly UrgencyItem[];
  }[],
  collapsed: boolean,
  ctx: UrgencyCtx,
): { urgency: AgentUrgency; count: number } {
  const rollup = rollupUrgency([
    ...group.bots.map((item) => sidebarItemUrgency(item, ctx)),
    ...(collapsed && group.sectionId
      ? groups.flatMap((other) =>
          other.spaceId === group.spaceId && other.ancestorIds?.includes(group.sectionId!)
            ? other.bots.map((item) => sidebarItemUrgency(item, ctx))
            : [],
        )
      : []),
  ]);
  return { urgency: rollup.urgency, count: urgencyRollupCount(rollup) };
}

export function SidebarDoneBadge({ label }: { label: string | null }) {
  return (
    <span
      data-roster-done-badge
      className="rounded-full bg-success/12 px-1.5 py-0.5 text-caption font-medium text-success"
    >
      {label}
    </span>
  );
}
