// @vitest-environment jsdom

import type { MessageReaction, ThreadMessage } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageHoverActions } from "./message-hover-actions";

const message: ThreadMessage = {
  id: "m1",
  threadId: "thread",
  seq: 2,
  role: "bot",
  createdAt: new Date().toISOString(),
  blocks: [{ kind: "text", text: "Answer text" }],
};

let root: Root;
let container: HTMLDivElement;

async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error("Missing element");
  await act(async () => element.click());
}

function menuItem(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (entry) => entry.textContent === label,
  );
}

/** The jsdom of this file has no Clipboard API, like a plain-HTTP LAN origin. */
function stubExecCommand(capture: (active: Element | null) => boolean) {
  document.execCommand = vi.fn(() => capture(document.querySelector("textarea")));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <MessageHoverActions
        message={message}
        side="start"
        onReply={vi.fn()}
        onMarkUnread={vi.fn()}
        onReact={vi.fn<(message: ThreadMessage, reaction: MessageReaction) => Promise<void>>()}
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(document, "execCommand");
});

it("lets a chart-only reply open and cancel page creation from More", async () => {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MessageHoverActions
          message={{ ...message, blocks: [{ kind: "chart", name: "sales", spec: {}, data: [] }] }}
          pageTarget={{ botId: "bot" }}
          side="start"
          onReply={vi.fn()}
          onMarkUnread={vi.fn()}
          onReact={vi.fn<() => Promise<void>>()}
        />
      </QueryClientProvider>,
    ),
  );
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="More"]'));
  await click(menuItem("Share as page"));
  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog).not.toBeNull();
  await click(
    [...dialog!.querySelectorAll("button")].find((button) => button.textContent === "Cancel"),
  );
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it("reports a copied message separately and keeps the same More button usable", async () => {
  let copiedText = "";
  stubExecCommand((active) => {
    copiedText = active instanceof HTMLTextAreaElement ? active.value : "";
    return true;
  });
  expect(navigator.clipboard).toBeUndefined();

  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="More"]');
  const status = container.querySelector('[role="status"]');
  await click(trigger);
  await click(menuItem("Copy"));

  expect(copiedText).toBe("Answer text");
  expect(trigger?.getAttribute("aria-expanded")).toBe("false");
  expect(trigger?.getAttribute("aria-label")).toBe("More");
  expect(trigger?.querySelector(".lucide-check")).not.toBeNull();
  expect(container.querySelector('[role="status"]')).toBe(status);
  expect(status?.textContent).toBe("Copied");
  expect(trigger?.contains(status)).toBe(false);

  await click(trigger);
  expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  expect(menuItem("Copy")).toBeDefined();
});

it("copies the message id without showing it", async () => {
  let copiedText = "";
  stubExecCommand((active) => {
    copiedText = active instanceof HTMLTextAreaElement ? active.value : "";
    return true;
  });
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="More"]');
  await click(trigger);
  await click(menuItem("Copy id"));

  expect(copiedText).toBe("m1");
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Copied");
  expect(container.textContent).not.toContain("m1");
});

it("offers the message for manual copying when copying fails", async () => {
  stubExecCommand(() => false);
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="More"]'));
  await click(menuItem("Copy"));
  const field = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
  expect(field?.value).toBe("Answer text");
  expect(container.querySelector('[role="status"]')?.textContent).toBe("");
  await vi.waitFor(() => expect(document.activeElement).toBe(field));
});

it("offers the text from the click when the message changes before the failure", async () => {
  let fail: () => void = () => undefined;
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: () =>
        new Promise<void>((_, reject) => {
          fail = () => reject();
        }),
    },
    configurable: true,
  });
  stubExecCommand(() => false);
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="More"]'));
  await click(menuItem("Copy"));

  const changed: ThreadMessage = { ...message, blocks: [{ kind: "text", text: "Changed text" }] };
  act(() =>
    root.render(
      <MessageHoverActions
        message={changed}
        side="start"
        onReply={vi.fn()}
        onMarkUnread={vi.fn()}
        onReact={vi.fn<(message: ThreadMessage, reaction: MessageReaction) => Promise<void>>()}
      />,
    ),
  );
  await act(async () => fail());

  const field = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
  expect(field?.value).toBe("Answer text");
  Reflect.deleteProperty(navigator, "clipboard");
});

it("drops the copied confirmation when the message changes before it ends", async () => {
  stubExecCommand(() => true);
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="More"]');
  const status = container.querySelector('[role="status"]');
  await click(trigger);
  await click(menuItem("Copy"));
  expect(status?.textContent).toBe("Copied");

  const changed: ThreadMessage = { ...message, blocks: [{ kind: "text", text: "Changed text" }] };
  act(() =>
    root.render(
      <MessageHoverActions
        message={changed}
        side="start"
        onReply={vi.fn()}
        onMarkUnread={vi.fn()}
        onReact={vi.fn<(message: ThreadMessage, reaction: MessageReaction) => Promise<void>>()}
      />,
    ),
  );

  expect(trigger?.getAttribute("aria-label")).toBe("More");
  expect(trigger?.querySelector(".lucide-check")).toBeNull();
  expect(container.querySelector('[role="status"]')).toBe(status);
  expect(status?.textContent).toBe("");
});

