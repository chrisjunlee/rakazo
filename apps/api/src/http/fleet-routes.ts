import type { JobPublisher, SandboxProvider } from "@rakazo/adapter-kit";
import { toComputerRef, wakeRun } from "@rakazo/adapters";
import type {
  Actor,
  FleetBotSummary,
  FleetInboxItem,
  FleetInboxResolveItem,
  FleetOverview,
  FleetRunStatus,
} from "@rakazo/contracts";
import { FleetInboxResolveRequestSchema } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES, isApprovalAskBlock } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { answerToolQuestion, runAsSystem, storedMessageBlocks } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import type { Hono } from "hono";
import { answerComputerRequest } from "../computers/computer-control.js";
import type { RouterDeps } from "../router.js";
import { crossSiteCookieRequest } from "./rpc-route.js";

const PREVIEW_CACHE_TTL_MS = 900;
const PREVIEW_CACHE_MAX_ENTRIES = 128;

interface CachedPreview {
  contentType: string;
  bytes: Uint8Array;
  fetchedAt: number;
}

export interface FleetRoutesDeps {
  prisma: PrismaClient;
  sandbox: SandboxProvider;
  events: ThreadEvents;
  jobs: JobPublisher;
  env: Parameters<typeof crossSiteCookieRequest>[1];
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

function startOfUtcDay(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function mountFleetRoutes(app: Hono, deps: FleetRoutesDeps): void {
  const previewCache = new Map<string, CachedPreview>();

  const requireActor = async (request: Request): Promise<Actor | null> =>
    deps.sessionActor(request);

  app.get("/api/fleet/overview", async (c) => {
    const actor = await requireActor(c.req.raw);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const spaceFilter = c.req.query("spaceId")?.trim() || undefined;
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
        },
        bots: [],
      };
      return c.json(empty);
    }

    const dayStart = startOfUtcDay();
    const [bots, activeRuns, todayUsage] = await Promise.all([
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
        }),
      ),
    ]);

    const threadIds = bots.flatMap((bot) => (bot.thread ? [bot.thread.id] : []));
    const threadReads =
      threadIds.length > 0
        ? await runAsSystem("fleet.overview.reads", () =>
            deps.prisma.threadRead.findMany({
              where: { userId: actor.userId, threadId: { in: threadIds } },
              select: { threadId: true, lastReadSeq: true },
            }),
          )
        : [];
    const readSeqByThread = new Map(threadReads.map((row) => [row.threadId, row.lastReadSeq]));

    const runsByBot = new Map<string, Array<{ id: string; status: string; trigger: string }>>();
    for (const run of activeRuns) {
      const list = runsByBot.get(run.botId) ?? [];
      list.push(run);
      runsByBot.set(run.botId, list);
    }
    const costByBot = new Map<string, number>();
    let todayCostUsd = 0;
    for (const row of todayUsage) {
      if (!row.botId) continue;
      const cost = Number(row._sum.costUsd ?? 0);
      costByBot.set(row.botId, cost);
      todayCostUsd += cost;
    }

    let workingCount = 0;
    let needsAttentionCount = 0;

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

      const nextSeq = bot.thread?.nextMessageSeq ?? 0;
      const readSeq = bot.thread ? readSeqByThread.get(bot.thread.id) : undefined;
      const unreadCount =
        readSeq === undefined || nextSeq === 0 ? 0 : Math.max(0, nextSeq - 1 - readSeq);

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
        pendingApprovalsCount,
        todayCostUsd: Number((costByBot.get(bot.id) ?? 0).toFixed(6)),
        vpnState: null,
        vpnProfile: null,
        vpnCountry: null,
        vpnExitIp: null,
        vpnLocked: false,
        updatedAt: bot.updatedAt.toISOString(),
      };
    });

    const overview: FleetOverview = {
      generatedAt: new Date().toISOString(),
      summary: {
        totalBots: botSummaries.length,
        workingCount,
        needsAttentionCount,
        vpnAlertsCount: 0,
        todayCostUsd: Number(todayCostUsd.toFixed(6)),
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

    const waitingRuns = await runAsSystem("fleet.inbox.runs", () =>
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
        },
      }),
    );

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
          throw new Error("VPN manager is not enabled");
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
