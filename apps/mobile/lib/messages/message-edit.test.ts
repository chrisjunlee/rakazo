import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { buildEditMessageInput, editMessageDraftState } from "./message-edit";

describe("mobile message editing helpers", () => {
  it("disables saving when empty, whitespace-only, unchanged, or over max length", () => {
    expect(editMessageDraftState("Hello", "")).toEqual({ trimmed: "", canSave: false });
    expect(editMessageDraftState("Hello", "   \n\t  ")).toEqual({ trimmed: "", canSave: false });
    expect(editMessageDraftState("Hello", "Hello")).toEqual({ trimmed: "Hello", canSave: false });
    expect(editMessageDraftState("Hello", "  Hello  ")).toEqual({
      trimmed: "Hello",
      canSave: false,
    });
    expect(
      editMessageDraftState("Hello", "a".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH + 1)).canSave,
    ).toBe(false);
  });

  it("enables saving when trimmed text is non-empty and changed", () => {
    expect(editMessageDraftState("Hello", "  Hello world  ")).toEqual({
      trimmed: "Hello world",
      canSave: true,
    });
    expect(editMessageDraftState("Hello", "a".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH)).canSave).toBe(
      true,
    );
  });

  it("builds threads/editMessage payloads for bot, side-thread, and group targets", () => {
    expect(buildEditMessageInput({ botId: "bot-1" }, "msg-1", "  Updated  ")).toEqual({
      botId: "bot-1",
      messageId: "msg-1",
      text: "Updated",
    });
    expect(
      buildEditMessageInput({ botId: "bot-1", sideThreadId: "side-1" }, "msg-2", "Edited"),
    ).toEqual({
      botId: "bot-1",
      sideThreadId: "side-1",
      messageId: "msg-2",
      text: "Edited",
    });
    expect(buildEditMessageInput({ groupId: "group-1" }, "msg-3", "Group edit")).toEqual({
      groupId: "group-1",
      messageId: "msg-3",
      text: "Group edit",
    });
  });
});