it("names the action group after the message so each message's buttons are told apart", () => {
  const group = container.querySelector('[role="group"]');
  expect(group?.getAttribute("aria-label")).toMatch(/^Message actions, \S/);
  expect(group?.querySelector('button[aria-label="Reply"]')).not.toBeNull();

  const other = document.createElement("div");
  document.body.appendChild(other);
  const otherRoot = createRoot(other);
  act(() =>
    otherRoot.render(
      <MessageHoverActions
        message={{ ...message, id: "m2", createdAt: "2020-01-02T15:04:00.000Z" }}
        side="start"
        speakerName="Ada"
        onReply={vi.fn()}
        onMarkUnread={vi.fn()}
        onReact={vi.fn<(message: ThreadMessage, reaction: MessageReaction) => Promise<void>>()}
      />,
    ),
  );
  const otherLabel = other.querySelector('[role="group"]')?.getAttribute("aria-label");
  expect(otherLabel).toContain("Ada");
  expect(otherLabel).not.toBe(group?.getAttribute("aria-label"));
  act(() => otherRoot.unmount());
  other.remove();
});

it.each([undefined, "Ada"])("omits a missing time from the action label for %s", (speakerName) => {
  act(() =>
    root.render(
      <MessageHoverActions
        message={{ ...message, createdAt: "invalid" }}
        side="start"
        speakerName={speakerName}
        onReply={vi.fn()}
        onMarkUnread={vi.fn()}
        onReact={vi.fn<(message: ThreadMessage, reaction: MessageReaction) => Promise<void>>()}
      />,
    ),
  );
  expect(container.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(
    speakerName ? "Message actions, Ada" : "Message actions",
  );
});

it("offers Select messages, Delete turn, and Delete message in More when wired", async () => {
  const onDelete = vi.fn();
  const onDeleteTurn = vi.fn();
  const onSelectMessages = vi.fn();
  act(() =>
    root.render(
      <MessageHoverActions
        message={message}
        side="start"
        onReply={vi.fn()}
        onMarkUnread={vi.fn()}
        onReact={vi.fn<() => Promise<void>>()}
        onDelete={onDelete}
        onDeleteTurn={onDeleteTurn}
        onSelectMessages={onSelectMessages}
      />,
    ),
  );

  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="More"]');
  await click(trigger);
  await click(menuItem("Select messages"));
  expect(onSelectMessages).toHaveBeenCalledWith(message);

  await click(trigger);
  await click(menuItem("Delete turn"));
  expect(onDeleteTurn).toHaveBeenCalledTimes(1);

  await click(trigger);
  await click(menuItem("Delete message"));
  expect(onDelete).toHaveBeenCalledWith(message);
});

it("renders a quick-access pencil button adjacent to the bubble and Edit message in More when onEdit is provided", async () => {
  const onEdit = vi.fn();
  const userMessage: ThreadMessage = {
    ...message,
    id: "u1",
    role: "user",
    blocks: [{ kind: "text", text: "Hello" }],
  };

  act(() =>
    root.render(
      <MessageHoverActions
        message={userMessage}
        side="start"
        onReply={vi.fn()}
        onReact={vi.fn<() => Promise<void>>()}
        onEdit={onEdit}
      />,
    ),
  );

  const railButtons = [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="message-hover-actions"] button',
    ),
  ];
  const editButton = container.querySelector<HTMLButtonElement>(
    '[data-testid="message-edit-button"]',
  );
  expect(editButton).not.toBeNull();
  expect(editButton?.getAttribute("aria-label")).toBe("Edit message");
  expect(editButton?.getAttribute("title")).toBe("Edit message");
  // Rightmost button on side="start" so it sits right beside the user bubble edge.
  expect(railButtons.at(-1)).toBe(editButton);

  await click(editButton);
  expect(onEdit).toHaveBeenCalledWith(userMessage);

  await click(document.querySelector<HTMLButtonElement>('button[aria-label="More"]'));
  const editMenuItem = menuItem("Edit message");
  expect(editMenuItem).toBeDefined();
  await click(editMenuItem);
  expect(onEdit).toHaveBeenCalledTimes(2);
  expect(onEdit).toHaveBeenLastCalledWith(userMessage);

  // Leftmost button on side="end".
  act(() =>
    root.render(
      <MessageHoverActions
        message={userMessage}
        side="end"
        onReply={vi.fn()}
        onReact={vi.fn<() => Promise<void>>()}
        onEdit={onEdit}
      />,
    ),
  );
  const endRailButtons = [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="message-hover-actions"] button',
    ),
  ];
  expect(endRailButtons[0]?.getAttribute("data-testid")).toBe("message-edit-button");
});

it("hides the pencil button and Edit message menu item when onEdit is omitted", async () => {
  expect(container.querySelector('[data-testid="message-edit-button"]')).toBeNull();
  await click(document.querySelector<HTMLButtonElement>('button[aria-label="More"]'));
  expect(menuItem("Edit message")).toBeUndefined();
});
