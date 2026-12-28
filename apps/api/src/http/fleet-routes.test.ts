import type { JobPublisher, SandboxProvider } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { mountFleetRoutes } from "./fleet-routes.js";

const answerComputerRequestMock = vi.fn();
const answerToolQuestionMock = vi.fn();
const wakeRunMock = vi.fn();

vi.mock("../computers/computer-control.js", () => ({
  answerComputerRequest: (...args: unknown[]) => answerComputerRequestMock(...args),
}));

vi.mock("@rakazo/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/db")>();
  return {
    ...actual,
    runAsSystem: async <T>(_reason: string, fn: () => Promise<T>) => fn(),
    answerToolQuestion: (...args: unknown[]) => answerToolQuestionMock(...args),
  };
});

vi.mock("@rakazo/adapters", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/adapters")>();
  return {
    ...actual,
    wakeRun: (...args: unknown[]) => wakeRunMock(...args),
  };
});

const ACTOR: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "owner@example.com",
  isDeploymentOwner: true,
};

const TRUSTED_ENV = {
  webOrigin: "http://localhost:5173",
  apiUrl: "http://localhost:3100",
  authUrl: "http://localhost:3100",
};

function createTestApp(overrides?: {
  sessionActor?: (request: Request) => Promise<Actor | null>;
  prisma?: Record<string, unknown>;
  sandbox?: Partial<SandboxProvider>;
  events?: Partial<ThreadEvents>;
}) {
  const app = new Hono();
  const prisma = {
    spaceMember: {
      findMany: vi
        .fn()
        .mockResolvedValue([{ spaceId: "space-1", space: { id: "space-1", name: "Main Space" } }]),
    },
    bot: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    run: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    usageRecord: {
      groupBy: vi.fn().mockResolvedValue([]),
    },
    threadRead: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    message: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    vpnSwitchPrompt: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn().mockResolvedValue({}),
    },
    ...overrides?.prisma,
  };
  const sandbox = {
    observe: vi.fn().mockResolvedValue({
      image: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      mimeType: "image/jpeg",
    }),
    ...overrides?.sandbox,
  };
  const events = {
    answerRunInput: vi.fn().mockResolvedValue(true),
    notify: vi.fn().mockResolvedValue(undefined),
    ...overrides?.events,
  };
  const jobs = {} as JobPublisher;

  mountFleetRoutes(app, {
    prisma: prisma as unknown as PrismaClient,
    sandbox: sandbox as unknown as SandboxProvider,
    events: events as unknown as ThreadEvents,
    jobs,
    env: TRUSTED_ENV,
    routerDeps: {} as RouterDeps,
    sessionActor: overrides?.sessionActor ?? (async () => ACTOR),
  });

  return { app, prisma, sandbox, events };
}

