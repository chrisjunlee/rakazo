import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import type { Prisma } from "../generated/prisma/client.js";

/**
 * Find hidden helper threads (both level-1 and level-2) whose cards belong to `threadIds`.
 */
export async function findNestedHelperThreadIds(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; botId: string; groupId?: string | null },
  threadIds: string[],
): Promise<string[]> {
  const level1Threads = await tx.thread.findMany({
    where: {
      spaceId: input.spaceId,
      OR: [
        {
          runs: {
            some: {
              trigger: BACKGROUND_HELPER_TRIGGER,
              sourceMessage: { threadId: { in: threadIds } },
            },
          },
        },
        ...(!input.groupId ? [{ helperBotId: input.botId, runs: { none: {} } }] : []),
      ],
    },
    select: { id: true },
  });
  const level1Ids = level1Threads.map((thread) => thread.id);
  const level2Threads = level1Ids.length
    ? await tx.thread.findMany({
        where: {
          spaceId: input.spaceId,
          runs: {
            some: {
              trigger: BACKGROUND_HELPER_TRIGGER,
              sourceMessage: { threadId: { in: level1Ids } },
            },
          },
        },
        select: { id: true },
      })
    : [];
  return [...new Set([...level1Ids, ...level2Threads.map((thread) => thread.id)])];
}

/**
 * Prisma `where` filter matching a level-1 or level-2 helper run whose root visible chat is
 * `requestThreadId`.
 */
export function helperSourceMessageFilter(
  spaceId: string,
  botId: string,
  requestThreadId: string,
): Prisma.RunWhereInput {
  return {
    trigger: BACKGROUND_HELPER_TRIGGER,
    OR: [
      {
        sourceMessage: {
          threadId: requestThreadId,
          botId,
          thread: { spaceId },
        },
      },
      {
        sourceMessage: {
          botId,
          thread: {
            spaceId,
            helperBotId: botId,
            runs: {
              some: {
                trigger: BACKGROUND_HELPER_TRIGGER,
                sourceMessage: { threadId: requestThreadId, botId },
              },
            },
          },
        },
      },
    ],
  };
}
