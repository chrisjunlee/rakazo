import { createAdapterContext, runJobKey } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { assertEditableBotInSpace, IsolationError } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { RouterDeps } from "../router.js";
import { purgeClearedThreadMemory } from "./thread-memory.js";
import { resolveThreadTarget } from "./thread-target.js";

interface DeleteMessagesOps {
  resolveThreadTarget?: typeof resolveThreadTarget;
  assertEditableBotInSpace?: typeof assertEditableBotInSpace;
  purgeClearedThreadMemory?: typeof purgeClearedThreadMemory;
}

export async function deleteMessagesFromThread(
  deps: Pick<RouterDeps, "prisma" | "events" | "jobs" | "artifacts" | "memoryProviders">,
  actor: Actor,
  input: { botId?: string; groupId?: string; sideThreadId?: string },
  messageIds: readonly string[],
  ops?: DeleteMessagesOps,
) {
  const resolveTarget = ops?.resolveThreadTarget ?? resolveThreadTarget;
  const assertEditable = ops?.assertEditableBotInSpace ?? assertEditableBotInSpace;
  const purgeMemory = ops?.purgeClearedThreadMemory ?? purgeClearedThreadMemory;

  const target = await resolveTarget(deps.prisma, actor, input);
  const contextBotId = target.kind === "bot" ? target.botId : target.memberBotIds[0];
  if (!contextBotId) throw new IsolationError();
  const memberUserId =
    target.kind === "bot" && target.bot.thread?.memberUserId
      ? target.bot.thread.memberUserId
      : undefined;
  let onlyAuthorUserId: string | undefined;
  if (target.kind === "bot" && !memberUserId) {
    try {
      await assertEditable(deps.prisma, actor, target.botId);
    } catch (error) {
      if (error instanceof ClientError && error.code === "FORBIDDEN") {
        onlyAuthorUserId = actor.userId;
      } else {
        throw error;
      }
    }
  }
  const { deletedIds, cancelledRunIds, removedStorageKeys, invalidatedCompactionGeneration } =
    await deps.events.deleteMessages({
      spaceId: actor.spaceId,
      threadId: target.threadId,
      botId: contextBotId,
      ...(target.kind === "group" ? { groupId: target.groupId } : {}),
      ...(memberUserId ? { memberUserId } : {}),
      ...(input.sideThreadId ? { sideChat: true } : {}),
      messageIds,
      ...(onlyAuthorUserId ? { onlyAuthorUserId } : {}),
    });
  await Promise.all(
    cancelledRunIds.map((runId) =>
      bestEffort("cancel job for deleted message run", deps.jobs.cancel(runJobKey(runId))),
    ),
  );
  if (removedStorageKeys.length > 0) {
    const removal = createAdapterContext(
      actor,
      contextBotId,
      `thread-delete-messages:${target.threadId}`,
    );
    await Promise.all(
      removedStorageKeys.map((storageKey) =>
        bestEffort(
          "remove step screenshot for deleted message",
          deps.artifacts.remove(storageKey, removal),
        ),
      ),
    );
  }
  if (invalidatedCompactionGeneration !== null && !memberUserId) {
    await purgeMemory(deps, actor, target, invalidatedCompactionGeneration);
  }
  return { ok: true as const, deletedIds };
}
