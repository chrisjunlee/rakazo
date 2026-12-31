import type { RealtimeFanout } from "@rakazo/adapter-kit";
import type { ProductEvent } from "@rakazo/contracts";
import { STEP_SCREENSHOT_MIME_TYPES } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  ClientError,
  messageReaction,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { expireComputerExecutionLeases } from "../computers/computers.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "../database/transaction-retry.js";
import { cancelRunsInTransaction, conversationRunsWhere } from "../runs/cancel-runs.js";
import { publishSpaceChange } from "../spaces/space-changes.js";
import { appendEventInTransaction, transientRunEventsWhere } from "./event-append.js";
import { mapProductEvent, notifyRealtime } from "./event-stream.js";
import { storedMessageBlocks } from "./message-blocks.js";
import { storedReplyQuotes } from "./messages.js";

export interface DeleteThreadMessagesInput {
  spaceId: string;
  threadId: string;
  /** Event author and the bot-scoped target for one-to-one chats. */
  botId: string;
  groupId?: string;
  /** The member whose private chat or side chat this is. */
  memberUserId?: string;
  /** True when `threadId` is a member's side chat anchored to a message. */
  sideChat?: boolean;
  messageIds: readonly string[];
  /** When set, only user messages authored by this user may be deleted. */
  onlyAuthorUserId?: string;
}

export interface DeleteThreadMessagesResult {
  deletedIds: string[];
  event: ProductEvent | null;
  cancelledRunIds: string[];
  /** Stored files of deleted replies' kept screenshots, for the caller to remove. */
  removedStorageKeys: string[];
  /** Previous compaction generation when deletion invalidated an existing compacted summary. */
  invalidatedCompactionGeneration: number | null;
  pinsRemoved: boolean;
  cartRemoved: boolean;
}

function mergeDeletedSeqs(
  existing: readonly number[],
  added: readonly number[],
  compactedUpToSeq: number | null,
): number[] {
  const floor = compactedUpToSeq ?? -1;
  const merged = new Set<number>();
  for (const seq of existing) if (seq > floor) merged.add(seq);
  for (const seq of added) if (seq > floor) merged.add(seq);
  return [...merged].sort((left, right) => left - right);
}

