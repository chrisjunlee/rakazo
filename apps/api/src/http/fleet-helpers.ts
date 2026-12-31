import type { FleetHelperStatus, FleetHelperSummary } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  STOPPED_HELPER_RESULT,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem, storedMessageBlocks } from "@rakazo/db";

const HELPER_RECENT_WINDOW_MS = 15 * 60 * 1000;
const HELPER_QUERY_LIMIT = 200;
const MAX_HELPERS_PER_BOT = 12;
const MAX_CHILD_HELPERS_PER_PARENT = 12;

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

const helperRunSelect = {
  id: true,
  botId: true,
  spaceId: true,
  threadId: true,
  sourceMessageId: true,
  delegatedFromRunId: true,
  botOutcomeReturnedAt: true,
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
          helperBotId: true,
          reads: {
            select: { userId: true, lastReadSeq: true, unread: true },
          },
        },
      },
    },
  },
} as const;

type HelperRunRow = Awaited<ReturnType<PrismaClient["run"]["findMany"]>>[number] & {
  id: string;
  botId: string;
  spaceId: string;
  threadId: string;
  sourceMessageId: string | null;
  delegatedFromRunId: string | null;
  botOutcomeReturnedAt: Date | null;
  status: string;
  trigger: string;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  sourceMessage: {
    id: string;
    threadId: string;
    seq: number;
    blocks: unknown;
    thread: {
      helperBotId: string | null;
      reads: Array<{ userId: string; lastReadSeq: number; unread: boolean }>;
    } | null;
  } | null;
};

function isLevel2Row(row: HelperRunRow): boolean {
  return Boolean(row.sourceMessage?.thread?.helperBotId);
}

function readCursorFor(
  row: HelperRunRow,
  userId: string,
  readByThread: ReadonlyMap<string, { lastReadSeq: number; unread: boolean }>,
): { lastReadSeq: number; unread: boolean } | undefined {
  const parentThreadId = row.sourceMessage?.threadId ?? row.threadId;
  const fromRow = row.sourceMessage?.thread?.reads?.find((entry) => entry.userId === userId);
  return fromRow ?? readByThread.get(parentThreadId);
}

