import { describe, expect, it } from "vitest";
import type { LiveThreadSnapshot } from "../threads/thread-snapshot-events.js";
import { reduceThreadSnapshot } from "../threads/thread-snapshot-events.js";
import { canEditMessage, editableMessageText } from "./message-visibility.js";

describe("message edit helpers and realtime reducer", () => {
  it("checks edit eligibility across roles, authors, transient ids, and block types", () => {
    const textBlock = { kind: "text" as const, text: "hello" };

    expect(
      canEditMessage(
        { id: "m1", role: "user", author: { id: "u1" }, blocks: [textBlock] },
        { meId: "u1" },
      ),
    ).toBe(true);
    expect(
      canEditMessage(
        { id: "m1", role: "user", author: { id: "u1" }, blocks: [textBlock] },
        { canEditChat: false, meId: "u1" },
      ),
    ).toBe(true);
    expect(
      canEditMessage(
        { id: "m1", role: "user", author: { id: "u2" }, blocks: [textBlock] },
        { meId: "u1" },
      ),
    ).toBe(false);
    expect(
      canEditMessage({ id: "m1", role: "user", author: { id: "u1" }, blocks: [textBlock] }),
    ).toBe(false);

    // Legacy user messages without an explicit author are editable only when the viewer can edit the chat.
    expect(canEditMessage({ id: "m-legacy", role: "user", blocks: [textBlock] })).toBe(true);
    expect(
      canEditMessage(
        { id: "m-legacy", role: "user", blocks: [textBlock] },
        { canEditChat: false, meId: "u1" },
      ),
    ).toBe(false);

    // Non-user and transient messages are not editable.
    expect(canEditMessage({ id: "m2", role: "bot", blocks: [textBlock] }, { meId: "u1" })).toBe(
      false,
    );
    expect(canEditMessage({ id: "m3", role: "system", blocks: [textBlock] }, { meId: "u1" })).toBe(
      false,
    );
    expect(
      canEditMessage(
        { id: "progress:r1", role: "user", author: { id: "u1" }, blocks: [textBlock] },
        { meId: "u1" },
      ),
    ).toBe(false);
    expect(
      canEditMessage(
        { id: "subagent:a1", role: "user", author: { id: "u1" }, blocks: [textBlock] },
        { meId: "u1" },
      ),
    ).toBe(false);
    expect(
      canEditMessage(
        { id: "pending:1", role: "user", author: { id: "u1" }, blocks: [textBlock] },
        { meId: "u1" },
      ),
    ).toBe(false);

    // Delivery, peer receipt, channel, reaction, and image-only messages are not editable.
    expect(
      canEditMessage(
        {
          id: "m-delivery",
          role: "user",
          author: { id: "u1" },
          blocks: [{ kind: "delivery", source: "webhook" } as never, textBlock],
        },
        { meId: "u1" },
      ),
    ).toBe(false);
    expect(
      canEditMessage(
        {
          id: "m-peer",
          role: "user",
          author: { id: "u1" },
          blocks: [
            { kind: "bot_message_sent", toBotId: "b2", toBotName: "B2" } as never,
            textBlock,
          ],
        },
        { meId: "u1" },
      ),
    ).toBe(false);
    expect(
      canEditMessage(
        {
          id: "m-channel",
          role: "user",
          author: { id: "u1" },
          blocks: [
            { kind: "channel_message", provider: "slack", channelId: "c1" } as never,
            textBlock,
          ],
        },
        { meId: "u1" },
      ),
    ).toBe(false);
    expect(
      canEditMessage(
        {
          id: "m-react",
          role: "user",
          author: { id: "u1" },
          replyToMessageId: "m0",
          blocks: [{ kind: "text", text: "👍" }],
        },
        { meId: "u1" },
      ),
    ).toBe(false);
    expect(
      canEditMessage(
        {
          id: "m-img",
          role: "user",
          author: { id: "u1" },
          blocks: [{ kind: "image", artifactId: "a1", mimeType: "image/png", name: "x.png" }],
        },
        { meId: "u1" },
      ),
    ).toBe(false);
  });

  it("extracts the first text block via editableMessageText", () => {
    expect(
      editableMessageText({
        blocks: [
          { kind: "image", artifactId: "a1", mimeType: "image/png", name: "x.png" },
          { kind: "text", text: "first text" },
          { kind: "text", text: "second text" },
        ],
      }),
    ).toBe("first text");
    expect(
      editableMessageText({
        blocks: [{ kind: "image", artifactId: "a1", mimeType: "image/png", name: "x.png" }],
      }),
    ).toBe("");
  });

  it("applies editedAt on thread.message.updated for user messages and preserves it on later updates", () => {
    const editedAt = "2027-03-09T12:00:00.000Z";
    const initial: LiveThreadSnapshot = {
      threadId: "t1",
      cursor: 5,
      olderCursor: null,
      run: null,
      messages: [
        {
          id: "m1",
          seq: 0,
          role: "user",
          blocks: [
            { kind: "text", text: "original" },
            { kind: "image", artifactId: "a1", mimeType: "image/png", name: "x.png" },
          ],
        },
      ],
    };
    const afterEdit = reduceThreadSnapshot(initial, {
      type: "thread.message.updated",
      seq: 6,
      payload: {
        messageId: "m1",
        seq: 0,
        role: "user",
        editedAt,
        blocks: [
          { kind: "text", text: "updated" },
          { kind: "image", artifactId: "a1", mimeType: "image/png", name: "x.png" },
        ],
      },
    });

    expect(afterEdit?.cursor).toBe(6);
    expect(afterEdit?.messages[0]?.editedAt).toBe(editedAt);
    expect(afterEdit?.messages[0]?.blocks).toEqual([
      { kind: "text", text: "updated" },
      { kind: "image", artifactId: "a1", mimeType: "image/png", name: "x.png" },
    ]);

    const afterSkipImage = reduceThreadSnapshot(afterEdit, {
      type: "thread.message.updated",
      seq: 7,
      payload: {
        messageId: "m1",
        seq: 0,
        role: "user",
        blocks: [
          { kind: "text", text: "updated" },
          {
            kind: "image",
            artifactId: "a1",
            mimeType: "image/png",
            name: "x.png",
            skipModel: true,
          },
        ],
      },
    });

    expect(afterSkipImage?.cursor).toBe(7);
    expect(afterSkipImage?.messages[0]?.editedAt).toBe(editedAt);
  });
});
