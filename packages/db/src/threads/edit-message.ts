import type { RealtimeFanout } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import {
  ClientError,
  isDeliveryMessage,
  isPeerReceiptBlocks,
  meetingTranscriptMessage,
  messageReaction,
  recordedSpeech,
  visibleTranscriptBlock,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "../database/transaction-retry.js";
import { loadSpaceContentKeys } from "../encryption/content-encryption.js";
import { appendEventInTransaction } from "./event-append.js";
import { notifyRealtime } from "./event-stream.js";
import { changeMessageBlocks, mayBeChannelMessage, readMessageBlocks } from "./message-blocks.js";
import { loadMessageAuthor, storedReplyQuotes } from "./messages.js";

export interface EditThreadMessageInput {
  spaceId: string;
  threadId: string;
  /** Event author and the bot-scoped target for one-to-one chats. */
  botId: string;
  groupId?: string;
  /** The member whose private chat or side chat this is. */
  memberUserId?: string;
  /** True when `threadId` is a member's side chat anchored to a message. */
  sideChat?: boolean;
  messageId: string;
  actorUserId: string;
  text: string;
}

export interface EditThreadMessageResult {
  messageId: string;
  editedAt: string;
  blocks: MessageBlock[];
  /** Previous compaction generation when editing invalidated an existing compacted summary. */
  invalidatedCompactionGeneration: number | null;
}

export async function editThreadMessage(
  prisma: PrismaClient,
  input: EditThreadMessageInput,
  realtime?: RealtimeFanout,
): Promise<EditThreadMessageResult> {
  const trimmed = input.text.trim();
  if (!trimmed) {
    throw new ClientError("BAD_REQUEST", "Message text cannot be empty.");
  }

  await loadSpaceContentKeys(prisma, input.spaceId);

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
          historyCompactedUpToSeq: true,
          historyCompactionGeneration: true,
          userId: true,
        },
      });

      const message = await tx.message.findFirst({
        where: { id: input.messageId, threadId: input.threadId },
        select: {
          id: true,
          seq: true,
          role: true,
          blocks: true,
          authorUserId: true,
          replyToMessageId: true,
          replyQuotes: true,
        },
      });
      if (!message) {
        throw new ClientError("NOT_FOUND", "Message not found.");
      }

      const stored = readMessageBlocks(message);
      if (
        message.role !== "user" ||
        !stored.intact ||
        mayBeChannelMessage(message) ||
        isDeliveryMessage(stored.blocks) ||
        isPeerReceiptBlocks(stored.blocks) ||
        messageReaction({
          role: message.role,
          blocks: stored.blocks,
          replyToMessageId: message.replyToMessageId ?? undefined,
          replyQuotes: storedReplyQuotes(message),
        })
      ) {
        throw new ClientError("FORBIDDEN", "This message cannot be edited.");
      }

      const isAuthor =
        message.authorUserId === input.actorUserId ||
        (message.authorUserId === null && thread.userId === input.actorUserId);
      if (!isAuthor) {
        throw new ClientError("FORBIDDEN", "You can only edit your own messages.");
      }

      const firstTextBlock = stored.blocks.find(
        (block): block is Extract<MessageBlock, { kind: "text" }> => block.kind === "text",
      );
      if (!firstTextBlock) {
        throw new ClientError("BAD_REQUEST", "This message has no editable text.");
      }

      const nextText =
        recordedSpeech(firstTextBlock.text) !== undefined
          ? meetingTranscriptMessage(trimmed)
          : trimmed;
      let replaced = false;
      const changed = changeMessageBlocks(message, (block) => {
        if (!replaced && block.kind === "text") {
          replaced = true;
          return { ...block, text: nextText };
        }
        return block;
      });
      if (!changed) {
        throw new ClientError("BAD_REQUEST", "This message has no editable text.");
      }

      const editedAt = new Date();
      await tx.message.update({
        where: { id: message.id },
        data: { blocks: changed.stored, editedAt },
      });

      let invalidatedCompactionGeneration: number | null = null;
      if (
        thread.historyCompactedUpToSeq !== null &&
        message.seq <= thread.historyCompactedUpToSeq
      ) {
        const nextCursor = message.seq > 0 ? message.seq - 1 : null;
        await tx.thread.update({
          where: { id: input.threadId },
          data: {
            historyCompactedUpToSeq: nextCursor,
            historyCompactionSummary: null,
            historyCompactionGeneration: { increment: 1 },
            historyCompactionRetryAfterSeq: null,
          },
        });
        invalidatedCompactionGeneration = thread.historyCompactionGeneration;
      }

      const visibleBlocks = changed.blocks.map(visibleTranscriptBlock);
      const event = await appendEventInTransaction(tx, {
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
        type: "thread.message.updated",
        payload: {
          messageId: message.id,
          seq: message.seq,
          role: "user",
          author: await loadMessageAuthor(tx, message.authorUserId ?? input.actorUserId),
          blocks: visibleBlocks,
          editedAt: editedAt.toISOString(),
        },
      });

      return {
        messageId: message.id,
        editedAt: editedAt.toISOString(),
        blocks: visibleBlocks,
        invalidatedCompactionGeneration,
        event,
      };
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );

  await notifyRealtime(realtime, committed.event.threadId, committed.event.seq);

  return {
    messageId: committed.messageId,
    editedAt: committed.editedAt,
    blocks: committed.blocks,
    invalidatedCompactionGeneration: committed.invalidatedCompactionGeneration,
  };
}
