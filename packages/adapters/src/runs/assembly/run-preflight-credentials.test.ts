import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { MCP_OAUTH_REAUTH_MESSAGE } from "../../mcp/oauth/mcp-oauth-refresh-reconciler.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import type { ConnectedRun, RunRecords, SavedTurn } from "./run-assembly-records.js";
import { needsReauthHealthMessage, preflightRunCredentials } from "./run-preflight-credentials.js";

type StoredMessage = {
  id: string;
  runId?: string | null;
  clientNonce?: string | null;
  blocks: unknown[];
};

function makeHold(
  options: {
    trigger?: string;
    mcpServers?: Array<{
      id: string;
      name: string;
      transport: string;
      endpoint: string | null;
      healthMessage: string | null;
      allBots?: boolean;
      assignments?: Array<{ botId: string }>;
    }>;
    omitMcpFindMany?: boolean;
    messages?: StoredMessage[];
    pauseReturn?: { continuationRunId?: string | null } | null;
  } = {},
) {
  const trigger = options.trigger ?? "routine";
  const storedMessages: StoredMessage[] = [...(options.messages ?? [])];
  const createdMessages: Array<{
    threadId: string;
    botId?: string;
    runId?: string;
    role: string;
    blocks: unknown[];
    clientNonce?: string;
  }> = [];
  const appendedEvents: Array<{
    type: string;
    payload: Record<string, unknown>;
  }> = [];
  const notify = vi.fn(async () => undefined);
  const pauseRunForInput = vi.fn(async () =>
    options.pauseReturn === undefined ? { continuationRunId: null } : options.pauseReturn,
  );
  const notificationSend = vi.fn(async () => undefined);
  const findManyMcp = vi.fn(async () => options.mcpServers ?? []);
  let seq = 10;

  const runRow = {
    id: "run-1",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    threadId: "thread-1",
    trigger,
    routineId: trigger === "routine" ? "routine-1" : null,
    sourceMessageId: trigger === "user" ? "src-1" : null,
    status: "running",
    startedAt: new Date("2026-12-29T00:00:00Z"),
    firstResponseAt: null,
    createdAt: new Date("2026-12-29T00:00:00Z"),
    completedAt: null,
    leaseOwner: "worker-1",
    leaseFence: 3,
    bot: { name: "Scout" },
    attempts: [{ id: "attempt-1" }],
  };

  const tx = {
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () => []),
    spaceMember: {
      findMany: vi.fn(async () => []),
    },
    threadRead: {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 0 })),
      upsert: vi.fn(async () => ({})),
    },
    message: {
      findFirst: vi.fn(
        async ({ where }: { where: { clientNonce?: string } }) =>
          storedMessages.find((m) => m.clientNonce === where.clientNonce) ?? null,
      ),
      findMany: vi.fn(async () =>
        storedMessages.map((m) => ({
          id: m.id,
          runId: m.runId ?? null,
          blocks: m.blocks,
        })),
      ),
      create: vi.fn(async ({ data }: { data: (typeof createdMessages)[number] }) => {
        createdMessages.push(data);
        const created = {
          id: `msg-${createdMessages.length}`,
          runId: data.runId ?? null,
          clientNonce: data.clientNonce ?? null,
          blocks: data.blocks,
        };
        storedMessages.unshift(created);
        return created;
      }),
    },
    run: {
      findUnique: vi.fn(async () => runRow),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    thread: {
      findUnique: vi.fn(async () => ({ id: "thread-1", spaceId: "space-1", nextEventSeq: seq })),
      update: vi.fn(async () => {
        seq += 1;
        return {
          id: "thread-1",
          spaceId: "space-1",
          nextMessageSeq: seq,
          nextEventSeq: seq,
          lastEventSeq: seq,
        };
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    event: {
      create: vi.fn(
        async ({ data }: { data: { type: string; payload: Record<string, unknown> } }) => {
          appendedEvents.push(data);
          return { id: `evt-${appendedEvents.length}`, seq };
        },
      ),
      findFirst: vi.fn(async () => null),
    },
  };

  const prisma = {
    space: {
      findUnique: vi.fn(async () => ({ organizationId: "org-1" })),
    },
    run: {
      findUnique: vi.fn(async () => runRow),
      findFirst: vi.fn(async () => ({
        bot: {
          id: "bot-1",
          name: "Scout",
          color: "#000000",
          avatarSet: "default",
          notifyOnFinish: true,
          userId: "user-1",
          access: null,
        },
        thread: {
          groupId: null,
          externalConversationId: null,
          memberUserId: null,
        },
      })),
    },
    ...(options.omitMcpFindMany ? {} : { mcpServer: { findMany: findManyMcp } }),
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };

  const hold = {
    run: runRow,
    runId: "run-1",
    workerId: "worker-1",
    fence: 3,
    attempt: { id: "attempt-1" },
    deps: {
      prisma,
      events: {
        notify,
        pauseRunForInput,
      },
      notifications: { send: notificationSend },
      jobs: undefined,
    },
  } as unknown as RunHold;

  return {
    hold,
    notify,
    pauseRunForInput,
    notificationSend,
    findManyMcp,
    createdMessages,
    appendedEvents,
  };
}

function makeParts(
  options: {
    storedTurnCheckpoint?: boolean;
    sourceText?: string;
    storedConnections?: Array<{
      id: string;
      connectorId: string;
      provider: string;
      displayName: string;
      status: string;
    }>;
  } = {},
) {
  const saved = {
    storedTurnCheckpoint: options.storedTurnCheckpoint ?? false,
  } as unknown as SavedTurn;
  const records = {
    bot: { id: "bot-1", name: "Scout" },
    sourceMessage: options.sourceText
      ? {
          id: "src-1",
          nativeCalendarDeviceDigest: null,
          clientNonce: null,
          role: "user",
          blocks: [{ kind: "text", text: options.sourceText }],
          threadId: "thread-1",
        }
      : null,
    storedConnections: options.storedConnections ?? [],
  } as unknown as RunRecords;
  const connected = {} as ConnectedRun;
  return { saved, records, connected };
}

describe("needsReauthHealthMessage", () => {
  it("matches exact MCP_OAUTH_REAUTH_MESSAGE and re-auth keywords", () => {
    expect(needsReauthHealthMessage(MCP_OAUTH_REAUTH_MESSAGE)).toBe(true);
    expect(needsReauthHealthMessage("Token expired, please reconnect")).toBe(true);
    expect(needsReauthHealthMessage("OAuth invalid_grant from server")).toBe(true);
    expect(needsReauthHealthMessage("Requires re-auth")).toBe(true);
    expect(needsReauthHealthMessage("Needs reauth")).toBe(true);
  });

  it("ignores empty or transient non-reauth errors", () => {
    expect(needsReauthHealthMessage(null)).toBe(false);
    expect(needsReauthHealthMessage("")).toBe(false);
    expect(needsReauthHealthMessage("500 internal error")).toBe(false);
    expect(needsReauthHealthMessage("ECONNRESET")).toBe(false);
  });
});

describe("preflightRunCredentials", () => {
  it("skips when resuming from a checkpoint", async () => {
    const { hold, findManyMcp } = makeHold({ trigger: "routine" });
    const result = await preflightRunCredentials(hold, makeParts({ storedTurnCheckpoint: true }));
    expect(result).toEqual({ paused: false });
    expect(findManyMcp).not.toHaveBeenCalled();
  });

  it.each(["created", "check_in", BACKGROUND_HELPER_TRIGGER])(
    "skips for trigger %s",
    async (trigger) => {
      const { hold, findManyMcp } = makeHold({ trigger });
      const result = await preflightRunCredentials(hold, makeParts());
      expect(result).toEqual({ paused: false });
      expect(findManyMcp).not.toHaveBeenCalled();
    },
  );

  it("pauses a routine run via postMcpReconnectCard for assigned or box-wide reauth errors", async () => {
    const { hold, createdMessages, pauseRunForInput, notificationSend } = makeHold({
      trigger: "routine",
      mcpServers: [
        {
          id: "mcp-transient",
          name: "Weather",
          transport: "streamable_http",
          endpoint: "https://weather.example/mcp",
          healthMessage: "500 internal error",
          allBots: true,
          assignments: [],
        },
        {
          id: "mcp-expired",
          name: "Linear",
          transport: "streamable_http",
          endpoint: "https://linear.example/mcp",
          healthMessage: MCP_OAUTH_REAUTH_MESSAGE,
          allBots: true,
          assignments: [],
        },
      ],
    });
    const result = await preflightRunCredentials(hold, makeParts());
    expect(result).toEqual({ paused: true });
    expect(createdMessages).toHaveLength(1);
    expect(createdMessages[0]?.blocks).toEqual([
      expect.objectContaining({
        kind: "mcp_approval",
        serverId: "mcp-expired",
        name: "Linear",
        needsOAuth: true,
        status: "pending",
      }),
    ]);
    expect(pauseRunForInput).toHaveBeenCalledOnce();
    expect(notificationSend).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "help" }),
      expect.anything(),
    );
  });

  it("does not pause on transient non-reauth MCP errors", async () => {
    const { hold, createdMessages, pauseRunForInput } = makeHold({
      trigger: "routine",
      mcpServers: [
        {
          id: "mcp-500",
          name: "Weather",
          transport: "streamable_http",
          endpoint: "https://weather.example/mcp",
          healthMessage: "500 internal error",
          allBots: true,
          assignments: [],
        },
      ],
    });
    const result = await preflightRunCredentials(hold, makeParts());
    expect(result).toEqual({ paused: false });
    expect(createdMessages).toHaveLength(0);
    expect(pauseRunForInput).not.toHaveBeenCalled();
  });

  it("ignores unrelated stale box-wide MCP server on user runs", async () => {
    const { hold, createdMessages, pauseRunForInput } = makeHold({
      trigger: "user",
      mcpServers: [
        {
          id: "mcp-stale",
          name: "Notion",
          transport: "streamable_http",
          endpoint: "https://notion.example/mcp",
          healthMessage: MCP_OAUTH_REAUTH_MESSAGE,
          allBots: true,
          assignments: [],
        },
      ],
    });
    const result = await preflightRunCredentials(
      hold,
      makeParts({ sourceText: "Summarize today's calendar" }),
    );
    expect(result).toEqual({ paused: false });
    expect(createdMessages).toHaveLength(0);
    expect(pauseRunForInput).not.toHaveBeenCalled();
  });

  it("pauses a user run when an assigned MCP server needs reauth", async () => {
    const { hold, createdMessages, pauseRunForInput } = makeHold({
      trigger: "user",
      mcpServers: [
        {
          id: "mcp-assigned",
          name: "Jira",
          transport: "streamable_http",
          endpoint: "https://jira.example/mcp",
          healthMessage: "invalid_grant",
          allBots: false,
          assignments: [{ botId: "bot-1" }],
        },
      ],
    });
    const result = await preflightRunCredentials(
      hold,
      makeParts({ sourceText: "Check open items" }),
    );
    expect(result).toEqual({ paused: true });
    expect(createdMessages).toHaveLength(1);
    expect(pauseRunForInput).toHaveBeenCalledOnce();
  });

  it("pauses a user run when a box-wide broken MCP server is mentioned by name", async () => {
    const { hold, createdMessages, pauseRunForInput } = makeHold({
      trigger: "user",
      mcpServers: [
        {
          id: "mcp-notion",
          name: "Notion",
          transport: "streamable_http",
          endpoint: "https://notion.example/mcp",
          healthMessage: "OAuth token expired",
          allBots: true,
          assignments: [],
        },
      ],
    });
    const result = await preflightRunCredentials(
      hold,
      makeParts({ sourceText: "Look up our roadmap in notion please" }),
    );
    expect(result).toEqual({ paused: true });
    expect(createdMessages).toHaveLength(1);
    expect(pauseRunForInput).toHaveBeenCalledOnce();
  });

  it("returns paused false when an MCP reconnect card is already open or dismissed", async () => {
    const { hold, createdMessages, pauseRunForInput } = makeHold({
      trigger: "routine",
      mcpServers: [
        {
          id: "mcp-expired",
          name: "Linear",
          transport: "streamable_http",
          endpoint: "https://linear.example/mcp",
          healthMessage: MCP_OAUTH_REAUTH_MESSAGE,
          allBots: true,
          assignments: [],
        },
      ],
      messages: [
        {
          id: "prev-card",
          runId: "run-0",
          blocks: [
            {
              kind: "mcp_approval",
              name: "Linear",
              serverId: "mcp-expired",
              transport: "streamable_http",
              endpoint: "https://linear.example/mcp",
              needsOAuth: true,
              status: "dismissed",
            },
          ],
        },
      ],
    });
    const result = await preflightRunCredentials(hold, makeParts());
    expect(result).toEqual({ paused: false });
    expect(createdMessages).toHaveLength(0);
    expect(pauseRunForInput).not.toHaveBeenCalled();
  });

  it("gracefully skips MCP check when prisma.mcpServer.findMany is absent", async () => {
    const { hold } = makeHold({ trigger: "routine", omitMcpFindMany: true });
    const result = await preflightRunCredentials(hold, makeParts());
    expect(result).toEqual({ paused: false });
  });

  it("posts app_connect card, pauses run, and notifies help for routine error connections", async () => {
    const { hold, notify, pauseRunForInput, notificationSend, createdMessages, appendedEvents } =
      makeHold({
        trigger: "routine",
      });
    const result = await preflightRunCredentials(
      hold,
      makeParts({
        storedConnections: [
          {
            id: "conn-1",
            connectorId: "composio",
            provider: "gmail",
            displayName: "Gmail",
            status: "error",
          },
        ],
      }),
    );
    expect(result).toEqual({ paused: true });
    expect(createdMessages).toHaveLength(1);
    expect(createdMessages[0]?.clientNonce).toBe("preflight-connect:conn-1:run-1");
    expect(createdMessages[0]?.blocks).toEqual([
      {
        kind: "app_connect",
        connectorId: "composio",
        provider: "gmail",
        name: "Gmail",
        description: "Reconnect Gmail to continue.",
        logo: null,
        status: "pending",
      },
    ]);
    expect(appendedEvents).toHaveLength(1);
    expect(notify).toHaveBeenCalledOnce();
    expect(pauseRunForInput).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run-1",
        attemptId: "attempt-1",
        leaseOwner: "worker-1",
        leaseFence: 3,
        blocks: [],
      }),
    );
    expect(notificationSend).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "help" }),
      expect.anything(),
    );
  });

  it("skips unrelated error connection on user runs but pauses when mentioned", async () => {
    const conn = {
      id: "conn-gh",
      connectorId: "composio",
      provider: "github",
      displayName: "GitHub",
      status: "error",
    };

    const unrelated = makeHold({ trigger: "user" });
    const skipped = await preflightRunCredentials(
      unrelated.hold,
      makeParts({ sourceText: "What is 2+2?", storedConnections: [conn] }),
    );
    expect(skipped).toEqual({ paused: false });
    expect(unrelated.pauseRunForInput).not.toHaveBeenCalled();

    const mentioned = makeHold({ trigger: "user" });
    const paused = await preflightRunCredentials(
      mentioned.hold,
      makeParts({ sourceText: "Check my open GitHub PRs", storedConnections: [conn] }),
    );
    expect(paused).toEqual({ paused: true });
    expect(mentioned.pauseRunForInput).toHaveBeenCalledOnce();
  });

  it("dedupes error connection when an open app_connect card already exists", async () => {
    const { hold, pauseRunForInput } = makeHold({
      trigger: "routine",
      messages: [
        {
          id: "existing-card",
          runId: "run-0",
          blocks: [
            {
              kind: "app_connect",
              connectorId: "composio",
              provider: "gmail",
              name: "Gmail",
              description: "Reconnect Gmail to continue.",
              logo: null,
              status: "pending",
            },
          ],
        },
      ],
    });
    const result = await preflightRunCredentials(
      hold,
      makeParts({
        storedConnections: [
          {
            id: "conn-1",
            connectorId: "composio",
            provider: "gmail",
            displayName: "Gmail",
            status: "error",
          },
        ],
      }),
    );
    expect(result).toEqual({ paused: false });
    expect(pauseRunForInput).not.toHaveBeenCalled();
  });
});
