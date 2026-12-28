import type { FleetHelperStatus, FleetHelperSummary } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  STOPPED_HELPER_RESULT,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem, storedMessageBlocks } from "@rakazo/db";

const HELPER_RECENT_WINDOW_MS = 15 * 60 * 1000;
const HELPER_QUERY_LIMIT = 100;
const MAX_HELPERS_PER_BOT = 12;

function classifyHelperStatus(
  runStatus: string,
  subagent?: { status: string; result?: string },
): FleetHelperStatus {
  if (runStatus === "waiting_input" || runStatus === "waiting_takeover") return "blocked";
  if (runStatus === "queued" || runStatus === "leased" || runStatus === "running") {
    return "running";
  }
  if (runStatus === "cancelled") return "stopped";
  if (subagent?.status === "failed" && subagent.result === STOPPED_HELPER_RESULT) {
    return "stopped";
  }
  if (runStatus === "failed" || subagent?.status === "failed") return "failed";
  return "done";
}

export async function fetchFleetHelpersByBot(
  prisma: PrismaClient,
  input: {
    userId: string;
    spaceIds: string[];
    bots: ReadonlyArray<{ id: string; thread: { id: string; nextMessageSeq: number } | null }>;
    readByThread: ReadonlyMap<string, { lastReadSeq: number; unread: boolean }>;
  },
): Promise<Map<string, FleetHelperSummary[]>> {
  const { userId, spaceIds, bots, readByThread } = input;
  const botIds = bots.map((bot) => bot.id);
  const helpersByBot = new Map<string, FleetHelperSummary[]>();
  if (botIds.length === 0) return helpersByBot;

  const helperRecentCutoff = new Date(Date.now() - HELPER_RECENT_WINDOW_MS);
  const unreadThreadIds = bots.flatMap((bot) => {
    if (!bot.thread) return [];
    const read = readByThread.get(bot.thread.id);
    if (!read) return [];
    const unreadBySeq =
      bot.thread.nextMessageSeq > 0 && read.lastReadSeq < bot.thread.nextMessageSeq - 1;
    return read.unread || unreadBySeq ? [bot.thread.id] : [];
  });

  const helperRuns = await runAsSystem("fleet.overview.helpers", () =>
    prisma.run.findMany({
      where: {
        spaceId: { in: spaceIds },
        botId: { in: botIds },
        userId,
        trigger: BACKGROUND_HELPER_TRIGGER,
        OR: [
          { status: { in: [...ACTIVE_RUN_STATUSES] } },
          { completedAt: { gte: helperRecentCutoff } },
          ...(unreadThreadIds.length > 0
            ? [
                {
                  completedAt: { not: null },
                  sourceMessage: { threadId: { in: unreadThreadIds } },
                },
              ]
            : []),
        ],
      },
      orderBy: [{ createdAt: "desc" }],
      take: HELPER_QUERY_LIMIT,
      select: {
        id: true,
        botId: true,
        spaceId: true,
        threadId: true,
        sourceMessageId: true,
        status: true,
        trigger: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        sourceMessage: {
          select: {
            id: true,
            threadId: true,
            seq: true,
            blocks: true,
            thread: {
              select: {
                reads: {
                  where: { userId },
                  select: { lastReadSeq: true, unread: true },
                },
              },
            },
          },
        },
      },
    }),
  );

  for (const run of helperRuns) {
    if (run.trigger !== BACKGROUND_HELPER_TRIGGER) continue;
    const list = helpersByBot.get(run.botId) ?? [];
    if (list.length >= MAX_HELPERS_PER_BOT) continue;
    const blocks = run.sourceMessage ? storedMessageBlocks(run.sourceMessage) : [];
    const subagent = blocks.find((block) => block.kind === "subagent");
    const status = classifyHelperStatus(run.status, subagent);
    const isActive = status === "running" || status === "blocked";
    const completedAt = run.completedAt ?? null;
    const recent = completedAt !== null && completedAt.getTime() >= helperRecentCutoff.getTime();
    const parentThreadId = run.sourceMessage?.threadId ?? run.threadId;
    const read =
      run.sourceMessage?.thread?.reads?.[0] ?? readByThread.get(parentThreadId) ?? undefined;
    const sourceSeq = typeof run.sourceMessage?.seq === "number" ? run.sourceMessage.seq : null;
    const unseen =
      !isActive &&
      completedAt !== null &&
      Boolean(read && (read.unread || (sourceSeq !== null && sourceSeq > read.lastReadSeq)));
    if (!isActive && !recent && !unseen) continue;
    const startedDate = run.startedAt ?? run.createdAt;
    list.push({
      runId: run.id,
      botId: run.botId,
      spaceId: run.spaceId,
      threadId: parentThreadId,
      sourceMessageId: run.sourceMessageId ?? run.sourceMessage?.id ?? null,
      agentId: subagent?.agentId ?? null,
      name: subagent?.name?.trim() || "Helper",
      task: subagent?.task ?? "",
      status,
      startedAt:
        subagent?.startedAt ?? (startedDate instanceof Date ? startedDate.toISOString() : null),
      completedAt: completedAt instanceof Date ? completedAt.toISOString() : null,
      unseen,
    });
    helpersByBot.set(run.botId, list);
  }

  return helpersByBot;
}
