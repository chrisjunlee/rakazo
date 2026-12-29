import type { JobPublisher, NotificationProvider } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { McpTransportSchema } from "@rakazo/contracts";
import { displayName } from "@rakazo/core";
import type { McpServer, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  otherMembersRuns,
  readMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { notifyRun } from "../runs/lifecycle/run-notifications.js";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import { McpReauthorizationRequiredError } from "./oauth/mcp-oauth-errors.js";

const RECENT_MESSAGES = 50;

type McpReconnectCardDeps = {
  prisma: PrismaClient;
  events: Pick<ThreadEvents, "notify"> &
    Partial<Pick<ThreadEvents, "publishChatAlert" | "pauseRunForInput">>;
  notifications?: NotificationProvider;
  jobs?: Pick<JobPublisher, "enqueue" | "enqueueIn">;
};

/** Whether a failure means the server's stored sign-in is gone and only the user can renew it. */
export function needsMcpReauthorization(error: unknown, depth = 0): boolean {
  if (depth > 5 || !(error instanceof Error)) return false;
  if (error instanceof McpReauthorizationRequiredError) return true;
  const inner = error instanceof AggregateError ? error.errors : [error.cause];
  return inner.some((cause) => needsMcpReauthorization(cause, depth + 1));
}

/**
 * After discovery loses a bot's own server inside a live run, leave its authorization card when
 * the cause is a sign-in only the user can renew, pause the run so it waits for auth, and notify
 * the user.
 */
export async function reportExpiredMcpSignIn(
  deps: {
    prisma: PrismaClient;
    events?: Partial<Pick<ThreadEvents, "notify" | "publishChatAlert" | "pauseRunForInput">>;
    notifications?: NotificationProvider;
    jobs?: Pick<JobPublisher, "enqueue" | "enqueueIn">;
  },
  context: { runId?: string; botId?: string; signal: AbortSignal },
  server: Pick<McpServer, "id" | "name" | "transport" | "endpoint">,
): Promise<void> {
  const events = deps.events;
  if (!events?.notify || context.signal.aborted || !context.runId || !context.botId) return;
  await bestEffort(
    "post the MCP reconnect card",
    postMcpReconnectCard(
      {
        prisma: deps.prisma,
        events: {
          notify: events.notify.bind(events),
          ...(events.publishChatAlert
            ? { publishChatAlert: events.publishChatAlert.bind(events) }
            : {}),
          ...(events.pauseRunForInput
            ? { pauseRunForInput: events.pauseRunForInput.bind(events) }
            : {}),
        },
        notifications: deps.notifications,
        jobs: deps.jobs,
      },
      { runId: context.runId, botId: context.botId },
      server,
    ),
  );
}

/**
 * Leave the chat's authorization card for an expired MCP server sign-in, pause the live run
 * via `pauseRunForInput` so it waits for auth rather than silently completing, and push-notify
 * the user via `notifyRun({ kind: "help" })`. One card per outage: while the newest card for the
 * server in the recent chat is still open, or the user answered it with Not now, no other is
 * posted. Only that member answers a card their run posted, so in a shared chat another member's
 * card does not count.
 */
export async function postMcpReconnectCard(
  deps: McpReconnectCardDeps,
  ids: { runId: string; botId: string },
  server: Pick<McpServer, "id" | "name" | "transport" | "endpoint">,
): Promise<boolean> {
  const found = await deps.prisma.run.findUnique({
    where: { id: ids.runId },
    select: {
      threadId: true,
      spaceId: true,
      userId: true,
      trigger: true,
      routineId: true,
      sourceMessageId: true,
      status: true,
      leaseOwner: true,
      leaseFence: true,
      bot: { select: { name: true } },
      attempts: {
        where: { status: "running" },
        orderBy: { startedAt: "desc" },
        take: 1,
        select: { id: true },
      },
    },
  });
  if (!found) return false;
  const run = { ...found, id: ids.runId, botId: ids.botId };
  const transport = McpTransportSchema.safeParse(server.transport);
  if (!transport.success) return false;
  const block: MessageBlock = {
    kind: "mcp_approval",
    name: server.name,
    serverId: server.id,
    transport: transport.data,
    endpoint: server.endpoint,
    needsOAuth: true,
    status: "pending",
  };
  const committed = await deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${run.threadId} FOR UPDATE`;
    const nonce = `mcp-reconnect:${server.id}:${run.id}`;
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
      const card = blocks.find(
        (candidate) => candidate.kind === "mcp_approval" && candidate.serverId === server.id,
      );
      // A connected card is an earlier outage the user already fixed; this is a new one.
      if (card?.kind === "mcp_approval") {
        if (card.status !== "connected") return null;
        break;
      }
      // A row that lost entries may have held the open card, so do not post another.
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
  const activeAttemptId = found.attempts?.[0]?.id;
  if (
    found.status === "running" &&
    found.leaseOwner &&
    found.leaseFence != null &&
    activeAttemptId &&
    deps.events.pauseRunForInput
  ) {
    const paused = await deps.events.pauseRunForInput({
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      runId: run.id,
      attemptId: activeAttemptId,
      leaseOwner: found.leaseOwner,
      leaseFence: found.leaseFence,
      blocks: [],
    });
    if (paused && deps.jobs && paused.continuationRunId) {
      await wakeRun(deps.jobs, paused.continuationRunId);
    }
  }
  await notifyRun(
    deps,
    {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: run.botId,
      threadId: run.threadId,
      trigger: found.trigger ?? "user",
      routineId: found.routineId,
      sourceMessageId: found.sourceMessageId,
    },
    {
      kind: "help",
      title: `${displayName(found.bot?.name ?? "", "Bot")} needs you to reconnect ${server.name}`,
      body: `Sign in to ${server.name} to continue.`,
      botId: run.botId,
      threadId: run.threadId,
    },
  );
  return true;
}
