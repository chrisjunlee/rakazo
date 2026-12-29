import type { ConnectionCatalogItem, MessageBlock } from "@rakazo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";
import { integrationTools } from "./run-tools-integrations.js";

const gmailEntry: ConnectionCatalogItem = {
  connectorId: "composio",
  slug: "gmail",
  name: "Gmail",
  logo: null,
  connected: false,
  noAuth: false,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("integrationTools.connect_app live run pause", () => {
  it("pauses the run via pauseRunForInput and sends a help notification when app_connect is pending", async () => {
    const stored: { blocks: MessageBlock[]; clientNonce: string; runId: string }[] = [];
    const publishChatAlert = vi.fn(async () => undefined);
    const pauseRunForInput = vi.fn(async () => ({ continuationRunId: null }));
    const notify = vi.fn(async () => undefined);
    const enqueueIn = vi.fn(async () => undefined);
    const enqueue = vi.fn(async () => undefined);

    const tx = {
      spacePolicy: { findUnique: async () => null },
      $executeRaw: vi.fn(),
      $queryRaw: vi.fn(async () => [{ seq: 1 }]),
      thread: {
        findUnique: vi.fn(async () => ({ nextSeq: 1, nextMessageSeq: 1 })),
        update: vi.fn(async () => ({ nextSeq: 2, nextMessageSeq: 2 })),
      },
      message: {
        findMany: vi.fn(async () => stored),
        findFirst: vi.fn(async () => null),
        create: vi.fn(
          async ({
            data,
          }: {
            data: { blocks: MessageBlock[]; clientNonce: string; runId: string };
          }) => {
            stored.push(data);
            return { id: "card-1", seq: 1, ...data };
          },
        ),
      },
      event: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "ev-1",
          seq: 1,
          ...data,
        })),
      },
      run: {
        findUnique: vi.fn(async () => ({ firstResponseAt: null })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
    };
    const prisma = {
      spacePolicy: { findUnique: async () => null },
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      run: {
        updateMany: vi.fn(async () => ({ count: 1 })),
        findFirst: vi.fn(async () => ({
          bot: {
            id: "bot-1",
            name: "Scout",
            color: "blue",
            avatarSet: "default",
            notifyOnFinish: true,
            userId: "user-1",
            access: "space",
          },
          thread: { groupId: null, externalConversationId: null, memberUserId: null },
        })),
      },
    };
    const provider = {
      describe: () => ({ id: "composio" }),
      catalog: vi.fn(async () => [gmailEntry]),
    };

    const ctx = {
      deps: {
        prisma,
        events: {
          notify,
          publishChatAlert,
          pauseRunForInput,
          append: vi.fn(async () => ({ seq: 2 })),
        },
        jobs: { enqueue, enqueueIn },
        connectors: { managedProviders: () => [provider] },
      },
      run: {
        id: "run-1",
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        userId: "user-1",
        trigger: "user",
        routineId: null,
        sourceMessageId: null,
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Scout" },
      thread: { id: "thread-1" },
      workerId: "worker-1",
      fence: 2,
      attempt: { id: "attempt-1" },
      context: {
        spaceId: "space-1",
        userId: "user-1",
        botId: "bot-1",
        operationId: "op-1",
        traceId: "trace-1",
        signal: new AbortController().signal,
      },
      computer: { checkpoint: { flush: vi.fn(async () => undefined) } },
      settleRunningHelpers: vi.fn(async () => undefined),
      source: { voiceCall: false, callEndRun: false },
      secrets: [],
      state: {
        lease: { valid: true },
        approval: { pausePending: false, request: undefined },
        effects: { pendingTurnCheckpoints: new Map(), storedTurnCheckpoint: false },
        reply: {
          assembled: "",
          messageSegments: [],
          currentTextSegment: "",
          pendingProgress: "",
          lastProgressAt: 0,
          hasStreamedText: false,
          workingNotes: [],
          narrationSoFar: "",
          textSinceLastStep: "",
          narrationStatus: undefined,
          pendingToolNames: [],
          toolCalls: [],
          toolOutcomes: new Map(),
          toolStepCalls: new Map(),
          keptResultChars: 0,
          assistantTurnBreakPending: false,
          redactor: { push: (t: string) => t, flush: () => "" },
        },
      },
    } as unknown as RunContext;

    const finish = vi.fn((r: unknown) => r);
    const call = {
      name: "connect_app",
      args: { app: "Gmail" },
      executionId: "exec-1",
      applied: { effect: { id: "eff-1" } },
      finish,
    } as unknown as ToolCall;

    await integrationTools.connect_app!(ctx, call);

    expect(stored).toHaveLength(1);
    expect(stored[0]?.blocks[0]).toMatchObject({
      kind: "app_connect",
      provider: "gmail",
      status: "pending",
    });
    expect(pauseRunForInput).toHaveBeenCalledOnce();
    expect(pauseRunForInput).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run-1",
        attemptId: "attempt-1",
        leaseOwner: "worker-1",
        leaseFence: 2,
        blocks: [],
      }),
    );
    expect(ctx.state.approval.pausePending).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    expect(publishChatAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        kind: "help",
        title: "Scout needs you to connect Gmail",
        botId: "bot-1",
        threadId: "thread-1",
      }),
    );
  });
});
