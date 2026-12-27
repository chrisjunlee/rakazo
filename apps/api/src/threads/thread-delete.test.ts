import { ClientError } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { deleteMessagesFromThread } from "./thread-delete.js";

function createDeps(deleteResult?: {
  deletedIds?: string[];
  cancelledRunIds?: string[];
  removedStorageKeys?: string[];
  invalidatedCompactionGeneration?: number | null;
}) {
  return {
    prisma: {} as never,
    events: {
      deleteMessages: vi.fn(async () => ({
        deletedIds: deleteResult?.deletedIds ?? ["m1"],
        event: null,
        cancelledRunIds: deleteResult?.cancelledRunIds ?? [],
        removedStorageKeys: deleteResult?.removedStorageKeys ?? [],
        invalidatedCompactionGeneration: deleteResult?.invalidatedCompactionGeneration ?? null,
        pinsRemoved: false,
        cartRemoved: false,
      })),
    } as never,
    jobs: {
      cancel: vi.fn(async () => undefined),
    } as never,
    artifacts: {
      remove: vi.fn(async () => undefined),
    } as never,
    memoryProviders: {} as never,
  };
}

const actor = { userId: "user-1", spaceId: "space-1" } as never;

describe("deleteMessagesFromThread", () => {
  it("allows editors to delete any message, cancels jobs, removes screenshots, and purges invalidated memory", async () => {
    const resolveThreadTarget = vi.fn(async () => ({
      kind: "bot" as const,
      botId: "bot-1",
      threadId: "thread-1",
      bot: { thread: { memberUserId: null } },
    })) as never;
    const assertEditableBotInSpace = vi.fn(async () => ({ id: "bot-1" }));
    const purgeClearedThreadMemory = vi.fn(async () => undefined);
    const deps = createDeps({
      deletedIds: ["m1", "m2"],
      cancelledRunIds: ["run-9"],
      removedStorageKeys: ["k1"],
      invalidatedCompactionGeneration: 4,
    });

    const result = await deleteMessagesFromThread(deps, actor, { botId: "bot-1" }, ["m1", "m2"], {
      resolveThreadTarget,
      assertEditableBotInSpace,
      purgeClearedThreadMemory,
    });

    expect(result).toEqual({ ok: true, deletedIds: ["m1", "m2"] });
    expect(
      (deps.events as unknown as { deleteMessages: ReturnType<typeof vi.fn> }).deleteMessages,
    ).toHaveBeenCalledWith({
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageIds: ["m1", "m2"],
    });
    expect(
      (deps.jobs as unknown as { cancel: ReturnType<typeof vi.fn> }).cancel,
    ).toHaveBeenCalledTimes(1);
    expect(
      (deps.artifacts as unknown as { remove: ReturnType<typeof vi.fn> }).remove,
    ).toHaveBeenCalledTimes(1);
    expect(purgeClearedThreadMemory).toHaveBeenCalledWith(deps, actor, expect.anything(), 4);
  });

  it("restricts non-editor members on a shared bot to deleting only their own messages", async () => {
    const resolveThreadTarget = vi.fn(async () => ({
      kind: "bot" as const,
      botId: "bot-1",
      threadId: "thread-1",
      bot: { thread: { memberUserId: null } },
    })) as never;
    const assertEditableBotInSpace = vi.fn(async () => {
      throw new ClientError("FORBIDDEN", "Only editors can edit this bot.");
    });
    const purgeClearedThreadMemory = vi.fn(async () => undefined);
    const deps = createDeps({ deletedIds: ["m1"] });

    await deleteMessagesFromThread(deps, actor, { botId: "bot-1" }, ["m1"], {
      resolveThreadTarget,
      assertEditableBotInSpace,
      purgeClearedThreadMemory,
    });

    expect(
      (deps.events as unknown as { deleteMessages: ReturnType<typeof vi.fn> }).deleteMessages,
    ).toHaveBeenCalledWith({
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageIds: ["m1"],
      onlyAuthorUserId: "user-1",
    });
  });

  it("skips bot edit check and external memory purge for private member threads", async () => {
    const resolveThreadTarget = vi.fn(async () => ({
      kind: "bot" as const,
      botId: "bot-1",
      threadId: "thread-private",
      bot: { thread: { memberUserId: "user-1" } },
    })) as never;
    const assertEditableBotInSpace = vi.fn(async () => ({ id: "bot-1" }));
    const purgeClearedThreadMemory = vi.fn(async () => undefined);
    const deps = createDeps({ deletedIds: ["m1"], invalidatedCompactionGeneration: 2 });

    await deleteMessagesFromThread(deps, actor, { botId: "bot-1" }, ["m1"], {
      resolveThreadTarget,
      assertEditableBotInSpace,
      purgeClearedThreadMemory,
    });

    expect(assertEditableBotInSpace).not.toHaveBeenCalled();
    expect(purgeClearedThreadMemory).not.toHaveBeenCalled();
    expect(
      (deps.events as unknown as { deleteMessages: ReturnType<typeof vi.fn> }).deleteMessages,
    ).toHaveBeenCalledWith({
      spaceId: "space-1",
      threadId: "thread-private",
      botId: "bot-1",
      memberUserId: "user-1",
      messageIds: ["m1"],
    });
  });
});
