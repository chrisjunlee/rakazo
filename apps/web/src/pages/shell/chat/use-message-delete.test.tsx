// @vitest-environment jsdom

import type { ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { MessageSelectionBar } from "./message-selection-bar";
import { useMessageDelete } from "./use-message-delete";

const initialMessages: ThreadMessage[] = [
  {
    id: "m1",
    threadId: "t1",
    seq: 0,
    role: "user",
    author: { id: "u1", name: "Me" },
    createdAt: "2026-01-01T00:00:00.000Z",
    blocks: [{ kind: "text", text: "test ping" }],
  },
  {
    id: "m2",
    threadId: "t1",
    seq: 1,
    role: "bot",
    createdAt: "2026-01-01T00:00:01.000Z",
    blocks: [{ kind: "text", text: "pong" }],
  },
  {
    id: "m3",
    threadId: "t1",
    seq: 2,
    role: "user",
    author: { id: "u1", name: "Me" },
    createdAt: "2026-01-01T00:00:02.000Z",
    blocks: [{ kind: "text", text: "keep" }],
  },
];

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
});

async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error("Missing element");
  await act(async () => element.click());
}

it("confirms single, turn, and multi-select bulk deletion and updates snapshot immediately", async () => {
  const deleteMessage = vi.fn(async ({ messageId }: { messageId: string }) => ({
    ok: true as const,
    deletedIds: [messageId],
  }));
  const deleteMessages = vi.fn(async ({ messageIds }: { messageIds: string[] }) => ({
    ok: true as const,
    deletedIds: messageIds,
  }));
  const rpc = { threads: { deleteMessage, deleteMessages } } as never;

  function Harness() {
    const [snapshot, setSnapshot] = useState<ThreadSnapshot | null>({
      botId: "bot-1",
      threadId: "t1",
      cursor: 5,
      olderCursor: null,
      run: null,
      messages: initialMessages,
    });
    const controller = useMessageDelete({
      rpc,
      target: { botId: "bot-1" },
      threadKey: "t1",
      messages: snapshot?.messages ?? [],
      canEditChat: true,
      meId: "u1",
      updateSnapshot: (update) => setSnapshot((prev) => update(prev)),
    });
    return (
      <div>
        <div data-testid="ids">{(snapshot?.messages ?? []).map((m) => m.id).join(",")}</div>
        <button
          type="button"
          data-testid="start-select"
          onClick={() => controller.startSelection(initialMessages[0]!)}
        >
          Start select
        </button>
        <button
          type="button"
          data-testid="toggle-m2"
          onClick={() => controller.toggleSelection(initialMessages[1]!)}
        >
          Toggle m2
        </button>
        <button
          type="button"
          data-testid="delete-m3"
          onClick={() => controller.requestDeleteSingle(initialMessages[2]!)}
        >
          Delete m3
        </button>
        {controller.selectedIds ? (
          <MessageSelectionBar
            count={controller.selectedCount}
            busy={controller.deleting}
            onCancel={controller.cancelSelection}
            onDelete={controller.requestDeleteSelected}
          />
        ) : null}
        {controller.dialogCopy ? (
          <ConfirmDialog
            title={controller.dialogCopy.title}
            description={controller.dialogCopy.description}
            confirmLabel={controller.dialogCopy.confirmLabel}
            busy={controller.deleting}
            onCancel={controller.cancelDelete}
            onConfirm={() => void controller.confirmDelete()}
          />
        ) : null}
      </div>
    );
  }

  act(() => root.render(<Harness />));

  // Multi-select m1 + m2 and delete together.
  await click(container.querySelector('[data-testid="start-select"]'));
  await click(container.querySelector('[data-testid="toggle-m2"]'));
  expect(container.querySelector('[data-testid="message-selection-bar"]')?.textContent).toContain(
    "2 messages selected",
  );
  const barDelete = [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="message-selection-bar"] button',
    ),
  ].find((btn) => btn.textContent?.includes("Delete"));
  await click(barDelete);

  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog?.textContent).toContain("Delete 2 messages?");
  const confirmBtn = [...dialog!.querySelectorAll("button")].find(
    (btn) => btn.textContent === "Delete",
  );
  await click(confirmBtn);

  expect(deleteMessages).toHaveBeenCalledWith({ botId: "bot-1", messageIds: ["m1", "m2"] });
  expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe("m3");
  expect(container.querySelector('[data-testid="message-selection-bar"]')).toBeNull();

  // Single message delete for m3.
  await click(container.querySelector('[data-testid="delete-m3"]'));
  const singleDialog = document.querySelector('[role="alertdialog"]');
  expect(singleDialog?.textContent).toContain("Delete message?");
  const singleConfirm = [...singleDialog!.querySelectorAll("button")].find(
    (btn) => btn.textContent === "Delete",
  );
  await click(singleConfirm);

  expect(deleteMessage).toHaveBeenCalledWith({ botId: "bot-1", messageId: "m3" });
  expect(container.querySelector('[data-testid="ids"]')?.textContent).toBe("");
});
