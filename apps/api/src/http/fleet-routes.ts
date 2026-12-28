import type { JobPublisher, SandboxProvider } from "@rakazo/adapter-kit";
import { toComputerRef, wakeRun } from "@rakazo/adapters";
import type {
  Actor,
  FleetBotSummary,
  FleetHelperStatus,
  FleetHelperSummary,
  FleetInboxItem,
  FleetInboxResolveItem,
  FleetOverview,
  FleetRunStatus,
} from "@rakazo/contracts";
import { FleetInboxResolveRequestSchema } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  fallbackProfilesAfterSwitch,
  hasUnseenCompletedRun,
  isApprovalAskBlock,
  UNSEEN_COMPLETED_RUN_EXCLUDED_TRIGGERS,
  STOPPED_HELPER_RESULT,
  validTimezoneOrUtc,
  wallClock,
  zonedDateTime,
} from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  answerToolQuestion,
  readVpnFallbackProfiles,
  resolveVpnSwitchPromptAtomic,
  runAsSystem,
  storedMessageBlocks,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import type { Hono } from "hono";
import type { SupervisorVpnEnv } from "../computer-vpn.js";
import {
  assertVpnProfilesVisible,
  bridgeNameForHomeKey,
  buildBotVpnStatus,
  fetchSupervisorVpnStatus,
  setSupervisorHomeVpn,
} from "../computer-vpn.js";
import { answerComputerRequest } from "../computers/computer-control.js";
import type { RouterDeps } from "../router.js";
import { crossSiteCookieRequest } from "./rpc-route.js";

const PREVIEW_CACHE_TTL_MS = 900;
const PREVIEW_CACHE_MAX_ENTRIES = 128;
const HELPER_RECENT_WINDOW_MS = 15 * 60 * 1000;
const HELPER_QUERY_LIMIT = 100;
const MAX_HELPERS_PER_BOT = 12;

interface CachedPreview {
  contentType: string;
  bytes: Uint8Array;
  fetchedAt: number;
}

interface FleetRoutesDeps {
  prisma: PrismaClient;
  sandbox: SandboxProvider;
  events: ThreadEvents;
  jobs: JobPublisher;
  env: Partial<SupervisorVpnEnv> & Parameters<typeof crossSiteCookieRequest>[1];
  routerDeps: RouterDeps;
  sessionActor: (request: Request) => Promise<Actor | null>;
}

async function authorizedSpaces(
  prisma: PrismaClient,
  userId: string,
  requestedSpaceId?: string,
): Promise<Map<string, string>> {
  const memberships = await runAsSystem("fleet.authorized_spaces", () =>
    prisma.spaceMember.findMany({
      where: {
        userId,
        ...(requestedSpaceId ? { spaceId: requestedSpaceId } : {}),
      },
      select: { spaceId: true, space: { select: { id: true, name: true } } },
    }),
  );
  const map = new Map<string, string>();
  for (const row of memberships) {
    if (row.space) map.set(row.space.id, row.space.name);
  }
  return map;
}

function classifyRunStatus(
  activeStatuses: readonly string[],
  hasFailedLatest: boolean,
): FleetRunStatus {
  if (activeStatuses.includes("waiting_takeover")) return "waiting_takeover";
  if (activeStatuses.includes("waiting_input")) return "waiting_input";
  if (activeStatuses.some((s) => s === "running" || s === "leased" || s === "queued")) {
    return "working";
  }
  return hasFailedLatest ? "failed" : "idle";
}

function classifyHelperStatus(
  runStatus: string,
  subagent?: { status: string; result?: string },
): FleetHelperStatus {
  if (runStatus === "waiting_input" || runStatus === "waiting_takeover") return "blocked";
  if (runStatus === "queued" || runStatus === "leased" || runStatus === "running") {
    return "running";
  }
  if (runStatus === "cancelled") return "stopped";
  if (subagent?.status === "failed" && subagent.result === STOPPED_HELPER_RESULT) {
    return "stopped";
  }
  if (runStatus === "failed" || subagent?.status === "failed") return "failed";
  return "done";
}

function toFleetVpnState(state: string | undefined): "off" | "vpn" | "blocked" | "fallback" | null {
  if (!state) return null;
  if (state === "vpn" || state === "blocked" || state === "fallback") return state;
  return "off";
}

function startOfDayInTimezone(timezone: string, now = new Date()): Date {
  const localDay = wallClock(now, timezone).slice(0, 10);
  return (
    zonedDateTime(localDay, timezone) ??
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  );
}

