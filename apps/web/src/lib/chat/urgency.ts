import { chatSnoozed, hasUnseenCompletedRun } from "@rakazo/core";
import { rosterHasUndismissedRunError } from "./roster-status";

export type AgentUrgency = "blocked" | "done" | "working" | "idle";

export const URGENCY_RANK: Record<AgentUrgency, number> = {
  idle: 0,
  working: 1,
  done: 2,
  blocked: 3,
};

type BotUrgencyInput = {
  status?: string | null;
  runErrorId?: string | null;
  dismissedRunErrorIds?: ReadonlySet<string>;
  hasDisplayedRunError?: boolean;
  vpnBroken?: boolean;
  unread?: boolean;
  hasUnseenCompletedRun?: boolean;
  lastCompletedRunAt?: string | null;
  lastReadAt?: string | null;
  focused?: boolean;
};

type UrgencyRollup = {
  urgency: AgentUrgency;
  blockedCount: number;
  doneCount: number;
  workingCount: number;
};

export function computeBotUrgency(input: BotUrgencyInput): AgentUrgency {
  const status = (input.status ?? "").toLowerCase();
  const undismissedError =
    Boolean(input.hasDisplayedRunError) ||
    rosterHasUndismissedRunError(input.runErrorId, input.dismissedRunErrorIds ?? new Set()) ||
    ((status === "failed" || status === "error") && input.runErrorId === undefined);

  if (
    status === "waiting_input" ||
    status === "waiting_takeover" ||
    status === "needs_you" ||
    status === "vpn_alert" ||
    undismissedError ||
    input.vpnBroken
  ) {
    return "blocked";
  }

  if (status === "running" || status === "queued" || status === "leased" || status === "working") {
    return "working";
  }

  if (input.focused) return "idle";

  const unread = input.unread !== false;
  if (!unread) return "idle";

  if (input.hasUnseenCompletedRun === true) return "done";
  if (input.hasUnseenCompletedRun === false) return "idle";

  if (
    hasUnseenCompletedRun({
      unread,
      lastCompletedRunAt: input.lastCompletedRunAt ?? null,
      lastReadAt: input.lastReadAt ?? null,
    })
  ) {
    return "done";
  }

  return "idle";
}

export function rollupUrgency(urgencies: Iterable<AgentUrgency>): UrgencyRollup {
  let urgency: AgentUrgency = "idle";
  let blockedCount = 0;
  let doneCount = 0;
  let workingCount = 0;
  for (const item of urgencies) {
    if (item === "blocked") blockedCount += 1;
    else if (item === "done") doneCount += 1;
    else if (item === "working") workingCount += 1;
    if (URGENCY_RANK[item] > URGENCY_RANK[urgency]) urgency = item;
  }
  return { urgency, blockedCount, doneCount, workingCount };
}

/** Deterministic Alt+J/K order: blocked -> done -> working, preserving sidebar order within each tier. */
export function urgencyCycleOrder<T extends { id: string; urgency: AgentUrgency }>(
  bots: readonly T[],
): T[] {
  return bots
    .map((bot, index) => ({ bot, index }))
    .filter(({ bot }) => bot.urgency !== "idle")
    .sort((a, b) => {
      const rankDiff = URGENCY_RANK[b.bot.urgency] - URGENCY_RANK[a.bot.urgency];
      return rankDiff !== 0 ? rankDiff : a.index - b.index;
    })
    .map(({ bot }) => bot);
}

type AttentionChatTarget = {
  kind: "bot" | "group";
  id: string;
  spaceId: string;
  waitingOnMe: boolean;
  unread: boolean;
};

type SidebarAttentionSection = {
  bots: readonly (
    | {
        kind: "bot";
        chat: {
          id: string;
          spaceId: string;
          status?: string | null;
          threadStatus?: string | null;
          unread?: boolean;
        };
      }
    | {
        kind: "group";
        chat: {
          id: string;
          spaceId: string;
          unread?: boolean;
        };
      }
  )[];
};

export function isWaitingOnMeStatus(status: string | null | undefined): boolean {
  const normalized = (status ?? "").toLowerCase();
  return (
    normalized === "waiting_input" ||
    normalized === "waiting_takeover" ||
    normalized === "needs_you"
  );
}

