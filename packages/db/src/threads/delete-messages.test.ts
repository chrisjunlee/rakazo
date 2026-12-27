import type { RealtimeFanout } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { deleteThreadMessages } from "./delete-messages.js";

type TestMessage = {
  id: string;
  threadId: string;
  seq: number;
  role: "user" | "bot" | "system";
  blocks: Array<Record<string, unknown>>;
  authorUserId?: string | null;
  replyToMessageId?: string | null;
  runId?: string | null;
  clientNonce?: string | null;
  pinnedAt?: Date | null;
  cartedAt?: Date | null;
};

type TestRun = {
  id: string;
  taskId: string;
  userId: string;
  spaceId: string;
  threadId: string;
  botId: string;
  status: string;
  trigger: string;
  sourceMessageId?: string | null;
  createdAt?: Date;
  completedAt?: Date | null;
  leaseOwner?: string | null;
  leaseFence?: number;
  firstResponseAt?: Date | null;
  routineId?: string | null;
};

function createDeleteHarness(options: {
  messages: TestMessage[];
  runs?: TestRun[];
  screenshots?: Array<{ id: string; storageKey: string; runId: string }>;
  nextMessageSeq?: number;
  historyCompactedUpToSeq?: number | null;
  historyCompactionSummary?: string | null;
  historyCompactionGeneration?: number;
  deletedMessageSeqs?: number[];
}) {
  const thread = {
    id: "thread-1",
    spaceId: "space-1",
    botId: "bot-1",
    userId: "user-1",
    nextEventSeq: 10,
    nextMessageSeq: options.nextMessageSeq ?? options.messages.length,
    historyCompactedUpToSeq: options.historyCompactedUpToSeq ?? null,
    historyCompactionSummary: options.historyCompactionSummary ?? null,
    historyCompactionGeneration: options.historyCompactionGeneration ?? 1,
    historyCompactionRetryAfterSeq: null as number | null,
    deletedMessageSeqs: [...(options.deletedMessageSeqs ?? [])],
  };
  let messages = options.messages.map((m) => ({
    authorUserId: null,
    replyToMessageId: null,
    runId: null,
    clientNonce: null,
    pinnedAt: null,
    cartedAt: null,
    ...m,
  }));
  const runs = (options.runs ?? []).map((r) => ({
    createdAt: new Date("2026-01-01T00:00:00Z"),
    completedAt: null,
    leaseOwner: null,
    leaseFence: 0,
    firstResponseAt: null,
    routineId: null,
    ...r,
  }));
  const screenshots = [...(options.screenshots ?? [])];
  const createdEvents: Array<{
    type: string;
    payload: unknown;
    runId?: string | null;
    seq: number;
  }> = [];
  const deletedEventFilters: unknown[] = [];
  const prunedNonces: Array<Record<string, unknown>> = [];
  const publishedRealtime: Array<{ channel: string; payload: string }> = [];

  const tx = {
    $queryRaw: vi.fn(async () => []),
    thread: {
      update: vi.fn(async (args: { data: Record<string, unknown> }) => {
        const data = args.data;
        if (typeof data.nextEventSeq === "object" && data.nextEventSeq !== null) {
          thread.nextEventSeq += (data.nextEventSeq as { increment: number }).increment;
        }
        if ("historyCompactedUpToSeq" in data) {
          thread.historyCompactedUpToSeq = data.historyCompactedUpToSeq as number | null;
        }
        if ("historyCompactionSummary" in data) {
          thread.historyCompactionSummary = data.historyCompactionSummary as string | null;
        }
        if (
          typeof data.historyCompactionGeneration === "object" &&
          data.historyCompactionGeneration !== null
        ) {
          thread.historyCompactionGeneration += (
            data.historyCompactionGeneration as { increment: number }
          ).increment;
        }
        if ("deletedMessageSeqs" in data) {
          thread.deletedMessageSeqs = [...(data.deletedMessageSeqs as number[])];
        }
        return { ...thread };
      }),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    message: {
      findMany: vi.fn(
        async (args: {
          where: {
            threadId?: string | { in: string[] };
            id?: { in?: string[]; notIn?: string[] };
            replyToMessageId?: { in: string[] };
            role?: string;
            runId?: { in?: string[]; not?: null };
          };
        }) => {
          return messages.filter((m) => {
            if (typeof args.where.threadId === "string" && m.threadId !== args.where.threadId)
              return false;
            if (args.where.id?.in && !args.where.id.in.includes(m.id)) return false;
            if (args.where.id?.notIn?.includes(m.id)) return false;
            if (
              args.where.replyToMessageId?.in &&
              (!m.replyToMessageId || !args.where.replyToMessageId.in.includes(m.replyToMessageId))
            )
              return false;
            if (args.where.role && m.role !== args.where.role) return false;
            if (args.where.runId?.in && (!m.runId || !args.where.runId.in.includes(m.runId)))
              return false;
            return true;
          });
        },
      ),
      findFirst: vi.fn(async () => {
        const sorted = [...messages].sort((a, b) => a.seq - b.seq);
        return sorted[0] ?? null;
      }),
      deleteMany: vi.fn(async (args: { where: { id?: { in: string[] } } }) => {
        const ids = args.where.id?.in ?? [];
        const before = messages.length;
        messages = messages.filter((m) => !ids.includes(m.id));
        return { count: before - messages.length };
      }),
    },
    run: {
      findMany: vi.fn(
        async (args: {
          where: { status?: { in: string[] }; OR?: Array<Record<string, unknown>> };
        }) => {
          return runs.filter((run) => {
            if (args.where.status?.in && !args.where.status.in.includes(run.status)) return false;
            return (args.where.OR ?? []).some((cond) => {
              if (
                cond.sourceMessageId &&
                typeof cond.sourceMessageId === "object" &&
                "in" in cond.sourceMessageId
              ) {
                return Boolean(
                  run.sourceMessageId &&
                    (cond.sourceMessageId as { in: string[] }).in.includes(run.sourceMessageId),
                );
              }
              if (cond.id && typeof cond.id === "object" && "in" in cond.id) {
                const matchesId = (cond.id as { in: string[] }).in.includes(run.id);
                const matchesStatus = !cond.status || run.status === cond.status;
                return matchesId && matchesStatus;
              }
              return false;
            });
          });
        },
      ),
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        return runs.find((run) => run.id === args.where.id) ?? null;
      }),
      updateManyAndReturn: vi.fn(async (args: { where: { id: { in: string[] } } }) => {
        const matched = runs.filter((run) => args.where.id.in.includes(run.id));
        for (const run of matched) {
          run.status = "cancelled";
          run.completedAt = new Date();
        }
        return matched.map((run) => ({ id: run.id }));
      }),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    attempt: { updateMany: vi.fn(async () => ({ count: 0 })) },
    task: { updateMany: vi.fn(async () => ({ count: 0 })) },
    externalEffect: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    computerExecutionLease: { updateMany: vi.fn(async () => ({ count: 0 })) },
    artifact: {
      findMany: vi.fn(async (args: { where: { runId: { in: string[] } } }) =>
        screenshots.filter((s) => args.where.runId.in.includes(s.runId)),
      ),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    prunedMessageNonce: {
      createMany: vi.fn(async (args: { data: Array<Record<string, unknown>> }) => {
        prunedNonces.push(...args.data);
        return { count: args.data.length };
      }),
    },
    event: {
      deleteMany: vi.fn(async (args: { where: unknown }) => {
        deletedEventFilters.push(args.where);
        return { count: 0 };
      }),
      create: vi.fn(
        async (args: {
          data: {
            spaceId: string;
            threadId: string;
            botId: string;
            seq: number;
            type: string;
            payload: unknown;
            runId?: string | null;
          };
        }) => {
          const row = {
            id: `evt-${args.data.seq}`,
            createdAt: new Date("2026-01-01T00:00:00Z"),
            ...args.data,
          };
          createdEvents.push({
            type: row.type,
            payload: row.payload,
            runId: row.runId,
            seq: row.seq,
          });
          return row;
        },
      ),
    },
  };

  const prisma = {
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaClient;

  const realtime: RealtimeFanout = {
    describe: vi.fn(),
    publish: vi.fn(async (channel: string, payload: string) => {
      publishedRealtime.push({ channel, payload });
    }),
    subscribe: vi.fn(),
    close: vi.fn(),
  };

  return {
    prisma,
    tx,
    realtime,
    thread,
    getMessages: () => messages,
    runs,
    createdEvents,
    deletedEventFilters,
    prunedNonces,
    publishedRealtime,
  };
}

describe("deleteThreadMessages", () => {
  it("deletes requested messages, cascades orphaned reactions, records deletedMessageSeqs and nonces, and emits thread.message.deleted", async () => {
    const harness = createDeleteHarness({
      messages: [
        {
          id: "m0",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: "ping" }],
          clientNonce: "nonce-0",
        },
        {
          id: "m1",
          threadId: "thread-1",
          seq: 1,
          role: "bot",
          blocks: [{ kind: "text", text: "pong" }],
          pinnedAt: new Date(),
        },
        {
          id: "m2",
          threadId: "thread-1",
          seq: 2,
          role: "user",
          authorUserId: "user-1",
          replyToMessageId: "m1",
          blocks: [{ kind: "text", text: "👍" }],
        },
        {
          id: "m3",
          threadId: "thread-1",
          seq: 3,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: "keep me" }],
        },
      ],
    });

    const result = await deleteThreadMessages(
      harness.prisma,
      {
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        messageIds: ["m0", "m1"],
      },
      harness.realtime,
    );

    expect(result.deletedIds).toEqual(["m0", "m1", "m2"]);
    expect(result.pinsRemoved).toBe(true);
    expect(result.invalidatedCompactionGeneration).toBeNull();
    expect(harness.getMessages().map((m) => m.id)).toEqual(["m3"]);
    expect(harness.thread.deletedMessageSeqs).toEqual([0, 1, 2]);
    expect(harness.prunedNonces).toEqual([
      { threadId: "thread-1", clientNonce: "nonce-0", messageId: "m0", seq: 0 },
    ]);
    expect(harness.createdEvents).toEqual([
      expect.objectContaining({
        type: "thread.message.deleted",
        payload: { messageIds: ["m0", "m1", "m2"] },
      }),
    ]);
    expect(harness.publishedRealtime.some((p) => p.channel === "thread:thread-1")).toBe(true);
    expect(
      harness.publishedRealtime.some(
        (p) => p.channel.includes("space-1") && p.payload === "messagePins",
      ),
    ).toBe(true);
  });

  it("cancels queued or running runs started by deleted messages and removes their step screenshots", async () => {
    const harness = createDeleteHarness({
      messages: [
        {
          id: "m0",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: "test ping" }],
          runId: "run-1",
        },
      ],
      runs: [
        {
          id: "run-1",
          taskId: "task-1",
          userId: "user-1",
          spaceId: "space-1",
          threadId: "thread-1",
          botId: "bot-1",
          status: "queued",
          trigger: "user",
          sourceMessageId: "m0",
        },
      ],
      screenshots: [{ id: "art-1", storageKey: "screenshots/run-1.png", runId: "run-1" }],
    });

    const result = await deleteThreadMessages(
      harness.prisma,
      {
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        messageIds: ["m0"],
      },
      harness.realtime,
    );

    expect(result.cancelledRunIds).toEqual(["run-1"]);
    expect(result.removedStorageKeys).toEqual(["screenshots/run-1.png"]);
    expect(harness.runs[0]!.status).toBe("cancelled");
    expect(harness.createdEvents.map((e) => e.type)).toEqual([
      "run.cancelled",
      "thread.message.deleted",
    ]);
  });

  it("invalidates compacted summary and bumps generation when deleting a message at or before historyCompactedUpToSeq", async () => {
    const harness = createDeleteHarness({
      messages: [
        {
          id: "m0",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          blocks: [{ kind: "text", text: "a" }],
        },
        {
          id: "m1",
          threadId: "thread-1",
          seq: 1,
          role: "bot",
          blocks: [{ kind: "text", text: "b" }],
        },
        {
          id: "m2",
          threadId: "thread-1",
          seq: 2,
          role: "user",
          blocks: [{ kind: "text", text: "c" }],
        },
        {
          id: "m3",
          threadId: "thread-1",
          seq: 3,
          role: "bot",
          blocks: [{ kind: "text", text: "d" }],
        },
      ],
      historyCompactedUpToSeq: 1,
      historyCompactionSummary: "old summary including m1",
      historyCompactionGeneration: 3,
    });

    const result = await deleteThreadMessages(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageIds: ["m1"],
    });

    expect(result.invalidatedCompactionGeneration).toBe(3);
    expect(harness.thread.historyCompactionSummary).toBeNull();
    expect(harness.thread.historyCompactedUpToSeq).toBeNull();
    expect(harness.thread.historyCompactionGeneration).toBe(4);
    expect(harness.thread.deletedMessageSeqs).toEqual([1]);
  });

  it("keeps compacted summary intact when deleting only messages after historyCompactedUpToSeq", async () => {
    const harness = createDeleteHarness({
      messages: [
        {
          id: "m0",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          blocks: [{ kind: "text", text: "a" }],
        },
        {
          id: "m1",
          threadId: "thread-1",
          seq: 1,
          role: "bot",
          blocks: [{ kind: "text", text: "b" }],
        },
        {
          id: "m2",
          threadId: "thread-1",
          seq: 2,
          role: "user",
          blocks: [{ kind: "text", text: "test" }],
        },
        {
          id: "m3",
          threadId: "thread-1",
          seq: 3,
          role: "bot",
          blocks: [{ kind: "text", text: "reply" }],
        },
      ],
      historyCompactedUpToSeq: 1,
      historyCompactionSummary: "good summary",
      historyCompactionGeneration: 2,
    });

    const result = await deleteThreadMessages(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageIds: ["m2"],
    });

    expect(result.invalidatedCompactionGeneration).toBeNull();
    expect(harness.thread.historyCompactionSummary).toBe("good summary");
    expect(harness.thread.historyCompactedUpToSeq).toBe(1);
    expect(harness.thread.historyCompactionGeneration).toBe(2);
    expect(harness.thread.deletedMessageSeqs).toEqual([2]);
  });

  it("enforces onlyAuthorUserId for non-editor members", async () => {
    const harness = createDeleteHarness({
      messages: [
        {
          id: "m0",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: "mine" }],
        },
        {
          id: "m1",
          threadId: "thread-1",
          seq: 1,
          role: "bot",
          blocks: [{ kind: "text", text: "bot reply" }],
        },
      ],
    });

    await expect(
      deleteThreadMessages(harness.prisma, {
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        messageIds: ["m1"],
        onlyAuthorUserId: "user-1",
      }),
    ).rejects.toThrow(ClientError);

    const ownResult = await deleteThreadMessages(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageIds: ["m0"],
      onlyAuthorUserId: "user-1",
    });
    expect(ownResult.deletedIds).toEqual(["m0"]);
  });
});
