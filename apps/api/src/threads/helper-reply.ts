import type { Actor, MessageAuthor, ReplyPreview } from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  ClientError,
  MODEL_REQUIRED_SEND_ERROR,
  WORKING_RUN_STATUSES,
} from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  touchGroupUpdatedAt,
} from "@rakazo/db";
import { buildUserMessageBlocks } from "../content/artifacts.js";
import type { sendThreadMessage } from "./thread-dispatch.js";
import type { ThreadTarget } from "./thread-target.js";
import { lockAndLoadGroupMembers } from "./thread-target.js";

export async function sendHelperReply(
  tx: Prisma.TransactionClient,
  actor: Actor,
  target: ThreadTarget,
  input: Parameters<typeof sendThreadMessage>[3],
  {
    author,
    replyToMessageId,
    repliedBotId,
    replyQuote,
    replyPreview,
    withRoutines,
  }: {
    author?: MessageAuthor;
    replyToMessageId?: string;
    repliedBotId?: string;
    replyQuote?: string;
    replyPreview?: ReplyPreview | null;
    withRoutines: boolean;
  },
) {
  if (
    !input.text?.trim() ||
    input.artifactIds?.length ||
    input.mentions?.length ||
    withRoutines ||
    input.pointSources?.length ||
    input.replyQuotes ||
    input.replyQuote ||
    input.fromPage ||
    input.meetingTranscript
  ) {
    throw new ClientError("BAD_REQUEST", "Send text only when replying to a running helper.");
  }
  if (input.noModel) throw new ClientError("BAD_REQUEST", MODEL_REQUIRED_SEND_ERROR);
  const bots =
    target.kind === "group"
      ? (await lockAndLoadGroupMembers(tx, actor, target)).map((member) => member.botId)
      : [target.botId];
  const unavailable = new ClientError(
    "CONFLICT",
    "This helper is no longer working. Check the chat for updates.",
  );
  if (!replyToMessageId || !repliedBotId || !bots.includes(repliedBotId)) throw unavailable;
  // Lock the parent before the helper, then recheck after any concurrent finalization.
  await tx.$queryRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR UPDATE`;
  const where = {
    spaceId: actor.spaceId,
    botId: repliedBotId,
    trigger: BACKGROUND_HELPER_TRIGGER,
    sourceMessageId: replyToMessageId,
    OR: [
      { sourceMessage: { threadId: target.threadId } },
      // Allow steering a level-2 helper whose card sits in its parent level-1 helper's thread.
      {
        sourceMessage: {
          thread: {
            helperBotId: repliedBotId,
            runs: {
              some: {
                trigger: BACKGROUND_HELPER_TRIGGER,
                sourceMessage: { threadId: target.threadId },
              },
            },
          },
        },
      },
    ],
    status: { in: [...WORKING_RUN_STATUSES] },
    botOutcomeReturnedAt: null,
  };
  const found = await tx.run.findFirst({ where, select: { id: true, threadId: true } });
  if (!found) throw unavailable;
  await tx.$queryRaw`SELECT id FROM threads WHERE id = ${found.threadId} FOR UPDATE`;
  const helper = await tx.run.findFirst({
    where: { ...where, id: found.id },
    select: {
      id: true,
      taskId: true,
      status: true,
      trigger: true,
      userId: true,
      delegatedFromRunId: true,
    },
  });
  if (!helper) throw unavailable;
  if (helper.userId !== actor.userId)
    throw new ClientError("FORBIDDEN", "Only the person who started this helper can reply.");
  // Walk up at most 2 hops (level-2 -> level-1 -> root run) so linked messaging runs still stay guarded.
  let rootOriginId = helper.delegatedFromRunId;
  let originAllowed = false;
  for (let hop = 0; rootOriginId && hop < 2; hop += 1) {
    const parent = await tx.run.findFirst({
      where: {
        id: rootOriginId,
        botId: repliedBotId,
        userId: actor.userId,
        spaceId: actor.spaceId,
      },
      select: {
        id: true,
        threadId: true,
        trigger: true,
        delegatedFromRunId: true,
      },
    });
    if (!parent) break;
    if (parent.trigger === BACKGROUND_HELPER_TRIGGER) {
      rootOriginId = parent.delegatedFromRunId;
      continue;
    }
    originAllowed =
      parent.threadId === target.threadId &&
      (parent.trigger === "user" ||
        parent.trigger === "follow_up" ||
        parent.trigger === "reaction");
    break;
  }
  if (!originAllowed)
    throw new ClientError("CONFLICT", "You can only reply to helpers started in this chat.");
  const blocks = buildUserMessageBlocks(input.text, []);
  const message = await createThreadMessageInTransaction(tx, {
    threadId: target.threadId,
    role: "user",
    authorUserId: actor.userId,
    blocks,
    replyToMessageId,
    replyQuote,
    clientNonce: input.clientNonce,
  });
  await tx.steeringMessage.create({
    data: {
      messageId: message.id,
      botId: repliedBotId,
      userId: actor.userId,
      runId: helper.id,
    },
  });
  if (target.kind === "group") await touchGroupUpdatedAt(tx, target.groupId);
  const event = await appendEventInTransaction(tx, {
    spaceId: actor.spaceId,
    threadId: target.threadId,
    botId: repliedBotId,
    type: "thread.message.created",
    payload: {
      messageId: message.id,
      seq: message.seq,
      role: "user",
      blocks,
      author,
      runIds: [helper.id],
      replyToMessageId,
      replyQuote,
      replyPreview,
    },
  });
  return { message, runs: [helper], routineRuns: [], eventSeq: event.seq };
}
