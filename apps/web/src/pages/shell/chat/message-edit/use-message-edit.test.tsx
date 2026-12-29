// @vitest-environment jsdom

import type { ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import { toast } from "@rakazo/ui-web";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useMessageEdit } from "./use-message-edit";

const ownMessage: ThreadMessage = {
  id: "m1",
  threadId: "t1",
  seq: 0,
  role: "user",
  author: { id: "u1", name: "Me" },
  createdAt: "2026-01-01T00:00:00.000Z",
  blocks: [{ kind: "text", text: "Original text" }],
};

const botMessage: ThreadMessage = {
  id: "m2",
  threadId: "t1",
  seq: 1,
  role: "bot",
  createdAt: "2026-01-01T00:00:01.000Z",
  blocks: [{ kind: "text", text: "Bot reply" }],
};

const otherUserMessage: ThreadMessage = {
  id: "m3",
  threadId: "t1",
  seq: 2,
  role: "user",
  author: { id: "u2", name: "Other" },
  createdAt: "2026-01-01T00:00:02.000Z",
  blocks: [{ kind: "text", text: "Their text" }],
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it("edits own user message, updates snapshot blocks and editedAt, and ignores non-editable messages", async () => {
  const editedAt = "2026-01-01T00:05:00.000Z";
  const editMessage = vi.fn(async ({ text }: { text: string }) => ({
    ok: true as const,
    editedAt,
    blocks: [{ kind: "text" as const, text }],
  }));
  const rpc = { threads: { editMessage } } as never;

  let latestController: ReturnType<typeof useMessageEdit> | null = null;
  let latestSnapshot: ThreadSnapshot | null = null;
  let switchThread: ((key: string) => void) | null = null;

  function Harness() {
    const [threadKey, setThreadKey] = useState("t1");
    switchThread = setThreadKey;
    const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>({
      botId: "bot-1",
      threadId: "t1",
      cursor: 3,
      olderCursor: null,
      run: null,
      messages: [ownMessage, botMessage, otherUserMessage],
    });
    latestSnapshot = snapshot;
    const controller = useMessageEdit({
      rpc,
      target: { botId: "bot-1" },
      threadKey,
      canEditChat: true,
      meId: "u1",
      updateSnapshot: (update) => setSnapshot((prev) => update(prev)),
    });
    latestController = controller;
    return <div data-testid="editing">{controller.editingMessageId ?? ""}</div>;
  }

  act(() => root.render(<Harness />));

  // Non-editable messages cannot enter edit mode.
  act(() => latestController!.startEdit(botMessage));
  expect(latestController!.editingMessageId).toBeNull();
  act(() => latestController!.startEdit(otherUserMessage));
  expect(latestController!.editingMessageId).toBeNull();

  // Own message enters edit mode.
  act(() => latestController!.startEdit(ownMessage));
  expect(latestController!.editingMessageId).toBe("m1");

  // Unchanged or empty text cancels without hitting RPC.
  let saved = true;
  await act(async () => {
    saved = await latestController!.saveEdit(ownMessage, "  Original text  ");
  });
  expect(saved).toBe(false);
  expect(editMessage).not.toHaveBeenCalled();
  expect(latestController!.editingMessageId).toBeNull();

  act(() => latestController!.startEdit(ownMessage));
  await act(async () => {
    saved = await latestController!.saveEdit(ownMessage, "   ");
  });
  expect(saved).toBe(false);
  expect(editMessage).not.toHaveBeenCalled();
  expect(latestController!.editingMessageId).toBeNull();

  // Valid edit calls RPC, trims text, updates snapshot, and clears editing state.
  act(() => latestController!.startEdit(ownMessage));
  await act(async () => {
    saved = await latestController!.saveEdit(ownMessage, "  Revised text  ");
  });
  expect(saved).toBe(true);
  expect(editMessage).toHaveBeenCalledWith({
    botId: "bot-1",
    messageId: "m1",
    text: "Revised text",
  });
  expect(latestController!.editingMessageId).toBeNull();
  expect(latestSnapshot!.messages[0]).toMatchObject({
    id: "m1",
    editedAt,
    blocks: [{ kind: "text", text: "Revised text" }],
  });

  // Switching thread clears any active edit.
  act(() => latestController!.startEdit(ownMessage));
  expect(latestController!.editingMessageId).toBe("m1");
  act(() => switchThread!("t2"));
  expect(latestController!.editingMessageId).toBeNull();
});

it("shows an error toast and keeps editing open when the RPC fails", async () => {
  const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
  const editMessage = vi.fn(async () => {
    throw new Error("network down");
  });
  const rpc = { threads: { editMessage } } as never;

  let latestController: ReturnType<typeof useMessageEdit> | null = null;

  function Harness() {
    const controller = useMessageEdit({
      rpc,
      target: { botId: "bot-1" },
      threadKey: "t1",
      canEditChat: true,
      meId: "u1",
      updateSnapshot: vi.fn(),
    });
    latestController = controller;
    return null;
  }

  act(() => root.render(<Harness />));
  act(() => latestController!.startEdit(ownMessage));

  let saved = true;
  await act(async () => {
    saved = await latestController!.saveEdit(ownMessage, "Changed");
  });
  expect(saved).toBe(false);
  expect(toastError).toHaveBeenCalledTimes(1);
  expect(latestController!.editingMessageId).toBe("m1");
});
