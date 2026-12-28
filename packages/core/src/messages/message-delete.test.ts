import { describe, expect, it } from "vitest";
import { isThreadSnapshotEvent, reduceThreadSnapshot } from "../threads/thread-snapshot-events.js";
import { canDeleteMessage, findTurnPairMessageIds } from "./message-visibility.js";

describe("message delete helpers and realtime reducer", () => {
  it("checks deletion eligibility for durable messages and non-editor permissions", () => {
    expect(canDeleteMessage({ id: "m1", role: "user", author: { id: "u1" } })).toBe(true);
    expect(canDeleteMessage({ id: "m2", role: "bot" })).toBe(true);
    expect(canDeleteMessage({ id: "progress:r1", role: "bot" })).toBe(false);
    expect(canDeleteMessage({ id: "subagent:a1", role: "bot" })).toBe(false);
    expect(canDeleteMessage({ id: "pending:1", role: "user" })).toBe(false);

    expect(
      canDeleteMessage(
        { id: "m1", role: "user", author: { id: "u1" } },
        { canEditChat: false, meId: "u1" },
      ),
    ).toBe(true);
    expect(
      canDeleteMessage(
        { id: "m1", role: "user", author: { id: "u2" } },
        { canEditChat: false, meId: "u1" },
      ),
    ).toBe(false);
    expect(canDeleteMessage({ id: "m2", role: "bot" }, { canEditChat: false, meId: "u1" })).toBe(
      false,
    );
  });

  it("finds user + bot reply turn pairs from either side of the turn", () => {
    const messages = [
      { id: "u1", role: "user", author: { id: "me" } },
      { id: "b1", role: "bot" },
      { id: "b2", role: "bot" },
      { id: "u2", role: "user", author: { id: "me" } },
    ];

    expect(findTurnPairMessageIds(messages, "u1")).toEqual(["u1", "b1", "b2"]);
    expect(findTurnPairMessageIds(messages, "b1")).toEqual(["u1", "b1", "b2"]);
    expect(findTurnPairMessageIds(messages, "b2")).toEqual(["u1", "b1", "b2"]);
    expect(findTurnPairMessageIds(messages, "u2")).toBeNull();
    expect(findTurnPairMessageIds(messages, "u1", { canEditChat: false, meId: "me" })).toBeNull();
  });

  it("removes deleted messages and clears reply references on thread.message.deleted", () => {
    expect(isThreadSnapshotEvent({ type: "thread.message.deleted" })).toBe(true);
    const next = reduceThreadSnapshot(
      {
        threadId: "t1",
        cursor: 10,
        olderCursor: null,
        run: null,
        messages: [
          { id: "m1", seq: 0, role: "user", blocks: [{ kind: "text", text: "ping" }] },
          {
            id: "m2",
            seq: 1,
            role: "bot",
            replyToMessageId: "m1",
            replyPreview: { role: "user", text: "ping" },
            blocks: [{ kind: "text", text: "pong" }],
          },
          { id: "m3", seq: 2, role: "user", blocks: [{ kind: "text", text: "keep" }] },
        ],
      },
      {
        type: "thread.message.deleted",
        seq: 11,
        payload: { messageIds: ["m1"] },
      },
    );

    expect(next?.cursor).toBe(11);
    expect(next?.messages.map((m) => m.id)).toEqual(["m2", "m3"]);
    expect(next?.messages[0]?.replyToMessageId).toBeUndefined();
    expect(next?.messages[0]?.replyPreview).toBeNull();
  });
});
