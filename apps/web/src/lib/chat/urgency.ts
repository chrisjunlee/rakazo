import { hasUnseenCompletedRun } from "@rakazo/core";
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
