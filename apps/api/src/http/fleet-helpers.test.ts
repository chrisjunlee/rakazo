import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { fetchFleetHelpersByBot } from "./fleet-helpers.js";

function makeHelperRow(overrides: Record<string, unknown> = {}) {
  const id = (overrides.id as string) ?? "run-l1";
  const isLevel2 = Boolean(overrides.helperBotId);
  const createdAt = (overrides.createdAt as Date) ?? new Date("2026-12-31T08:00:00.000Z");
  const sourceThreadId =
    (overrides.sourceThreadId as string) ?? (isLevel2 ? "helper-thread-l1" : "main-thread");
  const blocks = (overrides.blocks as unknown[]) ?? [
    {
      kind: "subagent",
      agentId: `agent-${id}`,
      name: (overrides.name as string) ?? id,
      task: (overrides.task as string) ?? "do work",
      status: (overrides.blockStatus as string) ?? "running",
      startedAt: createdAt.toISOString(),
    },
  ];
  return {
    id,
    botId: "bot-1",
    spaceId: "space-1",
    threadId: (overrides.threadId as string) ?? `helper-thread-${id}`,
    sourceMessageId: (overrides.sourceMessageId as string) ?? `msg-${id}`,
    delegatedFromRunId: (overrides.delegatedFromRunId as string | null) ?? "root-run",
    botOutcomeReturnedAt: (overrides.botOutcomeReturnedAt as Date | null) ?? null,
    status: (overrides.status as string) ?? "running",
    trigger: BACKGROUND_HELPER_TRIGGER,
    startedAt: (overrides.startedAt as Date | null) ?? createdAt,
    completedAt: (overrides.completedAt as Date | null) ?? null,
    createdAt,
    sourceMessage: {
      id: (overrides.sourceMessageId as string) ?? `msg-${id}`,
      threadId: sourceThreadId,
      seq: (overrides.seq as number) ?? 5,
      blocks,
      thread: {
        helperBotId: isLevel2 ? "bot-1" : null,
        reads: (overrides.reads as Array<{
          userId: string;
          lastReadSeq: number;
          unread: boolean;
        }>) ?? [{ userId: "user-1", lastReadSeq: 10, unread: false }],
      },
    },
  };
}

describe("fetchFleetHelpersByBot nested level-2 helpers", () => {
  it("nests level-2 helpers under their parent level-1 helper and promotes waiting parent status", async () => {
    const l1 = makeHelperRow({
      id: "l1",
      name: "Lead",
      status: "completed",
      blockStatus: "running",
      completedAt: new Date("2026-12-31T08:01:00.000Z"),
      botOutcomeReturnedAt: null,
      threadId: "helper-thread-l1",
      sourceThreadId: "main-thread",
    });
    const l2Running = makeHelperRow({
      id: "l2-a",
      name: "Leaf A",
      helperBotId: "bot-1",
      delegatedFromRunId: "l1",
      sourceThreadId: "helper-thread-l1",
      status: "running",
      blockStatus: "running",
    });
    const l2Blocked = makeHelperRow({
      id: "l2-b",
      name: "Leaf B",
      helperBotId: "bot-1",
      delegatedFromRunId: "l1",
      sourceThreadId: "helper-thread-l1",
      status: "waiting_input",
      blockStatus: "running",
    });

    const findMany = vi
      .fn()
      .mockResolvedValueOnce([l1, l2Running, l2Blocked])
      .mockResolvedValueOnce([]);

    const map = await fetchFleetHelpersByBot({ run: { findMany } } as never, {
      userId: "user-1",
      spaceIds: ["space-1"],
      bots: [{ id: "bot-1", thread: { id: "main-thread", nextMessageSeq: 12 } }],
      readByThread: new Map([["main-thread", { lastReadSeq: 10, unread: false }]]),
    });

    const helpers = map.get("bot-1") ?? [];
    expect(helpers).toHaveLength(1);
    expect(helpers[0]).toMatchObject({
      runId: "l1",
      depth: 1,
      parentRunId: null,
      status: "running",
      threadId: "main-thread",
    });
    expect(helpers[0]?.children).toHaveLength(2);
    expect(
      helpers[0]?.children?.map((c) => [c.runId, c.depth, c.parentRunId, c.threadId, c.status]),
    ).toEqual([
      ["l2-a", 2, "l1", "main-thread", "running"],
      ["l2-b", 2, "l1", "main-thread", "blocked"],
    ]);
  });

  it("recovers a parent level-1 helper and inherits unseen state for settled level-2 children", async () => {
    const l2Done = makeHelperRow({
      id: "l2-done",
      name: "Leaf Done",
      helperBotId: "bot-1",
      delegatedFromRunId: "l1-parent",
      sourceThreadId: "helper-thread-l1-parent",
      status: "completed",
      blockStatus: "completed",
      completedAt: new Date(),
      reads: [{ userId: "user-1", lastReadSeq: 0, unread: true }],
    });
    const l1Parent = makeHelperRow({
      id: "l1-parent",
      name: "Lead Parent",
      status: "completed",
      blockStatus: "completed",
      completedAt: new Date(Date.now() - 20 * 60 * 1000),
      botOutcomeReturnedAt: new Date(Date.now() - 20 * 60 * 1000),
      threadId: "helper-thread-l1-parent",
      sourceThreadId: "main-thread",
      seq: 8,
      reads: [{ userId: "user-1", lastReadSeq: 5, unread: false }],
    });

    const findMany = vi
      .fn()
      .mockResolvedValueOnce([l2Done])
      .mockResolvedValueOnce([l1Parent])
      .mockResolvedValueOnce([]);

    const map = await fetchFleetHelpersByBot({ run: { findMany } } as never, {
      userId: "user-1",
      spaceIds: ["space-1"],
      bots: [{ id: "bot-1", thread: { id: "main-thread", nextMessageSeq: 9 } }],
      readByThread: new Map([["main-thread", { lastReadSeq: 5, unread: false }]]),
    });

    const helpers = map.get("bot-1") ?? [];
    expect(helpers).toHaveLength(1);
    expect(helpers[0]).toMatchObject({
      runId: "l1-parent",
      unseen: true,
      depth: 1,
    });
    expect(helpers[0]?.children?.[0]).toMatchObject({
      runId: "l2-done",
      depth: 2,
      parentRunId: "l1-parent",
      unseen: true,
    });
  });
});
