import type { RealtimeFanout } from "@rakazo/adapter-kit";
import { ClientError, meetingTranscriptMessage } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { editThreadMessage } from "./edit-message.js";

type TestMessage = {
  id: string;
  threadId: string;
  seq: number;
  role: "user" | "bot" | "system";
  blocks: unknown;
  authorUserId?: string | null;
  replyToMessageId?: string | null;
  replyQuotes?: unknown;
  editedAt?: Date | null;
};

function createEditHarness(options: {
  messages: TestMessage[];
  threadUserId?: string;
  historyCompactedUpToSeq?: number | null;
  historyCompactionSummary?: string | null;
  historyCompactionGeneration?: number;
  users?: Array<{ id: string; name: string }>;
}) {
  const thread = {
    id: "thread-1",
    spaceId: "space-1",
    botId: "bot-1",
    userId: options.threadUserId ?? "user-1",
    nextEventSeq: 20,
    nextMessageSeq: options.messages.length,
    historyCompactedUpToSeq: options.historyCompactedUpToSeq ?? null,
    historyCompactionSummary: options.historyCompactionSummary ?? null,
    historyCompactionGeneration: options.historyCompactionGeneration ?? 1,
    historyCompactionRetryAfterSeq: 5 as number | null,
  };
  const messages = options.messages.map((m) => ({
    authorUserId: null,
    replyToMessageId: null,
    replyQuotes: null,
    editedAt: null,
    ...m,
  }));
  const users = options.users ?? [{ id: "user-1", name: "Alice" }];
  const createdEvents: Array<{ type: string; payload: Record<string, unknown>; seq: number }> = [];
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
        if ("historyCompactionRetryAfterSeq" in data) {
          thread.historyCompactionRetryAfterSeq = data.historyCompactionRetryAfterSeq as
            | number
            | null;
        }
        return { ...thread };
      }),
    },
    message: {
      findFirst: vi.fn(async (args: { where: { id: string; threadId: string } }) => {
        return (
          messages.find((m) => m.id === args.where.id && m.threadId === args.where.threadId) ?? null
        );
      }),
      update: vi.fn(
        async (args: { where: { id: string }; data: { blocks: unknown; editedAt: Date } }) => {
          const target = messages.find((m) => m.id === args.where.id);
          if (!target) throw new Error("not found");
          target.blocks = args.data.blocks;
          target.editedAt = args.data.editedAt;
          return { ...target };
        },
      ),
    },
    user: {
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => {
        return users.filter((u) => args.where.id.in.includes(u.id));
      }),
    },
    event: {
      create: vi.fn(
        async (args: {
          data: {
            spaceId: string;
            threadId: string;
            botId: string;
            seq: number;
            type: string;
            payload: Record<string, unknown>;
          };
        }) => {
          const row = {
            id: `evt-${args.data.seq}`,
            createdAt: new Date("2027-03-09T12:00:00Z"),
            ...args.data,
          };
          createdEvents.push({ type: row.type, payload: row.payload, seq: row.seq });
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

  return { prisma, tx, realtime, thread, messages, createdEvents, publishedRealtime };
}

describe("editThreadMessage", () => {
  it("edits the first text block, preserves non-text blocks, updates editedAt, and emits thread.message.updated", async () => {
    const imageBlock = {
      kind: "image",
      artifactId: "art-1",
      mimeType: "image/png",
      name: "pic.png",
    };
    const harness = createEditHarness({
      messages: [
        {
          id: "m1",
          threadId: "thread-1",
          seq: 2,
          role: "user",
          authorUserId: "user-1",
          blocks: [imageBlock, { kind: "text", text: "old prompt" }],
        },
      ],
    });

    const result = await editThreadMessage(
      harness.prisma,
      {
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        messageId: "m1",
        actorUserId: "user-1",
        text: "  new prompt  ",
      },
      harness.realtime,
    );

    expect(result.messageId).toBe("m1");
    expect(result.invalidatedCompactionGeneration).toBeNull();
    expect(result.blocks).toEqual([imageBlock, { kind: "text", text: "new prompt" }]);
    expect(harness.messages[0]!.editedAt).toBeInstanceOf(Date);
    expect(result.editedAt).toBe(harness.messages[0]!.editedAt!.toISOString());
    expect(harness.createdEvents).toEqual([
      expect.objectContaining({
        type: "thread.message.updated",
        payload: {
          messageId: "m1",
          seq: 2,
          role: "user",
          author: { id: "user-1", name: "Alice" },
          blocks: [imageBlock, { kind: "text", text: "new prompt" }],
          editedAt: result.editedAt,
        },
      }),
    ]);
    expect(harness.publishedRealtime).toEqual([
      {
        channel: "thread:thread-1",
        payload: JSON.stringify({ cursor: harness.createdEvents[0]!.seq }),
      },
    ]);
  });

  it("preserves meeting transcript wrapper when editing a recorded speech block", async () => {
    const harness = createEditHarness({
      messages: [
        {
          id: "m-voice",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: meetingTranscriptMessage("old speech") }],
        },
      ],
    });

    const result = await editThreadMessage(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageId: "m-voice",
      actorUserId: "user-1",
      text: "corrected speech",
    });

    expect(harness.messages[0]!.blocks).toEqual([
      { kind: "text", text: meetingTranscriptMessage("corrected speech") },
    ]);
    expect(result.blocks).toEqual([{ kind: "text", text: "corrected speech" }]);
  });

  it("allows legacy null authorUserId messages when actor is the thread owner", async () => {
    const harness = createEditHarness({
      threadUserId: "owner-1",
      messages: [
        {
          id: "m-legacy",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          authorUserId: null,
          blocks: [{ kind: "text", text: "before" }],
        },
      ],
    });

    const result = await editThreadMessage(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageId: "m-legacy",
      actorUserId: "owner-1",
      text: "after",
    });

    expect(result.blocks).toEqual([{ kind: "text", text: "after" }]);
  });

  it("rejects missing, bot, other-user, channel, reaction, and non-text messages", async () => {
    const harness = createEditHarness({
      messages: [
        {
          id: "m-bot",
          threadId: "thread-1",
          seq: 0,
          role: "bot",
          blocks: [{ kind: "text", text: "reply" }],
        },
        {
          id: "m-other",
          threadId: "thread-1",
          seq: 1,
          role: "user",
          authorUserId: "user-2",
          blocks: [{ kind: "text", text: "theirs" }],
        },
        {
          id: "m-channel",
          threadId: "thread-1",
          seq: 2,
          role: "user",
          authorUserId: "user-1",
          blocks: [
            { kind: "channel_message", provider: "slack", channelId: "c1" },
            { kind: "text", text: "from slack" },
          ],
        },
        {
          id: "m-reaction",
          threadId: "thread-1",
          seq: 3,
          role: "user",
          authorUserId: "user-1",
          replyToMessageId: "m-bot",
          blocks: [{ kind: "text", text: "👍" }],
        },
        {
          id: "m-notext",
          threadId: "thread-1",
          seq: 4,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "image", artifactId: "a1", mimeType: "image/png", name: "x.png" }],
        },
      ],
    });

    const base = {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      actorUserId: "user-1",
      text: "edited",
    };

    await expect(
      editThreadMessage(harness.prisma, { ...base, messageId: "missing" }),
    ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    await expect(
      editThreadMessage(harness.prisma, { ...base, messageId: "m-bot" }),
    ).rejects.toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(
      editThreadMessage(harness.prisma, { ...base, messageId: "m-other" }),
    ).rejects.toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(
      editThreadMessage(harness.prisma, { ...base, messageId: "m-channel" }),
    ).rejects.toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(
      editThreadMessage(harness.prisma, { ...base, messageId: "m-reaction" }),
    ).rejects.toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    await expect(
      editThreadMessage(harness.prisma, { ...base, messageId: "m-notext" }),
    ).rejects.toThrow(expect.objectContaining({ code: "BAD_REQUEST" }));
    await expect(
      editThreadMessage(harness.prisma, { ...base, messageId: "m-bot", text: "   " }),
    ).rejects.toThrow(ClientError);
  });

  it("invalidates compacted summary when editing a message at or before historyCompactedUpToSeq", async () => {
    const harness = createEditHarness({
      messages: [
        {
          id: "m0",
          threadId: "thread-1",
          seq: 0,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: "first" }],
        },
        {
          id: "m2",
          threadId: "thread-1",
          seq: 2,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: "compacted" }],
        },
      ],
      historyCompactedUpToSeq: 3,
      historyCompactionSummary: "old summary",
      historyCompactionGeneration: 4,
    });

    const result = await editThreadMessage(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageId: "m2",
      actorUserId: "user-1",
      text: "revised",
    });

    expect(result.invalidatedCompactionGeneration).toBe(4);
    expect(harness.thread.historyCompactedUpToSeq).toBe(1);
    expect(harness.thread.historyCompactionSummary).toBeNull();
    expect(harness.thread.historyCompactionGeneration).toBe(5);
    expect(harness.thread.historyCompactionRetryAfterSeq).toBeNull();

    // Editing seq 0 resets historyCompactedUpToSeq to null.
    const result0 = await editThreadMessage(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageId: "m0",
      actorUserId: "user-1",
      text: "revised first",
    });
    expect(result0.invalidatedCompactionGeneration).toBe(5);
    expect(harness.thread.historyCompactedUpToSeq).toBeNull();
    expect(harness.thread.historyCompactionGeneration).toBe(6);
  });

  it("keeps compacted summary intact when editing a message after historyCompactedUpToSeq", async () => {
    const harness = createEditHarness({
      messages: [
        {
          id: "m5",
          threadId: "thread-1",
          seq: 5,
          role: "user",
          authorUserId: "user-1",
          blocks: [{ kind: "text", text: "recent" }],
        },
      ],
      historyCompactedUpToSeq: 2,
      historyCompactionSummary: "still valid",
      historyCompactionGeneration: 3,
    });

    const result = await editThreadMessage(harness.prisma, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      messageId: "m5",
      actorUserId: "user-1",
      text: "updated recent",
    });

    expect(result.invalidatedCompactionGeneration).toBeNull();
    expect(harness.thread.historyCompactedUpToSeq).toBe(2);
    expect(harness.thread.historyCompactionSummary).toBe("still valid");
    expect(harness.thread.historyCompactionGeneration).toBe(3);
  });
});
