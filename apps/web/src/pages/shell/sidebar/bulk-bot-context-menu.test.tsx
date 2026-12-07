// @vitest-environment jsdom

import { ContextMenu, ContextMenuTrigger } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => <>{children}</>,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...vals: unknown[]) =>
      parts.reduce((acc, part, idx) => acc + part + (vals[idx] ?? ""), ""),
    i18n: {
      date: (value: Date) => value.toISOString(),
    },
  }),
}));

vi.mock("@lingui/core/macro", () => ({
  t: (parts: TemplateStringsArray, ...vals: unknown[]) =>
    parts.reduce((acc, part, idx) => acc + part + (vals[idx] ?? ""), ""),
  plural: (count: number, forms: { one?: string; other: string }) =>
    (count === 1 && forms.one ? forms.one : forms.other).replace("#", String(count)),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts: { queryKey?: unknown[] }) => {
    const key = JSON.stringify(opts?.queryKey ?? []);
    if (key.includes("credentials")) {
      return {
        data: [
          {
            id: "cred-1",
            provider: "anthropic",
            label: "Anthropic",
            source: "api_key",
            models: ["claude-sonnet-4-5"],
          },
        ],
      };
    }
    if (key.includes("models")) {
      return {
        data: [
          {
            provider: "anthropic",
            id: "claude-sonnet-4-5",
            label: "Anthropic: Claude Sonnet 4.5",
            thinkingLevels: ["low", "medium", "high"],
            defaultThinkingLevel: "medium",
          },
        ],
      };
    }
    if (key.includes("me")) {
      return {
        data: {
          defaultProvider: "anthropic",
          defaultModel: "claude-sonnet-4-5",
          defaultCredentialId: "cred-1",
        },
      };
    }
    return { data: undefined };
  },
}));

vi.mock("../../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    models: {
      credentials: { queryOptions: () => ({ queryKey: ["credentials"] }) },
      list: { queryOptions: () => ({ queryKey: ["models"] }) },
    },
    me: { queryOptions: () => ({ queryKey: ["me"] }) },
  }),
  useSave: ({ save }: { save: (val: unknown, client: unknown) => Promise<void> }) => ({
    pending: false,
    error: null,
    run: (val: unknown) => void save(val, {}),
  }),
}));

import { BotContextMenu } from "../chat/bot-context-menu";
import { RenameChatDialog } from "../create-delete-dialogs";
import { BulkChangeModelDialog } from "./bulk/bulk-change-model-dialog";
import { BulkSendPromptDialog } from "./bulk/bulk-send-prompt-dialog";
import type { BulkBotTarget } from "./bulk-bot-actions";
import { BulkBotContextMenu } from "./bulk-bot-context-menu";

