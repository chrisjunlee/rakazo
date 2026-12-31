import type { Actor, HelperDetailsOutput } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { runAsTenant, storedMessageBlocks } from "@rakazo/db";

/**
 * Fetch a level-1 or level-2 background helper card message visible from `targetThreadId`.
 * Level-2 cards live in their parent level-1 helper's hidden thread rather than the root chat.
 */
export async function fetchHelperDetails(
  prisma: PrismaClient,
  actor: Actor,
  targetThreadId: string,
  messageId: string,
): Promise<HelperDetailsOutput> {
  const helperRun = await runAsTenant(actor, () =>
    prisma.run.findFirst({
      where: {
        spaceId: actor.spaceId,
        trigger: BACKGROUND_HELPER_TRIGGER,
        sourceMessageId: messageId,
        OR: [
          { sourceMessage: { threadId: targetThreadId } },
          {
            sourceMessage: {
              thread: {
                helperBotId: { not: null },
                runs: {
                  some: {
                    trigger: BACKGROUND_HELPER_TRIGGER,
                    sourceMessage: { threadId: targetThreadId },
                  },
                },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        delegatedFromRunId: true,
        sourceMessage: {
          select: {
            id: true,
            threadId: true,
            seq: true,
            role: true,
            botId: true,
            runId: true,
            blocks: true,
            createdAt: true,
            thread: { select: { helperBotId: true } },
          },
        },
      },
    }),
  );
  const msg = helperRun?.sourceMessage;
  if (!msg) return { message: null, depth: null, parentRunId: null };
  const isLevel2 = Boolean(msg.thread?.helperBotId);
  return {
    message: {
      id: msg.id,
      threadId: msg.threadId,
      seq: msg.seq,
      role: msg.role as "user" | "bot" | "system",
      botId: msg.botId ?? undefined,
      runId: msg.runId ?? undefined,
      blocks: storedMessageBlocks(msg),
      createdAt: msg.createdAt.toISOString(),
    },
    depth: isLevel2 ? 2 : 1,
    parentRunId: isLevel2 ? (helperRun.delegatedFromRunId ?? null) : null,
  };
}