/** Collect deduplicated sidebar chats in visual order for waiting-on-me / unread navigation. */
export function collectAttentionChatTargets(
  sections: readonly SidebarAttentionSection[],
): AttentionChatTarget[] {
  const seen = new Set<string>();
  const targets: AttentionChatTarget[] = [];
  for (const section of sections) {
    for (const item of section.bots) {
      const key = `${item.kind}:${item.chat.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const waitingOnMe =
        item.kind === "bot" &&
        (isWaitingOnMeStatus(item.chat.status) || isWaitingOnMeStatus(item.chat.threadStatus));
      targets.push({
        kind: item.kind,
        id: item.chat.id,
        spaceId: item.chat.spaceId,
        waitingOnMe,
        unread: item.chat.unread === true,
      });
    }
  }
  return targets;
}

/**
 * Pick the next chat that is waiting on the user (needs input / takeover) or unread.
 * Prioritizes waiting-on-me chats first, then unread chats, preserving sidebar order within each tier.
 */
export function nextAttentionChatTarget<T extends AttentionChatTarget>(
  targets: readonly T[],
  active: { kind: "bot" | "group"; id: string } | null,
): T | undefined {
  const ordered = targets
    .map((target, index) => ({ target, index }))
    .filter(({ target }) => target.waitingOnMe || target.unread)
    .sort((a, b) => {
      const rankDiff = Number(b.target.waitingOnMe) - Number(a.target.waitingOnMe);
      return rankDiff !== 0 ? rankDiff : a.index - b.index;
    })
    .map(({ target }) => target);
  if (ordered.length === 0) return undefined;
  const currentIndex = active
    ? ordered.findIndex((target) => target.kind === active.kind && target.id === active.id)
    : -1;
  return ordered[currentIndex === -1 ? 0 : (currentIndex + 1) % ordered.length];
}

export function nextAttentionChatRoute(
  sections: readonly SidebarAttentionSection[],
  active: { kind: "bot" | "group"; id: string } | null,
): { spaceId: string; path: string } | null {
  const target = nextAttentionChatTarget(collectAttentionChatTargets(sections), active);
  if (!target) return null;
  return {
    spaceId: target.spaceId,
    path: target.kind === "group" ? `/app/g/${target.id}` : `/app/${target.id}`,
  };
}

export function computeSpaceUrgencyEntries(input: {
  spaces: readonly {
    bots: readonly {
      id: string;
      spaceId: string;
      status?: string | null;
      runErrorId?: string | null;
      unread?: boolean;
      hasUnseenCompletedRun?: boolean;
      lastCompletedRunAt?: string | null;
      lastReadAt?: string | null;
      snoozedUntil?: string | null;
    }[];
  }[];
  snoozeNow: number;
  dismissedRunErrorIds: ReadonlySet<string>;
  displayedRunError: string | null;
  activeBotId: string | undefined;
  inGroup: boolean;
  isVpnBroken: (botId: string) => boolean;
}): { id: string; spaceId: string; urgency: AgentUrgency }[] {
  return input.spaces.flatMap((space) =>
    space.bots
      .filter((bot) => !chatSnoozed(bot, input.snoozeNow))
      .map((bot) => ({
        id: bot.id,
        spaceId: bot.spaceId,
        urgency: computeBotUrgency({
          status: bot.status,
          runErrorId: bot.runErrorId,
          dismissedRunErrorIds: input.dismissedRunErrorIds,
          hasDisplayedRunError: input.activeBotId === bot.id && Boolean(input.displayedRunError),
          vpnBroken: input.isVpnBroken(bot.id),
          unread: bot.unread,
          hasUnseenCompletedRun: bot.hasUnseenCompletedRun,
          lastCompletedRunAt: bot.lastCompletedRunAt,
          lastReadAt: bot.lastReadAt,
          focused: !input.inGroup && input.activeBotId === bot.id,
        }),
      })),
  );
}

export function urgencyRollupCount(rollup: UrgencyRollup): number {
  switch (rollup.urgency) {
    case "blocked":
      return rollup.blockedCount;
    case "done":
      return rollup.doneCount;
    case "working":
      return rollup.workingCount;
    default:
      return 0;
  }
}

export function documentTitleWithUrgency(
  baseTitle: string,
  counts: Pick<UrgencyRollup, "blockedCount" | "doneCount">,
): string {
  if (counts.blockedCount > 0) return `(${counts.blockedCount} Needs You) ${baseTitle}`;
  if (counts.doneCount > 0) return `(${counts.doneCount} Done) ${baseTitle}`;
  return baseTitle;
}