export async function deleteThreadMessages(
  prisma: PrismaClient,
  input: DeleteThreadMessagesInput,
  realtime?: RealtimeFanout,
): Promise<DeleteThreadMessagesResult> {
  const requestedIds = [...new Set(input.messageIds.filter(Boolean))];
  if (requestedIds.length === 0) {
    return {
      deletedIds: [],
      event: null,
      cancelledRunIds: [],
      removedStorageKeys: [],
      invalidatedCompactionGeneration: null,
      pinsRemoved: false,
      cartRemoved: false,
    };
  }

  const committed = await withTransactionRetry(() =>
    prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Group before thread, matching every other group writer.
      if (input.groupId) {
        await tx.$queryRaw`
          SELECT id FROM chat_groups
          WHERE id = ${input.groupId} AND "spaceId" = ${input.spaceId}
          FOR NO KEY UPDATE`;
      }
      const thread = await tx.thread.update({
        where: {
          id: input.threadId,
          spaceId: input.spaceId,
          ...(input.groupId
            ? { groupId: input.groupId }
            : input.sideChat
              ? { memberUserId: input.memberUserId, sideChatOfMessageId: { not: null } }
              : input.memberUserId
                ? { memberBotId: input.botId, memberUserId: input.memberUserId }
                : { botId: input.botId }),
        },
        // Takes the thread's row lock, as every message writer does; nothing in it changes.
        data: { nextMessageSeq: { increment: 0 } },
        select: {
          nextMessageSeq: true,
          historyCompactedUpToSeq: true,
          historyCompactionSummary: true,
          historyCompactionGeneration: true,
          deletedMessageSeqs: true,
          userId: true,
        },
      });

      const found = await tx.message.findMany({
        where: { threadId: input.threadId, id: { in: requestedIds } },
        orderBy: { seq: "asc" },
        select: {
          id: true,
          seq: true,
          role: true,
          blocks: true,
          authorUserId: true,
          runId: true,
          clientNonce: true,
          pinnedAt: true,
          cartedAt: true,
        },
      });
      if (found.length === 0) return null;

      if (
        input.onlyAuthorUserId &&
        found.some(
          (message) => message.role !== "user" || message.authorUserId !== input.onlyAuthorUserId,
        )
      ) {
        throw new ClientError(
          "FORBIDDEN",
          "You can only delete your own messages in this conversation.",
        );
      }

      const foundIds = found.map((message) => message.id);
      const foundIdSet = new Set(foundIds);

      // Reactions are stored as child user messages replying to their parent; delete them with
      // their parent so onDelete: SetNull never turns an orphaned reaction into a standalone bubble.
      const replyCandidates = await tx.message.findMany({
        where: {
          threadId: input.threadId,
          replyToMessageId: { in: foundIds },
          role: "user",
        },
        select: {
          id: true,
          seq: true,
          role: true,
          blocks: true,
          replyToMessageId: true,
          replyQuotes: true,
          authorUserId: true,
          runId: true,
          clientNonce: true,
          pinnedAt: true,
          cartedAt: true,
        },
      });
      const orphanedReactions = replyCandidates.filter(
        (candidate) =>
          !foundIdSet.has(candidate.id) &&
          Boolean(
            messageReaction({
              role: candidate.role,
              blocks: storedMessageBlocks(candidate),
              replyToMessageId: candidate.replyToMessageId ?? undefined,
              replyQuotes: storedReplyQuotes(candidate),
            }),
          ),
      );
      const targets = [...found, ...orphanedReactions].sort((left, right) => left.seq - right.seq);
      const deletedIds = targets.map((message) => message.id);

      const sideChats = await tx.thread.findMany({
        where: { sideChatOfMessageId: { in: deletedIds } },
        select: { id: true },
      });
      const sideChatIds = sideChats.map((chat) => chat.id);

      const level1HelperThreads = await tx.thread.findMany({
        where: {
          spaceId: input.spaceId,
          runs: {
            some: {
              trigger: BACKGROUND_HELPER_TRIGGER,
              OR: [
                { sourceMessageId: { in: deletedIds } },
                ...(sideChatIds.length > 0
                  ? [{ sourceMessage: { threadId: { in: sideChatIds } } }]
                  : []),
              ],
            },
          },
        },
        select: { id: true },
      });
      const level1HelperThreadIds = level1HelperThreads.map((helper) => helper.id);
      const level2HelperThreads = level1HelperThreadIds.length
        ? await tx.thread.findMany({
            where: {
              spaceId: input.spaceId,
              runs: {
                some: {
                  trigger: BACKGROUND_HELPER_TRIGGER,
                  sourceMessage: { threadId: { in: level1HelperThreadIds } },
                },
              },
            },
            select: { id: true },
          })
        : [];
      const helperThreadIds = [
        ...new Set([...level1HelperThreadIds, ...level2HelperThreads.map((helper) => helper.id)]),
      ];

      const deletedBotRunIds = [
        ...new Set(
          targets.flatMap((message) =>
            message.role === "bot" && message.runId ? [message.runId] : [],
          ),
        ),
      ];
      const activeRunConditions: Prisma.RunWhereInput[] = [
        { sourceMessageId: { in: deletedIds } },
        ...sideChatIds.flatMap((id) => conversationRunsWhere(id).OR ?? []),
        ...(deletedBotRunIds.length > 0
          ? [{ id: { in: deletedBotRunIds }, status: "waiting_input" }]
          : []),
      ];
      const activeRuns = await tx.run.findMany({
        where: {
          spaceId: input.spaceId,
          status: { in: [...ACTIVE_RUN_STATUSES] },
          OR: activeRunConditions,
        },
        select: {
          id: true,
          taskId: true,
          userId: true,
          spaceId: true,
          threadId: true,
          botId: true,
        },
      });

      const now = new Date();
      const cancelledRuns = await cancelRunsInTransaction(tx, activeRuns, now);
      const cancelledRunIds = cancelledRuns.map((run) => run.id);
      if (cancelledRunIds.length > 0) {
        await expireComputerExecutionLeases(tx, { runId: { in: cancelledRunIds } });
      }

      // Only remove kept step screenshots for runs that have no remaining messages after deletion.
      const affectedRunIds = [
        ...new Set([
          ...targets.flatMap((message) => (message.runId ? [message.runId] : [])),
          ...cancelledRunIds,
        ]),
      ];
      const sideAndHelperThreadIds = [...sideChatIds, ...helperThreadIds];
      const sideAndHelperRunIds =
        sideAndHelperThreadIds.length > 0
          ? (
              await tx.message.findMany({
                where: { threadId: { in: sideAndHelperThreadIds }, runId: { not: null } },
                select: { runId: true },
                distinct: ["runId"],
              })
            ).flatMap((message) => (message.runId ? [message.runId] : []))
          : [];
      const candidateScreenshotRunIds = [...new Set([...affectedRunIds, ...sideAndHelperRunIds])];
      let removedStorageKeys: string[] = [];
      if (candidateScreenshotRunIds.length > 0) {
        const survivingRunRows = await tx.message.findMany({
          where: {
            threadId: input.threadId,
            runId: { in: candidateScreenshotRunIds },
            id: { notIn: deletedIds },
          },
          select: { runId: true },
          distinct: ["runId"],
        });
        const survivingRunIds = new Set(
          survivingRunRows.flatMap((message) => (message.runId ? [message.runId] : [])),
        );
        const fullyRemovedRunIds = candidateScreenshotRunIds.filter(
          (runId) => !survivingRunIds.has(runId),
        );
        if (fullyRemovedRunIds.length > 0) {
          const screenshots = await tx.artifact.findMany({
            where: {
              spaceId: input.spaceId,
              mimeType: { in: STEP_SCREENSHOT_MIME_TYPES },
              runId: { in: fullyRemovedRunIds },
            },
            select: { id: true, storageKey: true },
          });
          if (screenshots.length > 0) {
            await tx.artifact.deleteMany({
              where: { id: { in: screenshots.map((row) => row.id) } },
            });
            removedStorageKeys = screenshots.map((row) => row.storageKey);
          }
        }
      }

      // Preserve client nonces so replayed signed deliveries cannot re-insert deleted messages.
      const prunedNonces = targets.flatMap(({ id, seq, clientNonce }) =>
        clientNonce ? [{ threadId: input.threadId, clientNonce, messageId: id, seq }] : [],
      );
      if (prunedNonces.length > 0) {
        await tx.prunedMessageNonce.createMany({
          data: prunedNonces,
          skipDuplicates: true,
        });
      }

      if (helperThreadIds.length > 0) {
        await tx.message.deleteMany({ where: { threadId: { in: helperThreadIds } } });
        await tx.event.deleteMany({ where: { threadId: { in: helperThreadIds } } });
        await tx.thread.updateMany({
          where: { id: { in: helperThreadIds }, historyCompactionSummary: { not: null } },
          data: { historyCompactionSummary: null, historyCompactionGeneration: { increment: 1 } },
        });
      }

      // Cascades side chats and steering messages; nulls replyToMessageId and sourceMessageId.
      await tx.message.deleteMany({
        where: { threadId: input.threadId, id: { in: deletedIds } },
      });

      // Remove event payloads referencing deleted messages so their content does not linger.
      await tx.event.deleteMany({
        where: {
          threadId: input.threadId,
          OR: deletedIds.map((messageId) => ({
            payload: { path: ["messageId"], equals: messageId },
          })),
        },
      });
      if (cancelledRunIds.length > 0) {
        await tx.event.deleteMany({
          where: { runId: { in: cancelledRunIds }, ...transientRunEventsWhere() },
        });
      }

      const deletedSeqs = targets.map((message) => message.seq);
      const existingDeletedSeqs = thread.deletedMessageSeqs ?? [];
      const prevCursor = thread.historyCompactedUpToSeq;
      const invalidatedCompaction =
        prevCursor !== null && deletedSeqs.some((seq) => seq <= prevCursor);
      let invalidatedCompactionGeneration: number | null = null;

      if (invalidatedCompaction) {
        const oldestRemaining = await tx.message.findFirst({
          where: { threadId: input.threadId },
          orderBy: { seq: "asc" },
          select: { seq: true },
        });
        const nextCursor = !oldestRemaining
          ? thread.nextMessageSeq > 0
            ? thread.nextMessageSeq - 1
            : null
          : oldestRemaining.seq > 0
            ? oldestRemaining.seq - 1
            : null;
        const nextDeletedSeqs = !oldestRemaining
          ? []
          : mergeDeletedSeqs(existingDeletedSeqs, deletedSeqs, nextCursor);
        await tx.thread.update({
          where: { id: input.threadId },
          data: {
            historyCompactedUpToSeq: nextCursor,
            historyCompactionSummary: null,
            historyCompactionGeneration: { increment: 1 },
            historyCompactionRetryAfterSeq: null,
            deletedMessageSeqs: nextDeletedSeqs,
          },
        });
        invalidatedCompactionGeneration = thread.historyCompactionGeneration;
      } else {
        const nextDeletedSeqs = mergeDeletedSeqs(existingDeletedSeqs, deletedSeqs, prevCursor);
        await tx.thread.update({
          where: { id: input.threadId },
          data: { deletedMessageSeqs: nextDeletedSeqs },
        });
      }

      for (const run of cancelledRuns) {
        if (run.threadId !== input.threadId) continue;
        await appendEventInTransaction(tx, {
          spaceId: input.spaceId,
          threadId: input.threadId,
          botId: run.botId,
          type: "run.cancelled",
          runId: run.id,
          payload: {},
        });
      }

      const event = await appendEventInTransaction(tx, {
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
        type: "thread.message.deleted",
        payload: { messageIds: deletedIds },
      });

      return {
        deletedIds,
        event,
        userId: thread.userId,
        cancelledRunIds,
        removedStorageKeys,
        invalidatedCompactionGeneration,
        pinsRemoved: targets.some((message) => Boolean(message.pinnedAt)),
        cartRemoved: targets.some((message) => Boolean(message.cartedAt)),
      };
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );

  if (!committed) {
    return {
      deletedIds: [],
      event: null,
      cancelledRunIds: [],
      removedStorageKeys: [],
      invalidatedCompactionGeneration: null,
      pinsRemoved: false,
      cartRemoved: false,
    };
  }

  await notifyRealtime(realtime, committed.event.threadId, committed.event.seq);
  if (committed.cancelledRunIds.length > 0) {
    await publishSpaceChange(realtime, input.spaceId, "runs");
    if (!input.groupId && committed.userId && realtime) {
      await bestEffort(
        "notify incoming calls after message deletion",
        realtime.publish(`incoming-calls:${committed.userId}`, ""),
      );
    }
  }
  if (committed.pinsRemoved) await publishSpaceChange(realtime, input.spaceId, "messagePins");
  if (committed.cartRemoved) await publishSpaceChange(realtime, input.spaceId, "cart");

  return {
    deletedIds: committed.deletedIds,
    event: mapProductEvent(committed.event),
    cancelledRunIds: committed.cancelledRunIds,
    removedStorageKeys: committed.removedStorageKeys,
    invalidatedCompactionGeneration: committed.invalidatedCompactionGeneration,
    pinsRemoved: committed.pinsRemoved,
    cartRemoved: committed.cartRemoved,
  };
}
