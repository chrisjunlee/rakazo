import type { Actor } from "@rakazo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resumeWaitingRunsForApp, resumeWaitingRunsForMcpServer } from "./resume-auth-runs.js";

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "user@example.test",
  isDeploymentOwner: false,
};

function fakeTx(seq: number) {
  return {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(async () => [{ seq, nextEventSeq: seq }]),
    thread: {
      update: vi.fn(async () => ({ nextSeq: seq + 1, nextEventSeq: seq + 1 })),
    },
    event: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: `ev-${seq}`,
        seq,
        ...data,
      })),
    },
    message: { update: vi.fn(async () => ({})) },
    run: { updateMany: vi.fn(async () => ({ count: 1 })) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resumeWaitingRunsForMcpServer", () => {
  it("flips pending mcp_approval cards, requeues waiting runs, and wakes them via wakeRun", async () => {
    const tx = fakeTx(42);
    const notify = vi.fn(async () => undefined);
    const enqueue = vi.fn(async () => undefined);
    const prisma = {
      run: {
        findMany: vi.fn(async () => [{ id: "run-paused", threadId: "thread-1", botId: "bot-1" }]),
      },
      message: {
        findMany: vi.fn(async () => [
          {
            id: "msg-1",
            threadId: "thread-1",
            botId: "bot-1",
            runId: "run-paused",
            blocks: [
              {
                kind: "mcp_approval",
                name: "Ledger",
                serverId: "srv-1",
                transport: "streamable_http",
                endpoint: "https://mcp.example.test/mcp",
                needsOAuth: true,
                status: "pending",
              },
            ],
          },
        ]),
      },
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };

    const resumed = await resumeWaitingRunsForMcpServer(
      { prisma: prisma as never, events: { notify }, jobs: { enqueue } },
      actor,
      "srv-1",
    );

    expect(resumed).toEqual(["run-paused"]);
    expect(tx.message.update).toHaveBeenCalledOnce();
    expect(tx.run.updateMany).toHaveBeenCalledWith({
      where: {
        id: "run-paused",
        spaceId: "space-1",
        userId: "user-1",
        status: "waiting_input",
      },
      data: { status: "queued", leaseOwner: null, leaseExpiresAt: null, wakeAt: null },
    });
    expect(notify).toHaveBeenCalledWith("thread-1", 42);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "run.continue", payload: { runId: "run-paused" } }),
    );
  });
});

describe("resumeWaitingRunsForApp", () => {
  it("flips pending app_connect cards, requeues waiting runs, and wakes them via wakeRun", async () => {
    const tx = fakeTx(42);
    const notify = vi.fn(async () => undefined);
    const enqueue = vi.fn(async () => undefined);
    const prisma = {
      run: {
        findMany: vi.fn(async () => [{ id: "run-app", threadId: "thread-2", botId: "bot-2" }]),
      },
      message: {
        findMany: vi.fn(async () => [
          {
            id: "msg-2",
            threadId: "thread-2",
            botId: "bot-2",
            runId: "run-app",
            blocks: [
              {
                kind: "app_connect",
                connectorId: "composio",
                provider: "gmail",
                name: "Gmail",
                description: "Email",
                logo: null,
                status: "pending",
              },
            ],
          },
        ]),
      },
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };

    const resumed = await resumeWaitingRunsForApp(
      { prisma: prisma as never, events: { notify }, jobs: { enqueue } },
      actor,
      { connectorId: "composio", provider: "gmail", defaultConnectorId: "composio" },
    );

    expect(resumed).toEqual(["run-app"]);
    expect(tx.message.update).toHaveBeenCalledOnce();
    expect(tx.run.updateMany).toHaveBeenCalledWith({
      where: {
        id: "run-app",
        spaceId: "space-1",
        userId: "user-1",
        status: "waiting_input",
      },
      data: { status: "queued", leaseOwner: null, leaseExpiresAt: null, wakeAt: null },
    });
    expect(notify).toHaveBeenCalledWith("thread-2", 42);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "run.continue", payload: { runId: "run-app" } }),
    );
  });
});
