import type { MessageBlock } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, displayName, matchesAppConnection } from "@rakazo/core";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  otherMembersRuns,
  readMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { DEFAULT_CONNECTOR_ID } from "../../integrations/connector-registry.js";
import { postMcpReconnectCard } from "../../mcp/mcp-reconnect-card.js";
import { MCP_OAUTH_REAUTH_MESSAGE } from "../../mcp/oauth/mcp-oauth-refresh-reconciler.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import { notifyRun } from "../lifecycle/run-notifications.js";
import { wakeRun } from "../wakeups/wake-run.js";
import type { ConnectedRun, RunRecords, SavedTurn } from "./run-assembly-records.js";

const RECENT_MESSAGES = 50;
const REAUTH_HEALTH_PATTERN = /\b(expired|reconnect|re-auth|reauth|invalid_grant)\b/i;

export function needsReauthHealthMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  return message === MCP_OAUTH_REAUTH_MESSAGE || REAUTH_HEALTH_PATTERN.test(message);
}

function extractSourceText(sourceMessage: RunRecords["sourceMessage"]): string {
  if (!sourceMessage) return "";
  const { blocks } = readMessageBlocks(sourceMessage);
  return blocks
    .flatMap((block) => (block.kind === "text" && typeof block.text === "string" ? [block.text] : []))
    .join(" ")
    .toLowerCase();
}

function matchesSourceText(sourceTextLower: string, ...candidates: Array<string | null | undefined>): boolean {
  if (!sourceTextLower) return false;
  return candidates.some((candidate) => {
    const normalized = candidate?.trim().toLowerCase();
    return Boolean(normalized && sourceTextLower.includes(normalized));
  });
}

type PreflightMcpServer = {
  id: string;
  name: string;
  transport: string;
  endpoint: string | null;
  healthMessage: string | null;
  allBots?: boolean;
  assignments?: Array<{ botId: string }>;
};

async function findBrokenMcpServers(
  hold: RunHold,
  isRoutine: boolean,
  sourceTextLower: string,
): Promise<PreflightMcpServer[]> {
  const { deps, run } = hold;
  if (typeof deps.prisma.mcpServer?.findMany !== "function") return [];

  let organizationId: string | null = null;
  if (typeof deps.prisma.space?.findUnique === "function") {
    const space = await deps.prisma.space.findUnique({
      where: { id: run.spaceId },
      select: { organizationId: true },
    });
    organizationId = space?.organizationId ?? null;
  }

  const servers = (await deps.prisma.mcpServer.findMany({
    where: {
      enabled: true,
      healthStatus: "error",
      OR: [
        {
          userId: run.userId,
          OR: [
            { spaceId: run.spaceId },
            { allSpaces: true },
            { availableIn: { some: { spaceId: run.spaceId } } },
          ],
        },
        ...(organizationId
          ? [
              {
                organizationId,
                OR: [
                  { organizationWide: true },
                  { organizationSpaces: { some: { spaceId: run.spaceId } } },
                ],
              },
            ]
          : []),
      ],
      AND: [
        {
          OR: [
            { allBots: true },
            { assignments: { some: { botId: run.botId, spaceId: run.spaceId, userId: run.userId } } },
          ],
        },
      ],
    },
    select: {
      id: true,
      name: true,
      transport: true,
      endpoint: true,
      healthMessage: true,
      allBots: true,
      assignments: {
        where: { botId: run.botId, spaceId: run.spaceId, userId: run.userId },
        select: { botId: true },
      },
    },
  })) as PreflightMcpServer[];

  return servers.filter((server) => {
    if (!needsReauthHealthMessage(server.healthMessage)) return false;
    const isAssigned = (server.assignments?.length ?? 0) > 0;
    const isBoxWide = Boolean(server.allBots);
    if (isRoutine) return isAssigned || isBoxWide;
    return isAssigned || (isBoxWide && matchesSourceText(sourceTextLower, server.name));
  });
}

