import type { JobPublisher } from "@rakazo/adapter-kit";
import { wakeRun } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { connectedAppBlock, matchesAppConnection } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  changeMessageBlocks,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

type ResumeAuthRunsDeps = {
  prisma: PrismaClient;
  events: Pick<ThreadEvents, "notify">;
  jobs: Pick<JobPublisher, "enqueue">;
};

/**
 * Resume any `waiting_input` runs owned by `actor` that posted an `mcp_approval` card for
 * `serverId`, flipping any remaining pending cards to `connected` and waking each run.
 */
export async function resumeWaitingRunsForMcpServer(
  deps: ResumeAuthRunsDeps,
  actor: Actor,
  serverId: string,
): Promise<string[]> {
  const waiting = await deps.prisma.run.findMany({
    where: { spaceId: actor.spaceId, userId: actor.userId, status: "waiting_input" },
    select: { id: true, threadId: true, botId: true },
  });
  if (waiting.length === 0) return [];
  const waitingIds = waiting.map((run) => run.id);
  const messages = await deps.prisma.message.findMany({
    where: {
      runId: { in: waitingIds },
      blocks: { array_contains: [{ kind: "mcp_approval" }] },
    },
    select: { id: true, threadId: true, botId: true, runId: true, blocks: true },
  });
  const matched = messages.filter((message) =>
    storedMessageBlocks(message).some(
      (block) =>
        block.kind === "mcp_approval" &&
        block.serverId === serverId &&
        block.status !== "dismissed",
    ),
  );
  if (matched.length === 0) return [];
  const runIds = [...new Set(matched.map((message) => message.runId).filter(Boolean))] as string[];
  const threadIds = [...new Set(matched.map((message) => message.threadId))].sort();
  const committed = await deps.prisma.$transaction(async (tx) => {
    for (const threadId of threadIds) {
      await tx.$executeRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
    }
    const events: { threadId: string; seq: number }[] = [];
    for (const message of matched) {
      const next = changeMessageBlocks(message, (block) =>
        block.kind === "mcp_approval" &&
        block.serverId === serverId &&
        block.status !== "connected" &&
        block.status !== "dismissed"
          ? { ...block, status: "connected" as const }
          : block,
      );
      if (!next) continue;
      await tx.message.update({ where: { id: message.id }, data: { blocks: next.stored } });
      if (!message.botId) continue;
      const event = await appendEventInTransaction(tx, {
        spaceId: actor.spaceId,
        threadId: message.threadId,
        botId: message.botId,
        type: "thread.message.updated",
        payload: { messageId: message.id, role: "bot", blocks: next.blocks },
      });
      events.push({ threadId: message.threadId, seq: event.seq });
    }
    const resumedRunIds: string[] = [];
    for (const runId of runIds) {
      const updated = await tx.run.updateMany({
        where: {
          id: runId,
          spaceId: actor.spaceId,
          userId: actor.userId,
          status: "waiting_input",
        },
        data: { status: "queued", leaseOwner: null, leaseExpiresAt: null, wakeAt: null },
      });
      if (updated.count === 1) resumedRunIds.push(runId);
    }
    return { events, resumedRunIds };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  for (const event of committed.events) {
    await bestEffort(
      "notify connected MCP approval card",
      deps.events.notify(event.threadId, event.seq),
    );
  }
  for (const runId of committed.resumedRunIds) {
    await wakeRun(deps.jobs, runId);
  }
  return committed.resumedRunIds;
}

/**
 * Resume any `waiting_input` runs owned by `actor` that posted a pending `app_connect` card for
 * `(connectorId, provider)`, flipping those cards to `connected` and waking each run.
 */
export async function resumeWaitingRunsForApp(
  deps: ResumeAuthRunsDeps,
  actor: Actor,
  input: {
    connectorId: string;
    provider: string;
    defaultConnectorId: string;
    organizationConnectionId?: string;
  },
): Promise<string[]> {
  const waiting = await deps.prisma.run.findMany({
    where: { spaceId: actor.spaceId, userId: actor.userId, status: "waiting_input" },
    select: { id: true, threadId: true, botId: true },
  });
  if (waiting.length === 0) return [];
  const waitingIds = waiting.map((run) => run.id);
  const messages = await deps.prisma.message.findMany({
    where: {
      runId: { in: waitingIds },
      blocks: { array_contains: [{ kind: "app_connect" }] },
    },
    select: { id: true, threadId: true, botId: true, runId: true, blocks: true },
  });
  const matched = messages.filter((message) =>
    storedMessageBlocks(message).some(
      (block) =>
        matchesAppConnection(block, input.connectorId, input.provider, input.defaultConnectorId) &&
        block.status === "pending" &&
        block.organizationConnectionId === input.organizationConnectionId,
    ),
  );
  if (matched.length === 0) return [];
  const runIds = [...new Set(matched.map((message) => message.runId).filter(Boolean))] as string[];
  const threadIds = [...new Set(matched.map((message) => message.threadId))].sort();
  const committed = await deps.prisma.$transaction(async (tx) => {
    for (const threadId of threadIds) {
      await tx.$executeRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
    }
    const events: { threadId: string; seq: number }[] = [];
    for (const message of matched) {
      const next = changeMessageBlocks(message, (block) => {
        if (
          block.kind === "app_connect" &&
          block.organizationConnectionId !== input.organizationConnectionId
        )
          return block;
        return connectedAppBlock(
          block,
          input.connectorId,
          input.provider,
          input.defaultConnectorId,
        );
      });
      if (!next) continue;
      await tx.message.update({ where: { id: message.id }, data: { blocks: next.stored } });
      if (!message.botId) continue;
      const event = await appendEventInTransaction(tx, {
        spaceId: actor.spaceId,
        threadId: message.threadId,
        botId: message.botId,
        type: "thread.message.updated",
        payload: { messageId: message.id, role: "bot", blocks: next.blocks },
      });
      events.push({ threadId: message.threadId, seq: event.seq });
    }
    const resumedRunIds: string[] = [];
    for (const runId of runIds) {
      const updated = await tx.run.updateMany({
        where: {
          id: runId,
          spaceId: actor.spaceId,
          userId: actor.userId,
          status: "waiting_input",
        },
        data: { status: "queued", leaseOwner: null, leaseExpiresAt: null, wakeAt: null },
      });
      if (updated.count === 1) resumedRunIds.push(runId);
    }
    return { events, resumedRunIds };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  for (const event of committed.events) {
    await bestEffort("notify connected app card", deps.events.notify(event.threadId, event.seq));
  }
  for (const runId of committed.resumedRunIds) {
    await wakeRun(deps.jobs, runId);
  }
  return committed.resumedRunIds;
}