describe("mountFleetRoutes", () => {
  beforeEach(() => {
    answerComputerRequestMock.mockReset();
    answerToolQuestionMock.mockReset();
    wakeRunMock.mockReset();
  });

  describe("authentication", () => {
    it("returns 401 for unauthenticated requests on all fleet endpoints", async () => {
      const { app } = createTestApp({ sessionActor: async () => null });

      const overview = await app.request("/api/fleet/overview");
      expect(overview.status).toBe(401);

      const inbox = await app.request("/api/fleet/inbox");
      expect(inbox.status).toBe(401);

      const resolve = await app.request("/api/fleet/inbox/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [] }),
      });
      expect(resolve.status).toBe(401);

      const preview = await app.request("/api/fleet/computers/bot-1/preview");
      expect(preview.status).toBe(401);
    });
  });

  describe("CSRF origin enforcement on POST /api/fleet/inbox/resolve", () => {
    it("rejects cross-site cookie-authenticated requests with 403", async () => {
      const { app, events } = createTestApp();
      const response = await app.request("/api/fleet/inbox/resolve", {
        method: "POST",
        headers: {
          cookie: "rakazo.session_token=secret",
          origin: "https://evil.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "approval",
          spaceId: "space-1",
          threadId: "thread-1",
          runId: "run-1",
          messageId: "msg-1",
          action: "approve",
        }),
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "Request origin is not allowed." });
      expect(events.answerRunInput).not.toHaveBeenCalled();
    });

    it("allows trusted-origin cookie-authenticated requests", async () => {
      const { app, events } = createTestApp();
      const response = await app.request("/api/fleet/inbox/resolve", {
        method: "POST",
        headers: {
          cookie: "rakazo.session_token=secret",
          origin: "http://localhost:5173",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "approval",
          spaceId: "space-1",
          threadId: "thread-1",
          runId: "run-1",
          messageId: "msg-1",
          action: "approve",
        }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ resolved: 1, failed: [] });
      expect(events.answerRunInput).toHaveBeenCalledTimes(1);
    });

    it("allows bearer-authenticated requests regardless of Origin", async () => {
      const { app } = createTestApp();
      const response = await app.request("/api/fleet/inbox/resolve", {
        method: "POST",
        headers: {
          authorization: "Bearer token-123",
          cookie: "rakazo.session_token=secret",
          origin: "https://external-client.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "approval",
          spaceId: "space-1",
          threadId: "thread-1",
          runId: "run-1",
          messageId: "msg-1",
          action: "approve",
        }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ resolved: 1, failed: [] });
    });
  });

  describe("GET /api/fleet/overview", () => {
    it("returns aggregated fleet summary and bot rows with optional VPN fields null", async () => {
      const updatedAt = new Date("2026-12-07T20:00:00.000Z");
      const { app } = createTestApp({
        prisma: {
          bot: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: "bot-1",
                spaceId: "space-1",
                name: "Researcher",
                description: "Web research",
                color: "blue",
                modelId: "gpt-5",
                updatedAt,
                thread: { id: "thread-1", nextMessageSeq: 5 },
                computer: { id: "comp-1", scope: "dedicated", homeKey: "hk-1", state: "running" },
              },
              {
                id: "bot-2",
                spaceId: "space-1",
                name: "Approver",
                description: null,
                color: "amber",
                modelId: null,
                updatedAt,
                thread: { id: "thread-2", nextMessageSeq: 2 },
                computer: null,
              },
            ]),
          },
          run: {
            findMany: vi.fn().mockResolvedValue([
              { id: "run-1", botId: "bot-1", status: "running", trigger: "user" },
              { id: "run-2", botId: "bot-2", status: "waiting_input", trigger: "user" },
            ]),
          },
          usageRecord: {
            groupBy: vi.fn().mockResolvedValue([{ botId: "bot-1", _sum: { costUsd: 0.42 } }]),
          },
          threadRead: {
            findMany: vi.fn().mockResolvedValue([{ threadId: "thread-1", lastReadSeq: 1 }]),
          },
        },
      });

      const response = await app.request("/api/fleet/overview");
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        summary: Record<string, number>;
        bots: Array<Record<string, unknown>>;
      };

      expect(body.summary).toEqual({
        totalBots: 2,
        workingCount: 1,
        needsAttentionCount: 1,
        vpnAlertsCount: 0,
        todayCostUsd: 0.42,
        todayCostComplete: true,
        todayTimezone: "UTC",
      });
      expect(body.bots).toHaveLength(2);
      expect(body.bots[0]).toMatchObject({
        botId: "bot-1",
        name: "Researcher",
        modelId: "gpt-5",
        runStatus: "working",
        unreadCount: 3,
        todayCostUsd: 0.42,
        vpnState: null,
        vpnProfile: null,
        vpnCountry: null,
        vpnExitIp: null,
        vpnLocked: false,
      });
      expect(body.bots[1]).toMatchObject({
        botId: "bot-2",
        runStatus: "waiting_input",
        pendingApprovalsCount: 1,
      });
    });

    it("exposes lastCompletedRunAt, lastReadAt, and hasUnseenCompletedRun based on read state", async () => {
      const updatedAt = new Date("2026-12-07T20:00:00.000Z");
      const completedAt = new Date("2026-12-07T20:05:00.000Z");
      const readAt = new Date("2026-12-07T20:00:00.000Z");
      const { app } = createTestApp({
        prisma: {
          bot: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: "bot-done",
                spaceId: "space-1",
                name: "DoneBot",
                description: null,
                color: "green",
                modelId: null,
                updatedAt,
                thread: { id: "thread-done", nextMessageSeq: 4 },
                computer: null,
              },
              {
                id: "bot-read",
                spaceId: "space-1",
                name: "ReadBot",
                description: null,
                color: "blue",
                modelId: null,
                updatedAt,
                thread: { id: "thread-read", nextMessageSeq: 4 },
                computer: null,
              },
            ]),
          },
          run: {
            findMany: vi.fn().mockImplementation(async (args: { where?: { status?: unknown } }) => {
              if (args.where?.status === "completed") {
                return [
                  { id: "run-done", threadId: "thread-done", completedAt },
                  { id: "run-read", threadId: "thread-read", completedAt },
                ];
              }
              return [];
            }),
          },
          threadRead: {
            findMany: vi.fn().mockResolvedValue([
              { threadId: "thread-done", unread: true, lastReadSeq: 2 },
              { threadId: "thread-read", unread: false, lastReadSeq: 3 },
            ]),
          },
          message: {
            findMany: vi.fn().mockResolvedValue([
              { threadId: "thread-done", seq: 2, runId: null, createdAt: readAt },
              { threadId: "thread-done", seq: 3, runId: "run-done", createdAt: completedAt },
              { threadId: "thread-read", seq: 3, runId: "run-read", createdAt: completedAt },
            ]),
          },
        },
      });

      const response = await app.request("/api/fleet/overview");
      expect(response.status).toBe(200);
      const body = (await response.json()) as { bots: Array<Record<string, unknown>> };
      expect(body.bots[0]).toMatchObject({
        botId: "bot-done",
        lastCompletedRunAt: completedAt.toISOString(),
        lastReadAt: readAt.toISOString(),
        hasUnseenCompletedRun: true,
      });
      expect(body.bots[1]).toMatchObject({
        botId: "bot-read",
        lastCompletedRunAt: completedAt.toISOString(),
        lastReadAt: completedAt.toISOString(),
        hasUnseenCompletedRun: false,
      });
    });
  });

  describe("GET /api/fleet/inbox & POST /api/fleet/inbox/resolve", () => {
    it("returns approval and takeover items sorted newest first", async () => {
      const { app } = createTestApp({
        prisma: {
          run: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: "run-ask",
                spaceId: "space-1",
                botId: "bot-1",
                threadId: "thread-1",
                status: "waiting_input",
                createdAt: new Date("2026-12-07T20:00:00.000Z"),
                bot: { name: "Researcher" },
                thread: { groupId: "group-1" },
              },
              {
                id: "run-takeover",
                spaceId: "space-1",
                botId: "bot-2",
                threadId: "thread-2",
                status: "waiting_takeover",
                createdAt: new Date("2026-12-07T20:05:00.000Z"),
                bot: { name: "BrowserBot" },
                thread: { groupId: null },
              },
            ]),
          },
          message: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: "msg-takeover",
                runId: "run-takeover",
                threadId: "thread-2",
                createdAt: new Date("2026-12-07T20:06:00.000Z"),
                blocks: [{ kind: "text", text: "Please complete login." }],
              },
              {
                id: "msg-1",
                runId: "run-ask",
                threadId: "thread-1",
                createdAt: new Date("2026-12-07T20:01:00.000Z"),
                blocks: [
                  {
                    kind: "ask",
                    text: "Approve sending email?",
                    detail: "To: team@example.com",
                    status: "pending",
                    approvalEffectId: "eff-1",
                    actions: [
                      { id: "allow", label: "Allow" },
                      { id: "deny", label: "Deny" },
                    ],
                  },
                ],
              },
            ]),
          },
        },
      });

      const response = await app.request("/api/fleet/inbox");
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        items: Array<{
          id: string;
          kind: string;
          groupId?: string | null;
          messageId?: string | null;
        }>;
      };
      expect(body.items.map((item) => [item.id, item.kind, item.groupId, item.messageId])).toEqual([
        ["takeover:run-takeover", "takeover", null, "msg-takeover"],
        ["ask:msg-1", "approval", "group-1", "msg-1"],
      ]);
    });

    it("resolves batch items and reports forbidden spaces or disabled VPN gracefully", async () => {
      answerComputerRequestMock.mockResolvedValue({ ok: true });
      const { app, events } = createTestApp();

      const response = await app.request("/api/fleet/inbox/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              id: "ask:msg-1",
              kind: "approval",
              spaceId: "space-1",
              threadId: "thread-1",
              runId: "run-1",
              messageId: "msg-1",
              action: "approve",
            },
            {
              id: "takeover:run-2",
              kind: "takeover",
              spaceId: "space-1",
              botId: "bot-2",
              runId: "run-2",
              action: "done",
            },
            {
              id: "ask:forbidden",
              kind: "approval",
              spaceId: "space-other",
              threadId: "thread-9",
              runId: "run-9",
              messageId: "msg-9",
              action: "approve",
            },
            {
              id: "vpn_switch:prompt-1",
              kind: "vpn_switch",
              spaceId: "space-1",
              promptId: "prompt-1",
              action: "switch",
            },
          ],
        }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        resolved: 2,
        failed: [
          { id: "ask:forbidden", error: "Forbidden space" },
          { id: "vpn_switch:prompt-1", error: "VPN switch prompt is no longer pending" },
        ],
      });
      expect(events.answerRunInput).toHaveBeenCalledTimes(1);
      expect(wakeRunMock).toHaveBeenCalledTimes(1);
      expect(answerComputerRequestMock).toHaveBeenCalledTimes(1);
    });

    it("dismisses secret ask blocks on deny and refuses approve without a secret", async () => {
      const secretMessage = {
        id: "msg-secret",
        runId: "run-secret",
        threadId: "thread-secret",
        createdAt: new Date("2026-12-28T13:00:00.000Z"),
        blocks: [
          {
            kind: "ask",
            input: "secret",
            text: "Enter your IBKR login",
            status: "pending",
          },
        ],
      };
      const { app, events } = createTestApp({
        prisma: {
          run: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: "run-secret",
                spaceId: "space-1",
                botId: "bot-1",
                threadId: "thread-secret",
                status: "waiting_input",
                createdAt: new Date("2026-12-28T13:00:00.000Z"),
                bot: { name: "SPAM KILLER" },
                thread: { groupId: null },
              },
            ]),
          },
          message: {
            findMany: vi.fn().mockResolvedValue([secretMessage]),
            findFirst: vi.fn().mockResolvedValue(secretMessage),
          },
        },
      });

      const inboxRes = await app.request("/api/fleet/inbox");
      expect(inboxRes.status).toBe(200);
      const inboxBody = (await inboxRes.json()) as {
        items: Array<{
          id: string;
          kind: string;
          actions: Array<{ id: string; label: string; variant: string }>;
          metadata?: { isApproval?: boolean; isSecret?: boolean };
        }>;
      };
      expect(inboxBody.items).toHaveLength(1);
      expect(inboxBody.items[0]).toMatchObject({
        id: "ask:msg-secret",
        kind: "approval",
        actions: [{ id: "deny", label: "Dismiss", variant: "danger" }],
        metadata: { approvalEffectId: null, isApproval: false, isSecret: true },
      });

      const approveRes = await app.request("/api/fleet/inbox/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              id: "ask:msg-secret",
              kind: "approval",
              spaceId: "space-1",
              threadId: "thread-secret",
              runId: "run-secret",
              messageId: "msg-secret",
              action: "approve",
            },
          ],
        }),
      });
      expect(approveRes.status).toBe(200);
      expect(await approveRes.json()).toEqual({
        resolved: 0,
        failed: [
          {
            id: "ask:msg-secret",
            error: "Open chat to enter the requested secret or dismiss it.",
          },
        ],
      });
      expect(events.answerRunInput).not.toHaveBeenCalled();

      const denyRes = await app.request("/api/fleet/inbox/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              id: "ask:msg-secret",
              kind: "approval",
              spaceId: "space-1",
              threadId: "thread-secret",
              runId: "run-secret",
              messageId: "msg-secret",
              action: "deny",
            },
          ],
        }),
      });
      expect(denyRes.status).toBe(200);
      expect(await denyRes.json()).toEqual({ resolved: 1, failed: [] });
      expect(events.answerRunInput).toHaveBeenCalledWith({
        spaceId: "space-1",
        threadId: "thread-secret",
        runId: "run-secret",
        messageId: "msg-secret",
        answeredByUserId: "user-1",
        answer: "",
        dismiss: true,
      });
      expect(wakeRunMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("GET /api/fleet/computers/:botId/preview", () => {
    it("returns 404 when bot is not found, 204 when idle, and caches JPEG when running", async () => {
      const findFirst = vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: "bot-1",
          spaceId: "space-1",
          computer: {
            id: "c-1",
            kind: "docker",
            state: "stopped",
            providerRef: null,
            homeKey: "hk",
          },
        })
        .mockResolvedValue({
          id: "bot-1",
          spaceId: "space-1",
          computer: {
            id: "c-1",
            kind: "docker",
            state: "running",
            providerRef: "container-1",
            homeKey: "hk",
          },
        });
      const { app, sandbox } = createTestApp({ prisma: { bot: { findFirst } } });

      const notFound = await app.request("/api/fleet/computers/missing/preview");
      expect(notFound.status).toBe(404);

      const idle = await app.request("/api/fleet/computers/bot-1/preview");
      expect(idle.status).toBe(204);

      const live1 = await app.request("/api/fleet/computers/bot-1/preview");
      expect(live1.status).toBe(200);
      expect(live1.headers.get("content-type")).toBe("image/jpeg");

      const live2 = await app.request("/api/fleet/computers/bot-1/preview");
      expect(live2.status).toBe(200);
      expect(sandbox.observe).toHaveBeenCalledTimes(1);
    });
  });

  describe("GET /api/fleet/overview timezone & costComplete", () => {
    it("uses member timezone (or ?tz=) and reports todayCostComplete=false when any row has null costUsd", async () => {
      const groupBy = vi.fn().mockResolvedValue([
        {
          botId: "bot-1",
          _sum: { costUsd: 0.42 },
          _count: { _all: 3, costUsd: 2 },
        },
        {
          botId: "bot-2",
          _sum: { costUsd: 0.1 },
          _count: { _all: 1, costUsd: 1 },
        },
      ]);
      const findManyBots = vi.fn().mockResolvedValue([
        {
          id: "bot-1",
          spaceId: "space-1",
          name: "Alpha",
          description: null,
          color: null,
          modelId: "deepseek-flash",
          updatedAt: new Date("2026-12-21T01:00:00Z"),
          thread: null,
          computer: null,
        },
        {
          id: "bot-2",
          spaceId: "space-1",
          name: "Beta",
          description: null,
          color: null,
          modelId: "gpt-5",
          updatedAt: new Date("2026-12-21T01:00:00Z"),
          thread: null,
          computer: null,
        },
      ]);
      const userFindUnique = vi.fn().mockResolvedValue({ timezone: "Asia/Singapore" });

      const { app } = createTestApp({
        prisma: {
          bot: { findMany: findManyBots, findFirst: vi.fn() },
          usageRecord: { groupBy },
          user: { findUnique: userFindUnique },
        },
      });

      const res = await app.request("/api/fleet/overview");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.summary.todayTimezone).toBe("Asia/Singapore");
      expect(body.summary.todayCostComplete).toBe(false);
      expect(body.summary.todayCostUsd).toBeCloseTo(0.52, 6);
      expect(body.bots[0]).toMatchObject({ botId: "bot-1", todayCostComplete: false });
      expect(body.bots[1]).toMatchObject({ botId: "bot-2", todayCostComplete: true });

      const resTz = await app.request("/api/fleet/overview?tz=America/New_York");
      expect(resTz.status).toBe(200);
      const bodyTz = await resTz.json();
      expect(bodyTz.summary.todayTimezone).toBe("America/New_York");
    });
  });

  describe("GET /api/fleet/overview helper summaries", () => {
    it("includes active, blocked, recent (<15m), and unseen (>15m) helpers while omitting old seen ones", async () => {
      const now = Date.now();
      const fiveMinAgo = new Date(now - 5 * 60 * 1000);
      const twentyMinAgo = new Date(now - 20 * 60 * 1000);
      const runFindMany = vi
        .fn()
        .mockImplementation(async (args: { where?: { trigger?: string } }) => {
          if (args.where?.trigger === "helper") {
            return [
              {
                id: "h-running",
                botId: "bot-1",
                spaceId: "space-1",
                threadId: "helper-thread-1",
                sourceMessageId: "msg-1",
                status: "running",
                trigger: "helper",
                startedAt: fiveMinAgo,
                completedAt: null,
                createdAt: fiveMinAgo,
                sourceMessage: {
                  id: "msg-1",
                  threadId: "thread-1",
                  seq: 3,
                  blocks: [
                    {
                      kind: "subagent",
                      agentId: "agent-1",
                      name: "Scout",
                      task: "Check venues",
                      status: "running",
                      startedAt: fiveMinAgo.toISOString(),
                    },
                  ],
                  thread: { reads: [{ lastReadSeq: 5, unread: false }] },
                },
              },
              {
                id: "h-blocked",
                botId: "bot-1",
                spaceId: "space-1",
                threadId: "helper-thread-2",
                sourceMessageId: "msg-2",
                status: "waiting_input",
                trigger: "helper",
                startedAt: fiveMinAgo,
                completedAt: null,
                createdAt: fiveMinAgo,
                sourceMessage: {
                  id: "msg-2",
                  threadId: "thread-1",
                  seq: 4,
                  blocks: [
                    {
                      kind: "subagent",
                      agentId: "agent-2",
                      name: "Approver",
                      task: "Confirm email",
                      status: "running",
                    },
                  ],
                  thread: { reads: [{ lastReadSeq: 5, unread: false }] },
                },
              },
              {
                id: "h-recent-done",
                botId: "bot-1",
                spaceId: "space-1",
                threadId: "helper-thread-3",
                sourceMessageId: "msg-3",
                status: "completed",
                trigger: "helper",
                startedAt: twentyMinAgo,
                completedAt: fiveMinAgo,
                createdAt: twentyMinAgo,
                sourceMessage: {
                  id: "msg-3",
                  threadId: "thread-1",
                  seq: 2,
                  blocks: [
                    {
                      kind: "subagent",
                      agentId: "agent-3",
                      name: "Recent",
                      task: "Summarize doc",
                      status: "completed",
                    },
                  ],
                  thread: { reads: [{ lastReadSeq: 5, unread: false }] },
                },
              },
              {
                id: "h-old-unseen",
                botId: "bot-1",
                spaceId: "space-1",
                threadId: "helper-thread-4",
                sourceMessageId: "msg-4",
                status: "failed",
                trigger: "helper",
                startedAt: twentyMinAgo,
                completedAt: twentyMinAgo,
                createdAt: twentyMinAgo,
                sourceMessage: {
                  id: "msg-4",
                  threadId: "thread-1",
                  seq: 6,
                  blocks: [
                    {
                      kind: "subagent",
                      agentId: "agent-4",
                      name: "OldUnseen",
                      task: "Fetch metrics",
                      status: "failed",
                    },
                  ],
                  thread: { reads: [{ lastReadSeq: 5, unread: false }] },
                },
              },
              {
                id: "h-stopped",
                botId: "bot-1",
                spaceId: "space-1",
                threadId: "helper-thread-5",
                sourceMessageId: "msg-5",
                status: "failed",
                trigger: "helper",
                startedAt: fiveMinAgo,
                completedAt: fiveMinAgo,
                createdAt: fiveMinAgo,
                sourceMessage: {
                  id: "msg-5",
                  threadId: "thread-1",
                  seq: 1,
                  blocks: [
                    {
                      kind: "subagent",
                      agentId: "agent-5",
                      name: "",
                      task: "Cancelled task",
                      status: "failed",
                      result: "stopped",
                    },
                  ],
                  thread: { reads: [{ lastReadSeq: 5, unread: false }] },
                },
              },
              {
                id: "h-old-seen",
                botId: "bot-1",
                spaceId: "space-1",
                threadId: "helper-thread-6",
                sourceMessageId: "msg-6",
                status: "completed",
                trigger: "helper",
                startedAt: twentyMinAgo,
                completedAt: twentyMinAgo,
                createdAt: twentyMinAgo,
                sourceMessage: {
                  id: "msg-6",
                  threadId: "thread-1",
                  seq: 1,
                  blocks: [],
                  thread: { reads: [{ lastReadSeq: 5, unread: false }] },
                },
              },
            ];
          }
          return [];
        });

      const { app } = createTestApp({
        prisma: {
          bot: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: "bot-1",
                spaceId: "space-1",
                name: "Lead",
                description: null,
                color: "blue",
                modelId: "gpt-5",
                updatedAt: fiveMinAgo,
                thread: { id: "thread-1", nextMessageSeq: 7 },
                computer: null,
              },
            ]),
          },
          run: { findMany: runFindMany },
          threadRead: {
            findMany: vi
              .fn()
              .mockResolvedValue([{ threadId: "thread-1", lastReadSeq: 5, unread: false }]),
          },
        },
      });

      const res = await app.request("/api/fleet/overview");
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        bots: Array<{ helpers?: Array<Record<string, unknown>> }>;
      };
      const helpers = body.bots[0]?.helpers ?? [];
      expect(helpers.map((h) => [h.runId, h.status, h.name, h.unseen])).toEqual([
        ["h-running", "running", "Scout", false],
        ["h-blocked", "blocked", "Approver", false],
        ["h-recent-done", "done", "Recent", false],
        ["h-old-unseen", "failed", "OldUnseen", true],
        ["h-stopped", "stopped", "Helper", false],
      ]);
      expect(helpers[0]).toMatchObject({
        botId: "bot-1",
        spaceId: "space-1",
        threadId: "thread-1",
        sourceMessageId: "msg-1",
        agentId: "agent-1",
        task: "Check venues",
        completedAt: null,
      });
      const helperCall = runFindMany.mock.calls.find(
        (call) => (call[0] as { where?: { trigger?: string } }).where?.trigger === "helper",
      );
      expect(helperCall?.[0].where).toMatchObject({ userId: "user-1", trigger: "helper" });
    });
  });
});