const SAMPLE_BOTS: BulkBotTarget[] = [
  {
    id: "b1",
    spaceId: "space-1",
    name: "Alpha",
    pinned: false,
    sectionId: null,
    unread: false,
    status: "idle",
    modelProvider: "anthropic",
    modelId: "claude-sonnet-4-5",
    computerAsleep: false,
  },
  {
    id: "b2",
    spaceId: "space-1",
    name: "Beta",
    pinned: false,
    sectionId: null,
    unread: true,
    status: "idle",
    modelProvider: "openai",
    modelId: "gpt-5",
    computerAsleep: false,
  },
];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("BulkBotContextMenu (real Base UI ContextMenu)", () => {
  it("renders open menu without Base UI primitive errors and triggers actions", () => {
    const onChangeModel = vi.fn();
    const onSendPrompt = vi.fn();

    act(() => {
      root.render(
        <ContextMenu open>
          <ContextMenuTrigger render={<button type="button" />}>Trigger</ContextMenuTrigger>
          <BulkBotContextMenu
            bots={SAMPLE_BOTS}
            sections={[
              {
                id: "sec-1",
                name: "Work",
                position: 0,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            ]}
            activeSpaceId="space-1"
            onClose={vi.fn()}
            onChangeModel={onChangeModel}
            onSendPrompt={onSendPrompt}
            onMoveToSection={vi.fn()}
            onTogglePinned={vi.fn()}
            onToggleUnread={vi.fn()}
            onArchive={vi.fn()}
            onDelete={vi.fn()}
          />
        </ContextMenu>,
      );
    });

    const menu = document.body.querySelector('[data-testid="bulk-bot-context-menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain("2 bots selected");
    expect(menu?.textContent).toContain("Change Model");
    expect(menu?.textContent).toContain("Send Prompt");

    const changeModelItem = document.body.querySelector(
      '[data-testid="bulk-menu-change-model"]',
    ) as HTMLElement;
    const sendPromptItem = document.body.querySelector(
      '[data-testid="bulk-menu-send-prompt"]',
    ) as HTMLElement;
    expect(changeModelItem).not.toBeNull();
    expect(sendPromptItem).not.toBeNull();

    act(() => {
      changeModelItem.click();
    });
    expect(onChangeModel).toHaveBeenCalledOnce();
  });

  it("renders BulkChangeModelDialog and BulkSendPromptDialog cleanly with real Base UI primitives", () => {
    const rpc = {
      bots: { update: vi.fn() },
      threads: { send: vi.fn() },
    } as unknown as Parameters<typeof BulkChangeModelDialog>[0]["rpc"];

    act(() => {
      root.render(
        <>
          <BulkChangeModelDialog
            bots={SAMPLE_BOTS}
            rpc={rpc}
            onClose={vi.fn()}
            onCompleted={vi.fn()}
          />
          <BulkSendPromptDialog bots={SAMPLE_BOTS} rpc={rpc} onClose={vi.fn()} />
        </>,
      );
    });

    const modelDialog = document.body.querySelector('[data-testid="bulk-change-model-dialog"]');
    const promptDialog = document.body.querySelector('[data-testid="bulk-send-prompt-dialog"]');
    expect(modelDialog).not.toBeNull();
    expect(modelDialog?.querySelector('[data-testid="bulk-model-list"]')).not.toBeNull();
    expect(promptDialog).not.toBeNull();
    expect(promptDialog?.querySelector('[data-testid="bulk-send-prompt-input"]')).not.toBeNull();
  });

  it("renders BotContextMenu with Rename and Edit Profile and saves RenameChatDialog", async () => {
    const onRename = vi.fn();
    const onEdit = vi.fn();
    const onConfirm = vi.fn(async () => undefined);

    act(() => {
      root.render(
        <ContextMenu open>
          <ContextMenuTrigger render={<button type="button" />}>Trigger</ContextMenuTrigger>
          <BotContextMenu
            bot={{ name: "Alpha", pinned: false, sectionId: null, unread: false }}
            onClose={vi.fn()}
            onTogglePinned={vi.fn()}
            sections={[]}
            onMoveToSection={vi.fn()}
            onCreateSection={vi.fn()}
            onToggleUnread={vi.fn()}
            snoozed={false}
            onSnooze={vi.fn()}
            onRename={onRename}
            onEdit={onEdit}
            onDuplicate={vi.fn()}
            onExportChat={vi.fn()}
            onClear={vi.fn()}
            onArchive={vi.fn()}
            onDelete={vi.fn()}
          />
        </ContextMenu>,
      );
    });

    const renameItem = document.body.querySelector(
      '[data-testid="bot-menu-rename"]',
    ) as HTMLElement;
    const editItem = document.body.querySelector(
      '[data-testid="bot-menu-edit-profile"]',
    ) as HTMLElement;
    expect(renameItem?.textContent).toContain("Rename");
    expect(editItem?.textContent).toContain("Edit Profile");

    act(() => {
      renameItem.click();
      editItem.click();
    });
    expect(onRename).toHaveBeenCalledOnce();
    expect(onEdit).toHaveBeenCalledOnce();

    act(() => {
      root.render(
        <RenameChatDialog
          item={{ name: "Alpha" }}
          noun="bot"
          onCancel={vi.fn()}
          onConfirm={onConfirm}
        />,
      );
    });

    const input = document.body.querySelector(
      '[data-testid="rename-chat-input"]',
    ) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "Omega");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const submit = document.body.querySelector(
      '[data-testid="rename-chat-submit"]',
    ) as HTMLButtonElement;
    await act(async () => {
      submit.form?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    });
    expect(onConfirm).toHaveBeenCalledWith("Omega");
  });
});