export function mountFleetRoutes(app: Hono, deps: FleetRoutesDeps): void {
  const previewCache = new Map<string, CachedPreview>();

  const requireActor = async (request: Request): Promise<Actor | null> =>
    deps.sessionActor(request);

  app.get("/api/fleet/overview", async (c) => {
    const actor = await requireActor(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const spaceFilter = c.req.query("spaceId")?.trim() || undefined;
    const requestedTz = c.req.query("tz")?.trim() || undefined;
    const spaces = await authorizedSpaces(deps.prisma, actor.userId, spaceFilter);
    const spaceIds = [...spaces.keys()];
    if (spaceIds.length === 0) {
      const empty: FleetOverview = {
        generatedAt: new Date().toISOString(),
        summary: {
          totalBots: 0,
          workingCount: 0,
          needsAttentionCount: 0,
          vpnAlertsCount: 0,
          todayCostUsd: 0,
          todayCostComplete: true,
          todayTimezone: validTimezoneOrUtc(requestedTz ?? "UTC"),
        },
        bots: [],
      };
      return c.json(empty);
    }

    const supervisorVpnEnv =
      deps.env.sandboxProvider !== undefined
        ? {
            sandboxProvider: deps.env.sandboxProvider,
            sandboxSupervisorUrl: deps.env.sandboxSupervisorUrl,
            sandboxSupervisorToken: deps.env.sandboxSupervisorToken,
          }
        : undefined;

    const member =
      !requestedTz && typeof deps.prisma.user?.findUnique === "function"
        ? await runAsSystem("fleet.overview.timezone", () =>
            deps.prisma.user.findUnique({
              where: { id: actor.userId },
              select: { timezone: true },
            }),
          )
        : null;
    const timezone = validTimezoneOrUtc(requestedTz ?? member?.timezone ?? "UTC");
    const dayStart = startOfDayInTimezone(timezone);
    const [bots, activeRuns, todayUsage, pendingVpnPrompts, vpnStatus] = await Promise.all([
      runAsSystem("fleet.overview.bots", () =>
        deps.prisma.bot.findMany({
          where: { spaceId: { in: spaceIds }, archivedAt: null },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          select: {
            id: true,
            spaceId: true,
            name: true,
            description: true,
            color: true,
            modelId: true,
            updatedAt: true,
            thread: { select: { id: true, nextMessageSeq: true } },
            computer: {
              select: {
                id: true,
                scope: true,
                homeKey: true,
                state: true,
                vpnProfile: true,
                vpnLocked: true,
                vpnFallbackProfiles: true,
                vpnAutoFallback: true,
              },
            },
          },
        }),
      ),
      runAsSystem("fleet.overview.runs", () =>
        deps.prisma.run.findMany({
          where: {
            spaceId: { in: spaceIds },
            status: { in: [...ACTIVE_RUN_STATUSES] },
          },
          orderBy: [{ createdAt: "desc" }],
          select: { id: true, botId: true, status: true, trigger: true },
        }),
      ),
      runAsSystem("fleet.overview.usage", () =>
        deps.prisma.usageRecord.groupBy({
          by: ["botId"],
          where: {
            spaceId: { in: spaceIds },
            createdAt: { gte: dayStart },
            botId: { not: null },
          },
          _sum: { costUsd: true },
          _count: { _all: true, costUsd: true },
        }),
      ),
      runAsSystem("fleet.overview.vpn_prompts", () =>
        deps.prisma.vpnSwitchPrompt.findMany({
          where: { spaceId: { in: spaceIds }, status: "pending" },
          select: { id: true, computerId: true, botId: true },
        }),
      ),
      fetchSupervisorVpnStatus(supervisorVpnEnv),
    ]);

    const threadIds = bots.flatMap((bot) => (bot.thread ? [bot.thread.id] : []));
    const [threadReads, completedRunRows] =
      threadIds.length > 0
        ? await Promise.all([
            runAsSystem("fleet.overview.reads", () =>
              deps.prisma.threadRead.findMany({
                where: { userId: actor.userId, threadId: { in: threadIds } },
                select: { threadId: true, unread: true, lastReadSeq: true },
              }),
            ),
            runAsSystem("fleet.overview.completed_runs", () =>
              deps.prisma.run.findMany({
                where: {
                  spaceId: { in: spaceIds },
                  threadId: { in: threadIds },
                  status: "completed",
                  completedAt: { not: null },
                  trigger: { notIn: [...UNSEEN_COMPLETED_RUN_EXCLUDED_TRIGGERS] },
                },
                orderBy: [{ completedAt: "desc" }, { id: "desc" }],
                distinct: ["threadId"],
                select: { id: true, threadId: true, completedAt: true },
              }),
            ),
          ])
        : [[], []];
    const readByThread = new Map(threadReads.map((row) => [row.threadId, row]));
    const readSeqByThread = new Map(threadReads.map((row) => [row.threadId, row.lastReadSeq]));
    const completedRunByThread = new Map<string, { id: string; completedAt: Date }>();
    for (const row of completedRunRows) {
      if (!(row.completedAt instanceof Date)) continue;
      if (!completedRunByThread.has(row.threadId)) {
        completedRunByThread.set(row.threadId, { id: row.id, completedAt: row.completedAt });
      }
    }
    const messageFilters: Array<
      { threadId: string; seq: number } | { threadId: string; runId: string }
    > = [];
    const messageThreadIds = new Set<string>();
    for (const read of threadReads) {
      if (read.lastReadSeq >= 0) {
        messageThreadIds.add(read.threadId);
        messageFilters.push({ threadId: read.threadId, seq: read.lastReadSeq });
      }
    }
    for (const [threadId, run] of completedRunByThread) {
      messageThreadIds.add(threadId);
      messageFilters.push({ threadId, runId: run.id });
    }
    const cursorMessages =
      messageFilters.length > 0 && typeof deps.prisma.message?.findMany === "function"
        ? await runAsSystem("fleet.overview.read_markers", () =>
            deps.prisma.message.findMany({
              where: { threadId: { in: [...messageThreadIds] }, OR: messageFilters },
              select: { threadId: true, seq: true, runId: true, createdAt: true },
            }),
          )
        : [];
    const lastReadAtByThread = new Map<string, Date>();
    const lastCompletedRunSeqByThread = new Map<string, number>();
    for (const message of cursorMessages) {
      const read = readByThread.get(message.threadId);
      if (read && message.seq === read.lastReadSeq && message.createdAt instanceof Date) {
        lastReadAtByThread.set(message.threadId, message.createdAt);
      }
      const completed = completedRunByThread.get(message.threadId);
      if (completed && message.runId === completed.id && typeof message.seq === "number") {
        const previous = lastCompletedRunSeqByThread.get(message.threadId);
        if (previous === undefined || message.seq > previous) {
          lastCompletedRunSeqByThread.set(message.threadId, message.seq);
        }
      }
    }

    const botIds = bots.map((bot) => bot.id);
    const nowMs = Date.now();
    const helperRecentCutoff = new Date(nowMs - HELPER_RECENT_WINDOW_MS);
    const unreadThreadIds = bots.flatMap((bot) => {
      if (!bot.thread) return [];
      const read = readByThread.get(bot.thread.id);
      if (!read) return [];
      const unreadBySeq =
        bot.thread.nextMessageSeq > 0 && read.lastReadSeq < bot.thread.nextMessageSeq - 1;
      return read.unread || unreadBySeq ? [bot.thread.id] : [];
    });
    const helperRuns =
      botIds.length > 0
        ? await runAsSystem("fleet.overview.helpers", () =>
            deps.prisma.run.findMany({
              where: {
                spaceId: { in: spaceIds },
                botId: { in: botIds },
                userId: actor.userId,
                trigger: BACKGROUND_HELPER_TRIGGER,
                OR: [
                  { status: { in: [...ACTIVE_RUN_STATUSES] } },
                  { completedAt: { gte: helperRecentCutoff } },
                  ...(unreadThreadIds.length > 0
                    ? [
                        {
                          completedAt: { not: null },
                          sourceMessage: { threadId: { in: unreadThreadIds } },
                        },
                      ]
                    : []),
                ],
              },
              orderBy: [{ createdAt: "desc" }],
              take: HELPER_QUERY_LIMIT,
              select: {
                id: true,
                botId: true,
                spaceId: true,
                threadId: true,
                sourceMessageId: true,
                status: true,
                trigger: true,
                startedAt: true,
                completedAt: true,
                createdAt: true,
                sourceMessage: {
                  select: {
                    id: true,
                    threadId: true,
                    seq: true,
                    blocks: true,
                    thread: {
                      select: {
                        reads: {
                          where: { userId: actor.userId },
                          select: { lastReadSeq: true, unread: true },
                        },
                      },
                    },
                  },
                },
              },
            }),
          )
        : [];
    const helpersByBot = new Map<string, FleetHelperSummary[]>();
    for (const run of helperRuns) {
      if (run.trigger !== BACKGROUND_HELPER_TRIGGER) continue;
      const list = helpersByBot.get(run.botId) ?? [];
      if (list.length >= MAX_HELPERS_PER_BOT) continue;
      const blocks = run.sourceMessage ? storedMessageBlocks(run.sourceMessage) : [];
      const subagent = blocks.find((block) => block.kind === "subagent");
      const status = classifyHelperStatus(run.status, subagent);
      const isActive = status === "running" || status === "blocked";
      const completedAt = run.completedAt ?? null;
      const recent = completedAt !== null && completedAt.getTime() >= helperRecentCutoff.getTime();
      const parentThreadId = run.sourceMessage?.threadId ?? run.threadId;
      const read =
        run.sourceMessage?.thread?.reads?.[0] ?? readByThread.get(parentThreadId) ?? undefined;
      const sourceSeq = typeof run.sourceMessage?.seq === "number" ? run.sourceMessage.seq : null;
      const unseen =
        !isActive &&
        completedAt !== null &&
        Boolean(read && (read.unread || (sourceSeq !== null && sourceSeq > read.lastReadSeq)));
      if (!isActive && !recent && !unseen) continue;
      const startedDate = run.startedAt ?? run.createdAt;
      list.push({
        runId: run.id,
        botId: run.botId,
        spaceId: run.spaceId,
        threadId: parentThreadId,
        sourceMessageId: run.sourceMessageId ?? run.sourceMessage?.id ?? null,
        agentId: subagent?.agentId ?? null,
        name: subagent?.name?.trim() || "Helper",
        task: subagent?.task ?? "",
        status,
        startedAt:
          subagent?.startedAt ?? (startedDate instanceof Date ? startedDate.toISOString() : null),
        completedAt: completedAt instanceof Date ? completedAt.toISOString() : null,
        unseen,
      });
      helpersByBot.set(run.botId, list);
    }

    const runsByBot = new Map<string, Array<{ id: string; status: string; trigger: string }>>();
    for (const run of activeRuns) {
      const list = runsByBot.get(run.botId) ?? [];
      list.push(run);
      runsByBot.set(run.botId, list);
    }
    const costByBot = new Map<string, number>();
    const costCompleteByBot = new Map<string, boolean>();
    let todayCostUsd = 0;
    let todayCostComplete = true;
    for (const row of todayUsage) {
      if (!row.botId) continue;
      const cost = Number(row._sum.costUsd ?? 0);
      costByBot.set(row.botId, cost);
      todayCostUsd += cost;
      const count = (row as { _count?: { _all?: number; costUsd?: number } })._count;
      const rowComplete =
        count === undefined || typeof count._all !== "number" || typeof count.costUsd !== "number"
          ? true
          : count.costUsd >= count._all;
      costCompleteByBot.set(row.botId, rowComplete);
      if (!rowComplete) todayCostComplete = false;
    }

    const promptCountByComputer = new Map<string, number>();
    for (const prompt of pendingVpnPrompts) {
      promptCountByComputer.set(
        prompt.computerId,
        (promptCountByComputer.get(prompt.computerId) ?? 0) + 1,
      );
    }

    let workingCount = 0;
    let needsAttentionCount = 0;
    let vpnAlertsCount = pendingVpnPrompts.length;
    const alertedComputerIds = new Set<string>();

    const botSummaries: FleetBotSummary[] = bots.map((bot) => {
      const botRuns = runsByBot.get(bot.id) ?? [];
      const runStatus = classifyRunStatus(
        botRuns.map((r) => r.status),
        false,
      );
      const pendingApprovalsCount = botRuns.filter(
        (r) => r.status === "waiting_input" || r.status === "waiting_takeover",
      ).length;
      if (runStatus === "working") workingCount += 1;
      if (pendingApprovalsCount > 0) needsAttentionCount += 1;

      const vpnInfo =
        vpnStatus.supported && bot.computer
          ? buildBotVpnStatus(
              bot.id,
              bot.computer,
              vpnStatus.bridges[bridgeNameForHomeKey(bot.computer.homeKey)],
              vpnStatus.hostIp,
              vpnStatus.hostCountry,
            )
          : null;
      if (
        bot.computer &&
        vpnInfo &&
        (vpnInfo.state === "blocked" || vpnInfo.state === "fallback") &&
        (promptCountByComputer.get(bot.computer.id) ?? 0) === 0 &&
        !alertedComputerIds.has(bot.computer.id)
      ) {
        alertedComputerIds.add(bot.computer.id);
        vpnAlertsCount += 1;
      }

      const nextSeq = bot.thread?.nextMessageSeq ?? 0;
      const readRow = bot.thread ? readByThread.get(bot.thread.id) : undefined;
      const readSeq = bot.thread ? readSeqByThread.get(bot.thread.id) : undefined;
      const unreadCount =
        readSeq === undefined || nextSeq === 0 ? 0 : Math.max(0, nextSeq - 1 - readSeq);
      const completedRun = bot.thread ? completedRunByThread.get(bot.thread.id) : undefined;
      const lastReadAt = bot.thread ? (lastReadAtByThread.get(bot.thread.id) ?? null) : null;
      const lastCompletedRunSeq = bot.thread
        ? (lastCompletedRunSeqByThread.get(bot.thread.id) ?? null)
        : null;
      const unread = readRow?.unread === true;
      const botHelpers = helpersByBot.get(bot.id);

      return {
        botId: bot.id,
        spaceId: bot.spaceId,
        spaceName: spaces.get(bot.spaceId) ?? "Space",
        threadId: bot.thread?.id ?? null,
        name: bot.name,
        description: bot.description ?? null,
        color: bot.color ?? null,
        avatarArtifactId: null,
        modelId: bot.modelId ?? null,
        computerId: bot.computer?.id ?? null,
        computerMode: bot.computer
          ? bot.computer.scope === "dedicated"
            ? "dedicated"
            : "team"
          : null,
        computerState: bot.computer?.state ?? null,
        runStatus,
        activeRunId: botRuns[0]?.id ?? null,
        activeRunTrigger: botRuns[0]?.trigger ?? null,
        unreadCount,
        lastCompletedRunAt: completedRun?.completedAt.toISOString() ?? null,
        lastReadAt: lastReadAt?.toISOString() ?? null,
        hasUnseenCompletedRun: hasUnseenCompletedRun({
          unread,
          lastCompletedRunAt: completedRun?.completedAt ?? null,
          lastCompletedRunSeq,
          lastReadSeq: readRow?.lastReadSeq ?? null,
          lastReadAt,
        }),
        pendingApprovalsCount,
        todayCostUsd: Number((costByBot.get(bot.id) ?? 0).toFixed(6)),
        todayCostComplete: costCompleteByBot.get(bot.id) ?? true,
        vpnState: toFleetVpnState(vpnInfo?.state),
        vpnProfile: vpnInfo?.vpnProfile ?? null,
        vpnCountry: vpnInfo?.exitCountry ?? null,
        vpnExitIp: vpnInfo?.exitIp ?? null,
        vpnLocked: vpnInfo?.vpnLocked ?? false,
        ...(botHelpers && botHelpers.length > 0 ? { helpers: botHelpers } : {}),
        updatedAt: bot.updatedAt.toISOString(),
      };
    });

    const overview: FleetOverview = {
      generatedAt: new Date().toISOString(),
      summary: {
        totalBots: botSummaries.length,
        workingCount,
        needsAttentionCount,
        vpnAlertsCount,
        todayCostUsd: Number(todayCostUsd.toFixed(6)),
        todayCostComplete,
        todayTimezone: timezone,
      },
      bots: botSummaries,
    };
    return c.json(overview);
  });

  app.get("/api/fleet/inbox", async (c) => {
    const actor = await requireActor(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const spaceFilter = c.req.query("spaceId")?.trim() || undefined;
    const spaces = await authorizedSpaces(deps.prisma, actor.userId, spaceFilter);
    const spaceIds = [...spaces.keys()];
    if (spaceIds.length === 0) return c.json({ items: [] });

    const [waitingRuns, vpnPrompts] = await Promise.all([
      runAsSystem("fleet.inbox.runs", () =>
        deps.prisma.run.findMany({
          where: {
            spaceId: { in: spaceIds },
            status: { in: ["waiting_input", "waiting_takeover"] },
          },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            spaceId: true,
            botId: true,
            threadId: true,
            status: true,
            createdAt: true,
            bot: { select: { name: true } },
            thread: { select: { groupId: true } },
          },
        }),
      ),
      runAsSystem("fleet.inbox.vpn_prompts", () =>
        deps.prisma.vpnSwitchPrompt.findMany({
          where: { spaceId: { in: spaceIds }, status: "pending" },
          orderBy: { createdAt: "desc" },
          include: {
            computer: {
              select: {
                bots: { where: { archivedAt: null }, take: 1, select: { id: true, name: true } },
              },
            },
          },
        }),
      ),
    ]);

    const waitingInputRunIds = waitingRuns
      .filter((run) => run.status === "waiting_input")
      .map((run) => run.id);
    const waitingMessages =
      waitingInputRunIds.length > 0
        ? await runAsSystem("fleet.inbox.messages", () =>
            deps.prisma.message.findMany({
              where: { runId: { in: waitingInputRunIds }, role: "bot" },
              orderBy: { seq: "desc" },
              select: { id: true, runId: true, threadId: true, blocks: true, createdAt: true },
            }),
          )
        : [];

    const items: FleetInboxItem[] = [];
    const seenApprovalMsgIds = new Set<string>();
    const runById = new Map(waitingRuns.map((run) => [run.id, run]));

    for (const message of waitingMessages) {
      if (!message.runId) continue;
      const run = runById.get(message.runId);
      if (!run) continue;
      const blocks = storedMessageBlocks(message);
      for (const block of blocks) {
        if (block.kind === "ask" && block.status !== "answered") {
          if (seenApprovalMsgIds.has(message.id)) continue;
          seenApprovalMsgIds.add(message.id);
          const isApproval = isApprovalAskBlock(block);
          items.push({
            id: `ask:${message.id}`,
            kind: "approval",
            spaceId: run.spaceId,
            spaceName: spaces.get(run.spaceId) ?? "Space",
            botId: run.botId,
            botName: run.bot.name,
            groupId: run.thread?.groupId ?? null,
            threadId: message.threadId,
            runId: run.id,
            messageId: message.id,
            promptId: null,
            title: block.text,
            detail: block.detail ?? null,
            createdAt: message.createdAt.toISOString(),
            actions: isApproval
              ? [
                  { id: "approve", label: "Approve", variant: "primary" },
                  { id: "deny", label: "Deny", variant: "danger" },
                ]
              : (block.actions ?? []).map((a, idx) => ({
                  id: a.id,
                  label: a.label,
                  variant: idx === 0 ? "primary" : "default",
                })),
            metadata: {
              approvalEffectId: block.approvalEffectId ?? null,
              isApproval,
            },
          });
        } else if (block.kind === "tool_question" && block.status === "pending") {
          items.push({
            id: `tool_question:${message.id}`,
            kind: "tool_question",
            spaceId: run.spaceId,
            spaceName: spaces.get(run.spaceId) ?? "Space",
            botId: run.botId,
            botName: run.bot.name,
            groupId: run.thread?.groupId ?? null,
            threadId: message.threadId,
            runId: run.id,
            messageId: message.id,
            promptId: null,
            title: `${block.question.source}: ${block.question.message}`,
            detail: null,
            createdAt: message.createdAt.toISOString(),
            actions: [
              { id: "approve", label: "Submit", variant: "primary" },
              { id: "decline", label: "Decline", variant: "danger" },
            ],
            metadata: { fields: block.question.fields },
          });
        }
      }
    }

    for (const run of waitingRuns) {
      if (run.status !== "waiting_takeover") continue;
      items.push({
        id: `takeover:${run.id}`,
        kind: "takeover",
        spaceId: run.spaceId,
        spaceName: spaces.get(run.spaceId) ?? "Space",
        botId: run.botId,
        botName: run.bot.name,
        groupId: run.thread?.groupId ?? null,
        threadId: run.threadId,
        runId: run.id,
        messageId: null,
        promptId: null,
        title: `${run.bot.name} requested computer takeover`,
        detail: "Take control of the computer screen, then mark done or skip.",
        createdAt: run.createdAt.toISOString(),
        actions: [
          { id: "done", label: "Mark done", variant: "primary" },
          { id: "skip", label: "Skip", variant: "default" },
        ],
      });
    }

    for (const prompt of vpnPrompts) {
      const bot = prompt.computer.bots[0] ?? null;
      items.push({
        id: `vpn_switch:${prompt.id}`,
        kind: "vpn_switch",
        spaceId: prompt.spaceId,
        spaceName: spaces.get(prompt.spaceId) ?? "Space",
        botId: prompt.botId ?? bot?.id ?? null,
        botName: bot?.name ?? null,
        groupId: null,
        threadId: null,
        runId: null,
        messageId: null,
        promptId: prompt.id,
        title: `VPN "${prompt.failedProfile}" disconnected`,
        detail: prompt.suggestedProfile
          ? `Switch to fallback "${prompt.suggestedProfile}"${prompt.failureReason ? ` (${prompt.failureReason})` : ""}`
          : (prompt.failureReason ?? "Choose a working fallback VPN"),
        createdAt: prompt.createdAt.toISOString(),
        actions: [
          ...(prompt.suggestedProfile
            ? [
                {
                  id: "switch",
                  label: `Switch to ${prompt.suggestedProfile}`,
                  variant: "primary" as const,
                },
              ]
            : []),
          { id: "decline", label: "Keep Kill Switch", variant: "default" },
        ],
        metadata: {
          computerId: prompt.computerId,
          failedProfile: prompt.failedProfile,
          suggestedProfile: prompt.suggestedProfile,
        },
      });
    }

    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return c.json({ items });
  });

  app.post("/api/fleet/inbox/resolve", async (c) => {
    if (crossSiteCookieRequest(c.req.raw, deps.env)) {
      return c.json({ error: "Request origin is not allowed." }, 403);
    }
    const actor = await requireActor(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const body = await bestEffort("parse fleet inbox resolve request", c.req.json());
    const parsed = FleetInboxResolveRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid resolve payload", issues: parsed.error.issues }, 400);
    }
    const batch: FleetInboxResolveItem[] =
      "items" in parsed.data ? parsed.data.items : [parsed.data];
    const spaces = await authorizedSpaces(deps.prisma, actor.userId);

    let resolved = 0;
    const failed: Array<{ id: string; error: string }> = [];

    for (const item of batch) {
      const itemId =
        item.id ?? `${item.kind}:${item.messageId ?? item.runId ?? item.promptId ?? "unknown"}`;
      if (!spaces.has(item.spaceId)) {
        failed.push({ id: itemId, error: "Forbidden space" });
        continue;
      }
      const spaceActor: Actor = { ...actor, spaceId: item.spaceId };
      try {
        if (item.kind === "approval") {
          if (!item.threadId || !item.runId || !item.messageId) {
            throw new Error("threadId, runId, and messageId are required");
          }
          const answer =
            item.answer ??
            (item.action === "approve"
              ? "allow"
              : item.action === "deny" || item.action === "cancel"
                ? "deny"
                : item.action);
          const ok = await runAsSystem("fleet.inbox.resolve_approval", () =>
            deps.events.answerRunInput({
              spaceId: spaceActor.spaceId,
              threadId: item.threadId!,
              runId: item.runId!,
              messageId: item.messageId!,
              answeredByUserId: spaceActor.userId,
              answer,
            }),
          );
          if (!ok) throw new Error("Prompt is no longer awaiting an answer");
          await wakeRun(deps.jobs, item.runId);
          resolved += 1;
        } else if (item.kind === "tool_question") {
          if (!item.threadId || !item.messageId) {
            throw new Error("threadId and messageId are required");
          }
          const action =
            item.action === "approve" || item.action === "answer" ? "accept" : "decline";
          const committed = await runAsSystem("fleet.inbox.resolve_tool_question", () =>
            answerToolQuestion(deps.prisma, {
              spaceId: spaceActor.spaceId,
              threadId: item.threadId!,
              messageId: item.messageId!,
              userId: spaceActor.userId,
              action,
              values: item.values,
            }),
          );
          if (!committed) throw new Error("Tool question is no longer pending");
          await deps.events.notify(committed.threadId, committed.seq);
          resolved += 1;
        } else if (item.kind === "takeover") {
          if (!item.botId) throw new Error("botId is required");
          const reason = item.action === "skip" || item.action === "cancel" ? "skipped" : "done";
          const answered = await runAsSystem("fleet.inbox.resolve_takeover", () =>
            answerComputerRequest(deps.routerDeps, spaceActor, item.botId!, reason, item.runId),
          );
          if (!answered) throw new Error("Computer takeover is no longer waiting");
          resolved += 1;
        } else if (item.kind === "vpn_switch") {
          if (!item.promptId) throw new Error("promptId is required");
          const supervisorVpnEnv =
            deps.env.sandboxProvider !== undefined
              ? {
                  sandboxProvider: deps.env.sandboxProvider,
                  sandboxSupervisorUrl: deps.env.sandboxSupervisorUrl,
                  sandboxSupervisorToken: deps.env.sandboxSupervisorToken,
                }
              : undefined;
          await runAsSystem("fleet.inbox.resolve_vpn_switch", async () => {
            const prompt = await deps.prisma.vpnSwitchPrompt.findFirst({
              where: { id: item.promptId!, spaceId: spaceActor.spaceId },
              include: {
                computer: {
                  select: {
                    id: true,
                    homeKey: true,
                    vpnProfile: true,
                    vpnLocked: true,
                    vpnFallbackProfiles: true,
                  },
                },
              },
            });
            if (prompt?.status !== "pending") {
              throw new Error("VPN switch prompt is no longer pending");
            }
            if (item.action === "decline" || item.action === "deny" || item.action === "cancel") {
              const claimed = await resolveVpnSwitchPromptAtomic(deps.prisma, {
                promptId: prompt.id,
                spaceId: spaceActor.spaceId,
                status: "declined",
                resolvedByUserId: spaceActor.userId,
                resolvedProfile: null,
              });
              if (!claimed) throw new Error("VPN switch prompt is no longer pending");
              return;
            }
            const targetProfile = item.targetProfile ?? prompt.suggestedProfile;
            if (!targetProfile) throw new Error("Choose a fallback VPN profile to switch to");
            await assertVpnProfilesVisible(supervisorVpnEnv, spaceActor.spaceId, [targetProfile]);
            const claimed = await resolveVpnSwitchPromptAtomic(deps.prisma, {
              promptId: prompt.id,
              spaceId: spaceActor.spaceId,
              status: "switched",
              resolvedByUserId: spaceActor.userId,
              resolvedProfile: targetProfile,
            });
            if (!claimed) throw new Error("VPN switch prompt is no longer pending");
            try {
              await setSupervisorHomeVpn(supervisorVpnEnv, prompt.computer.homeKey, {
                profile: targetProfile,
                locked: prompt.computer.vpnLocked,
              });
            } catch (error) {
              await bestEffort(
                "revert VPN switch prompt",
                deps.prisma.vpnSwitchPrompt.update({
                  where: { id: prompt.id },
                  data: {
                    status: "pending",
                    resolvedAt: null,
                    resolvedByUserId: null,
                    resolvedProfile: null,
                  },
                }),
              );
              throw error;
            }
            const currentFallbacks = readVpnFallbackProfiles(
              prompt.computer.id,
              prompt.computer.vpnFallbackProfiles,
            );
            const nextFallbacks = fallbackProfilesAfterSwitch(
              prompt.computer.vpnProfile,
              targetProfile,
              currentFallbacks,
            );
            await deps.prisma.computer.update({
              where: { id: prompt.computer.id },
              data: {
                vpnProfile: targetProfile,
                vpnFallbackProfiles: nextFallbacks,
                ...(item.enableAutoFallback ? { vpnAutoFallback: true } : {}),
              },
            });
          });
          await deps.events.publishSpaceChange?.(spaceActor.spaceId, "vpn");
          resolved += 1;
        }
      } catch (error) {
        failed.push({
          id: itemId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return c.json({ resolved, failed });
  });

  app.get("/api/fleet/computers/:botId/preview", async (c) => {
    const actor = await requireActor(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const botId = c.req.param("botId");
    const spaces = await authorizedSpaces(deps.prisma, actor.userId);
    const bot = await runAsSystem("fleet.preview.bot", () =>
      deps.prisma.bot.findFirst({
        where: { id: botId, spaceId: { in: [...spaces.keys()] }, archivedAt: null },
        select: {
          id: true,
          spaceId: true,
          computer: {
            select: { id: true, kind: true, state: true, providerRef: true, homeKey: true },
          },
        },
      }),
    );
    if (!bot) return c.json({ error: "Bot not found" }, 404);
    if (bot.computer?.state !== "running" || !bot.computer.providerRef) {
      return c.body(null, 204);
    }

    const now = Date.now();
    const cached = previewCache.get(bot.id);
    if (cached && now - cached.fetchedAt < PREVIEW_CACHE_TTL_MS) {
      return new Response(new Uint8Array(cached.bytes), {
        status: 200,
        headers: {
          "content-type": cached.contentType,
          "cache-control": "private, max-age=1",
        },
      });
    }

    let bytes: Uint8Array | null = null;
    let contentType = "image/jpeg";
    try {
      const obs = await deps.sandbox.observe(toComputerRef(bot.computer), {
        operationId: `fleet.preview:${bot.id}`,
        traceId: `fleet.preview:${bot.id}`,
        spaceId: bot.spaceId,
        userId: actor.userId,
        botId: bot.id,
        signal: AbortSignal.timeout(4_000),
      });
      bytes = obs.image;
      contentType = obs.mimeType;
    } catch (error) {
      getLogger().debug("fleet.preview.unavailable", {
        botId: bot.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return c.body(null, 204);
    }

    if (!bytes || bytes.byteLength === 0) return c.body(null, 204);
    previewCache.delete(bot.id);
    previewCache.set(bot.id, { contentType, bytes, fetchedAt: Date.now() });
    while (previewCache.size > PREVIEW_CACHE_MAX_ENTRIES) {
      const oldestKey = previewCache.keys().next().value;
      if (oldestKey === undefined) break;
      previewCache.delete(oldestKey);
    }
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "content-type": contentType,
        "cache-control": "private, max-age=1",
      },
    });
  });
}
