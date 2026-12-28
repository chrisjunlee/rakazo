import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  BACKGROUND_RUN_TRIGGERS,
  isDeliveryMessage,
  plainTextFromMarkdown,
  UNSEEN_COMPLETED_RUN_EXCLUDED_TRIGGERS,
} from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";

export const activeRunStatuses = [...ACTIVE_RUN_STATUSES];
const userVisibleBotRunTriggers = ["bot_message", ...BACKGROUND_RUN_TRIGGERS];
const statusHiddenRunTriggers: string[] = [...BACKGROUND_RUN_TRIGGERS, BACKGROUND_HELPER_TRIGGER];

/**
 * Active conversational/foreground runs for a bot's sidebar status. Background
 * ticket runs keep working silently, and a background helper leaves its bot free,
 * so neither makes the avatar spin.
 */
export const activeRunSelection = {
  where: {
    status: { in: activeRunStatuses },
    trigger: { notIn: statusHiddenRunTriggers },
  },
  orderBy: { createdAt: "desc" as const },
  select: { status: true, threadId: true },
} as const;

/** Waiting, running, then leased work wins over queued work, regardless of creation order. */
export function primaryActiveRun<T extends { status: string }>(runs: readonly T[]): T | undefined {
  return (
    runs.find((run) => run.status === "waiting_takeover" || run.status === "waiting_input") ??
    runs.find((run) => run.status === "running") ??
    runs.find((run) => run.status === "leased") ??
    runs[0]
  );
}

/** Each bot's status from its active runs in any thread; idle without one. */
export async function botRunStatuses(
  prisma: Pick<PrismaClient, "run">,
  botIds: string[],
): Promise<Map<string, string>> {
  const runs = await prisma.run.findMany({
    where: { botId: { in: botIds }, ...activeRunSelection.where },
    orderBy: activeRunSelection.orderBy,
    select: { botId: true, status: true },
  });
  return new Map(
    botIds.map((botId) => [
      botId,
      primaryActiveRun(runs.filter((run) => run.botId === botId))?.status ?? "idle",
    ]),
  );
}

export function threadRunStatus(
  runs: readonly { status: string; threadId: string }[],
  threadId: string,
): string {
  return primaryActiveRun(runs.filter((run) => run.threadId === threadId))?.status ?? "idle";
}

/** Latest user-visible run and completed-run read marker per thread, bounded in SQL rather than by Prisma in memory. */
export async function withLatestBotRuns<T extends { thread: { id: string } | null }>(
  prisma: PrismaClient,
  parents: T[],
  userId?: string,
) {
  const threadIds = parents.flatMap((parent) => (parent.thread ? [parent.thread.id] : []));
  const loaded =
    threadIds.length === 0
      ? []
      : await prisma.$queryRaw<
          Array<{
            id: string | null;
            threadId: string;
            status: string | null;
            lastCompletedRunId?: string | null;
            lastCompletedRunAt?: Date | null;
            lastCompletedRunSeq?: number | null;
            lastReadAt?: Date | null;
          }>
        >(Prisma.sql`
    SELECT
      r.id,
      t.id AS "threadId",
      r.status,
      c.id AS "lastCompletedRunId",
      c."completedAt" AS "lastCompletedRunAt",
      (
        SELECT MAX(m.seq)
        FROM messages m
        WHERE m."threadId" = t.id AND m."runId" = c.id
      ) AS "lastCompletedRunSeq",
      lr."createdAt" AS "lastReadAt"
    FROM unnest(${threadIds}::text[]) AS t(id)
    LEFT JOIN LATERAL (
      SELECT id, "threadId", status
      FROM runs
      WHERE "threadId" = t.id AND trigger NOT IN (${Prisma.join(userVisibleBotRunTriggers)})
      ORDER BY "createdAt" DESC, id DESC
      LIMIT 1
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT id, "completedAt"
      FROM runs
      WHERE "threadId" = t.id
        AND status = 'completed'
        AND "completedAt" IS NOT NULL
        AND trigger NOT IN (${Prisma.join(UNSEEN_COMPLETED_RUN_EXCLUDED_TRIGGERS)})
      ORDER BY "completedAt" DESC, id DESC
      LIMIT 1
    ) c ON true
    LEFT JOIN thread_reads tr
      ON tr."threadId" = t.id AND tr."userId" = ${userId ?? ""}
    LEFT JOIN messages lr
      ON lr."threadId" = t.id AND lr.seq = tr."lastReadSeq"
    WHERE r.id IS NOT NULL OR c.id IS NOT NULL OR lr."createdAt" IS NOT NULL
  `);
  const byThread = new Map(loaded.map((row) => [row.threadId, row]));
  return parents.map((parent) => {
    const row = parent.thread ? byThread.get(parent.thread.id) : undefined;
    const latestRun =
      row?.id && row.status ? { id: row.id, threadId: row.threadId, status: row.status } : null;
    return {
      ...parent,
      thread: parent.thread
        ? {
            ...parent.thread,
            runs: latestRun ? [latestRun] : [],
            lastCompletedRunAt: row?.lastCompletedRunAt ?? null,
            lastCompletedRunSeq:
              typeof row?.lastCompletedRunSeq === "number" ? row.lastCompletedRunSeq : null,
            lastReadAt: row?.lastReadAt ?? null,
          }
        : null,
    };
  });
}

export function previewFromBlocks(blocks: unknown): string {
  const rows = Array.isArray(blocks) ? blocks : [];
  // A delivery's text is the bot's prompt, hidden in chat.
  if (isDeliveryMessage(rows)) return "";
  for (const block of rows) {
    if (
      block &&
      typeof block === "object" &&
      "text" in block &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      return plainTextFromMarkdown((block as { text: string }).text);
    }
  }
  return "";
}