async function postConnectionReconnectCard(
  hold: RunHold,
  botName: string,
  conn: RunRecords["storedConnections"][number],
): Promise<boolean> {
  const { deps, run } = hold;
  if (!deps.events.pauseRunForInput) return false;

  const label = conn.displayName || conn.provider;
  const block: MessageBlock = {
    kind: "app_connect",
    connectorId: conn.connectorId,
    provider: conn.provider,
    name: label,
    description: `Reconnect ${label} to continue.`,
    logo: null,
    status: "pending",
  };

  const committed = await deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${run.threadId} FOR UPDATE`;
    const nonce = `preflight-connect:${conn.id}:${run.id}`;
    const replayed = await tx.message.findFirst({
      where: { threadId: run.threadId, clientNonce: nonce },
      select: { id: true },
    });
    if (replayed) return null;
    const recent = await tx.message.findMany({
      where: { threadId: run.threadId },
      select: { id: true, runId: true, blocks: true },
      orderBy: { createdAt: "desc" },
      take: RECENT_MESSAGES,
    });
    const others = await otherMembersRuns(tx, run.threadId, run.userId, recent);
    for (const message of recent) {
      if (message.runId && others.has(message.runId)) continue;
      const { blocks, intact } = readMessageBlocks(message);
      const card = blocks.find((candidate) =>
        matchesAppConnection(candidate, conn.connectorId, conn.provider, DEFAULT_CONNECTOR_ID),
      );
      if (card) {
        if (card.status !== "connected") return null;
        break;
      }
      if (!intact) return null;
    }
    const message = await createThreadMessageInTransaction(tx, {
      threadId: run.threadId,
      botId: run.botId,
      runId: run.id,
      role: "bot",
      blocks: [block],
      clientNonce: nonce,
    });
    return appendEventInTransaction(tx, {
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      runId: run.id,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks: [block] },
    });
  }, THREAD_LOCK_TRANSACTION_OPTIONS);

  if (!committed) return false;

  await deps.events.notify(
    run.threadId,
    committed.seq,
    committed.firstResponse ? run.id : undefined,
  );
  const paused = await deps.events.pauseRunForInput({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId: run.id,
    attemptId: hold.attempt.id,
    leaseOwner: hold.workerId,
    leaseFence: hold.fence,
    blocks: [],
  });
  if (paused && deps.jobs && paused.continuationRunId) {
    await wakeRun(deps.jobs, paused.continuationRunId);
  }
  await notifyRun(
    deps,
    {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: run.botId,
      threadId: run.threadId,
      trigger: run.trigger,
      routineId: run.routineId,
      sourceMessageId: run.sourceMessageId,
    },
    {
      kind: "help",
      title: `${displayName(botName, "Bot")} needs you to reconnect ${label}`,
      body: `Reconnect ${label} to continue.`,
      botId: run.botId,
      threadId: run.threadId,
    },
  );
  return true;
}

/**
 * Turn-0 preflight check for expired MCP servers and broken managed app connections.
 * Posts a reconnect card, pauses the run for input, and notifies the user before starting
 * a model stream or booting a computer.
 */
export async function preflightRunCredentials(
  hold: RunHold,
  parts: { saved: SavedTurn; records: RunRecords; connected: ConnectedRun },
): Promise<{ paused: boolean }> {
  if (parts.saved.storedTurnCheckpoint) return { paused: false };
  const { trigger } = hold.run;
  if (
    trigger === "created" ||
    trigger === "check_in" ||
    trigger === BACKGROUND_HELPER_TRIGGER
  ) {
    return { paused: false };
  }
  if (!hold.deps.events.notify || !hold.deps.events.pauseRunForInput) {
    return { paused: false };
  }

  const isRoutine = trigger === "routine";
  const sourceTextLower = extractSourceText(parts.records.sourceMessage);

  const brokenServers = await findBrokenMcpServers(hold, isRoutine, sourceTextLower);
  for (const server of brokenServers) {
    const posted = await postMcpReconnectCard(
      hold.deps,
      { runId: hold.run.id, botId: hold.run.botId },
      server,
    );
    if (posted) return { paused: true };
  }

  const brokenConnections = parts.records.storedConnections.filter((conn) => {
    if (conn.status !== "error") return false;
    if (isRoutine) return true;
    return matchesSourceText(sourceTextLower, conn.provider, conn.displayName);
  });
  for (const conn of brokenConnections) {
    const posted = await postConnectionReconnectCard(hold, parts.records.bot.name, conn);
    if (posted) return { paused: true };
  }

  return { paused: false };
}
