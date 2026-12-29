import { describe, expect, it, vi } from "vitest";
import { editMessageInThread } from "./thread-edit.js";

function createDeps(editResult?: {
  editedAt?: string;
  blocks?: Array<{ kind: "text"; text: string }>;
  invalidatedCompactionGeneration?: number | null;
}) {
  return {
    prisma: {} as never,
    events: {
      editMessage: vi.fn(async () => ({
        messageId: "m1",
        editedAt: editResult?.editedAt ?? "2027-03-09T12:00:00.000Z",
        blocks: editResult?.blocks ?? [{ kind: "text", text: "updated" }],
        invalidatedCompactionGeneration: editResult?.invalidatedCompactionGeneration ?? null,
      })),
    } as never,
    jobs: {} as never,
    memoryProviders: {} as never,
  };
}

const actor = { userId: "user-1", spaceId: "space-1" } as never;

describe("editMessageInThread", () => {
  it("edits a message and purges invalidated compaction memory on shared threads", async () => {
    const resolveThreadTarget = vi.fn(async () => ({
      kind: "bot" as const,
      botId: "bot-1",
      threadId: "thread-1",
      bot: { thread: { memberUserId: null } },
    })) as never;
    const purgeClearedThreadMemory = vi.fn(async () => undefined);
    const deps = createDeps({
      editedAt: "2027-03-09T12:00:00.000Z",
      blocks: [{ kind: "text", text: "revised" }],
      invalidatedCompactionGeneration: 4,
    });

    const result = await editMessageInThread(
      deps,
      actor,
      { botId: "bot-1", messageId: "m1", text: "revised" },
      { resolveThreadTarget, purgeClearedThreadMemory },
    );

    expect(result).toEqual({
      ok: true,
      editedAt: "2027-03-09T12:00:00.000Z",
      blocks: [{ kind: "text", text: "revised" }],
    });
    expect(
      (deps.events as unknown as { editMessage: ReturnType<typeof vi.fn> }).editMessage,
    ).toHaveBeenCalledWith({
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageId: "m1",
      actorUserId: "user-1",
      text: "revised",
    });
    expect(purgeClearedThreadMemory).toHaveBeenCalledWith(deps, actor, expect.anything(), 4);
  });

  it("skips external memory purge when compaction was not invalidated or on private member threads", async () => {
    const resolvePrivateTarget = vi.fn(async () => ({
      kind: "bot" as const,
      botId: "bot-1",
      threadId: "thread-private",
      bot: { thread: { memberUserId: "user-1" } },
    })) as never;
    const purgeClearedThreadMemory = vi.fn(async () => undefined);
    const deps = createDeps({ invalidatedCompactionGeneration: 3 });

    await editMessageInThread(
      deps,
      actor,
      { botId: "bot-1", sideThreadId: "side-1", messageId: "m1", text: "revised" },
      { resolveThreadTarget: resolvePrivateTarget, purgeClearedThreadMemory },
    );

    expect(purgeClearedThreadMemory).not.toHaveBeenCalled();
    expect(
      (deps.events as unknown as { editMessage: ReturnType<typeof vi.fn> }).editMessage,
    ).toHaveBeenCalledWith({
      spaceId: "space-1",
      threadId: "thread-private",
      botId: "bot-1",
      memberUserId: "user-1",
      sideChat: true,
      messageId: "m1",
      actorUserId: "user-1",
      text: "revised",
    });

    const resolveGroupTarget = vi.fn(async () => ({
      kind: "group" as const,
      groupId: "group-1",
      threadId: "thread-group",
      memberBotIds: ["bot-2"],
    })) as never;
    const groupDeps = createDeps({ invalidatedCompactionGeneration: null });

    await editMessageInThread(
      groupDeps,
      actor,
      { groupId: "group-1", messageId: "m2", text: "group edit" },
      { resolveThreadTarget: resolveGroupTarget, purgeClearedThreadMemory },
    );

    expect(purgeClearedThreadMemory).not.toHaveBeenCalled();
    expect(
      (groupDeps.events as unknown as { editMessage: ReturnType<typeof vi.fn> }).editMessage,
    ).toHaveBeenCalledWith({
      spaceId: "space-1",
      threadId: "thread-group",
      botId: "bot-2",
      groupId: "group-1",
      messageId: "m2",
      actorUserId: "user-1",
      text: "group edit",
    });
  });
});
