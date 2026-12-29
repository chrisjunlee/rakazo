import type { Actor } from "@rakazo/contracts";
import { IsolationError } from "@rakazo/db";
import type { RouterDeps } from "../router.js";
import { purgeClearedThreadMemory } from "./thread-memory.js";
import { resolveThreadTarget } from "./thread-target.js";

interface EditMessageOps {
  resolveThreadTarget?: typeof resolveThreadTarget;
  purgeClearedThreadMemory?: typeof purgeClearedThreadMemory;
}

export async function editMessageInThread(
  deps: Pick<RouterDeps, "prisma" | "events" | "jobs" | "memoryProviders">,
  actor: Actor,
  input: {
    botId?: string;
    groupId?: string;
    sideThreadId?: string;
    messageId: string;
    text: string;
  },
  ops?: EditMessageOps,
) {
  const resolveTarget = ops?.resolveThreadTarget ?? resolveThreadTarget;
  const purgeMemory = ops?.purgeClearedThreadMemory ?? purgeClearedThreadMemory;

  const target = await resolveTarget(deps.prisma, actor, input);
  const contextBotId = target.kind === "bot" ? target.botId : target.memberBotIds[0];
  if (!contextBotId) throw new IsolationError();
  const memberUserId =
    target.kind === "bot" && target.bot.thread?.memberUserId
      ? target.bot.thread.memberUserId
      : undefined;

  const { editedAt, blocks, invalidatedCompactionGeneration } = await deps.events.editMessage({
    spaceId: actor.spaceId,
    threadId: target.threadId,
    botId: contextBotId,
    ...(target.kind === "group" ? { groupId: target.groupId } : {}),
    ...(memberUserId ? { memberUserId } : {}),
    ...(input.sideThreadId ? { sideChat: true } : {}),
    messageId: input.messageId,
    actorUserId: actor.userId,
    text: input.text,
  });

  if (invalidatedCompactionGeneration !== null && !memberUserId) {
    await purgeMemory(deps, actor, target, invalidatedCompactionGeneration);
  }

  return { ok: true as const, editedAt, blocks };
}