function toSummary(
  row: HelperRunRow,
  input: {
    depth: 1 | 2;
    parentRunId: string | null;
    threadId: string;
    unseen: boolean;
    status?: FleetHelperStatus;
  },
): FleetHelperSummary {
  const blocks = row.sourceMessage ? storedMessageBlocks(row.sourceMessage) : [];
  const subagent = blocks.find((block) => block.kind === "subagent");
  const status = input.status ?? classifyHelperStatus(row.status, subagent);
  const completedAt = row.completedAt ?? null;
  const startedDate = row.startedAt ?? row.createdAt;
  return {
    runId: row.id,
    botId: row.botId,
    spaceId: row.spaceId,
    threadId: input.threadId,
    sourceMessageId: row.sourceMessageId ?? row.sourceMessage?.id ?? null,
    agentId: subagent?.agentId ?? null,
    name: subagent?.name?.trim() || "Helper",
    task: subagent?.task ?? "",
    status,
    startedAt:
      subagent?.startedAt ?? (startedDate instanceof Date ? startedDate.toISOString() : null),
    completedAt: completedAt instanceof Date ? completedAt.toISOString() : null,
    unseen: input.unseen,
    parentRunId: input.parentRunId,
    depth: input.depth,
  };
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

  const helperRuns = (await runAsSystem("fleet.overview.helpers", () =>
    prisma.run.findMany({
      where: {
        spaceId: { in: spaceIds },
        botId: { in: botIds },
        userId,
        trigger: BACKGROUND_HELPER_TRIGGER,
        OR: [
          { status: { in: [...ACTIVE_RUN_STATUSES] } },
          { botOutcomeReturnedAt: null },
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
      select: helperRunSelect,
    }),
  )) as HelperRunRow[];

  const rowsById = new Map<string, HelperRunRow>();
  const level1Rows: HelperRunRow[] = [];
  const level2Rows: HelperRunRow[] = [];
  for (const row of helperRuns) {
    if (row.trigger !== BACKGROUND_HELPER_TRIGGER) continue;
    rowsById.set(row.id, row);
    if (isLevel2Row(row)) level2Rows.push(row);
    else level1Rows.push(row);
  }

  // Ensure any level-2 helper whose parent level-1 row fell outside the initial window still has its parent.
  const missingParentIds = [
    ...new Set(
      level2Rows
        .map((row) => row.delegatedFromRunId)
        .filter((id): id is string => Boolean(id) && !rowsById.has(id!)),
    ),
  ];
  if (missingParentIds.length > 0) {
    const parentRows = (await runAsSystem("fleet.overview.helpers.parents", () =>
      prisma.run.findMany({
        where: {
          id: { in: missingParentIds },
          spaceId: { in: spaceIds },
          botId: { in: botIds },
          userId,
          trigger: BACKGROUND_HELPER_TRIGGER,
        },
        select: helperRunSelect,
      }),
    )) as HelperRunRow[];
    let recovered = false;
    for (const parent of parentRows) {
      if (isLevel2Row(parent)) continue;
      rowsById.set(parent.id, parent);
      level1Rows.push(parent);
      recovered = true;
    }
    if (recovered) {
      level1Rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }
  }

  // Also pull level-2 children of selected level-1 rows so settled children remain attached to
  // an active or unseen parent even if completed earlier than the 15-minute window.
  const level1Ids = level1Rows.map((row) => row.id);
  const existingChildIds = new Set(level2Rows.map((row) => row.id));
  if (level1Ids.length > 0) {
    const extraChildren = (await runAsSystem("fleet.overview.helpers.children", () =>
      prisma.run.findMany({
        where: {
          spaceId: { in: spaceIds },
          botId: { in: botIds },
          userId,
          trigger: BACKGROUND_HELPER_TRIGGER,
          delegatedFromRunId: { in: level1Ids },
          ...(existingChildIds.size > 0 ? { id: { notIn: [...existingChildIds] } } : {}),
        },
        orderBy: [{ createdAt: "desc" }],
        take: HELPER_QUERY_LIMIT,
        select: helperRunSelect,
      }),
    )) as HelperRunRow[];
    for (const child of extraChildren) {
      if (!isLevel2Row(child)) continue;
      rowsById.set(child.id, child);
      level2Rows.push(child);
    }
  }

  const childrenByParentId = new Map<string, HelperRunRow[]>();
  for (const child of level2Rows) {
    const parentId = child.delegatedFromRunId;
    if (!parentId || !rowsById.has(parentId)) continue;
    const list = childrenByParentId.get(parentId) ?? [];
    if (list.length >= MAX_CHILD_HELPERS_PER_PARENT) continue;
    list.push(child);
    childrenByParentId.set(parentId, list);
  }

  for (const run of level1Rows) {
    const list = helpersByBot.get(run.botId) ?? [];
    if (list.length >= MAX_HELPERS_PER_BOT) continue;

    const blocks = run.sourceMessage ? storedMessageBlocks(run.sourceMessage) : [];
    const subagent = blocks.find((block) => block.kind === "subagent");
    let status = classifyHelperStatus(run.status, subagent);
    const parentThreadId = run.sourceMessage?.threadId ?? run.threadId;
    const read = readCursorFor(run, userId, readByThread);
    const sourceSeq = typeof run.sourceMessage?.seq === "number" ? run.sourceMessage.seq : null;

    const rawChildren = childrenByParentId.get(run.id) ?? [];
    const children: FleetHelperSummary[] = [];
    let hasActiveChild = false;
    let hasRecentChild = false;
    for (const child of rawChildren) {
      const childBlocks = child.sourceMessage ? storedMessageBlocks(child.sourceMessage) : [];
      const childSubagent = childBlocks.find((block) => block.kind === "subagent");
      const childStatus = classifyHelperStatus(child.status, childSubagent);
      const childActive = childStatus === "running" || childStatus === "blocked";
      if (childActive) hasActiveChild = true;
      const childCompletedAt = child.completedAt ?? null;
      const childRecent =
        childCompletedAt !== null && childCompletedAt.getTime() >= helperRecentCutoff.getTime();
      if (childRecent) hasRecentChild = true;
      const childUnseen =
        !childActive &&
        childCompletedAt !== null &&
        Boolean(read && (read.unread || (sourceSeq !== null && sourceSeq > read.lastReadSeq)));
      children.push(
        toSummary(child, {
          depth: 2,
          parentRunId: run.id,
          threadId: parentThreadId,
          unseen: childUnseen,
          status: childStatus,
        }),
      );
    }

    // While a level-1 helper has not yet returned its final outcome and its level-2 children are
    // still active, keep showing the parent as running instead of prematurely done.
    if (status === "done" && run.botOutcomeReturnedAt === null && hasActiveChild) {
      status = "running";
    }

    const isActive = status === "running" || status === "blocked" || hasActiveChild;
    const completedAt = run.completedAt ?? null;
    const recent =
      (completedAt !== null && completedAt.getTime() >= helperRecentCutoff.getTime()) ||
      hasRecentChild;
    const unseen =
      !isActive &&
      completedAt !== null &&
      Boolean(read && (read.unread || (sourceSeq !== null && sourceSeq > read.lastReadSeq)));
    if (!isActive && !recent && !unseen) continue;

    const summary = toSummary(run, {
      depth: 1,
      parentRunId: null,
      threadId: parentThreadId,
      unseen,
      status,
    });
    if (children.length > 0) summary.children = children;
    list.push(summary);
    helpersByBot.set(run.botId, list);
  }

  return helpersByBot;
}
