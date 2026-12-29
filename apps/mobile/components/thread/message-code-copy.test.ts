import type { ComponentProps } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageMenuEntry } from "../../lib/messages/message-context-menu";
import type { MessageActionProps } from "./message-bubble";

const mocks = vi.hoisted(() => ({
  setStringAsync: vi.fn(async (_text: string) => true),
  // Markdown extraction itself is covered by chat-ui's native parser tests.
  markdownCodeBlocks: vi.fn((_markdown: string): string[] => []),
  presentMessageMenu: vi.fn(),
  platformOs: "ios" as "ios" | "android",
  actionProps: undefined as MessageActionProps | undefined,
  menuActions: undefined as readonly MessageMenuEntry[] | undefined,
  onMenuAction: undefined as ((id: string) => void) | undefined,
}));

vi.mock("react-native", () => ({
  ActionSheetIOS: {},
  Alert: { alert: vi.fn() },
  Platform: {
    get OS() {
      return mocks.platformOs;
    },
    select: (options: { ios?: unknown; android?: unknown }) => options[mocks.platformOs],
  },
  View: "div",
}));
vi.mock("react-native-reanimated", () => ({
  default: { Text: "span", View: "div" },
  useSharedValue: (value: number) => ({ value }),
  useAnimatedStyle: (style: () => unknown) => style(),
  useReducedMotion: () => true,
  ZoomIn: {},
}));
vi.mock("../../lib/native/haptics", () => ({ hapticSelection: vi.fn() }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock("@rakazo/chat-ui/native", () => ({ markdownCodeBlocks: mocks.markdownCodeBlocks }));
vi.mock("../../lib/notifications/live-notifications", () => ({ resumeLiveNotifications: vi.fn() }));
vi.mock("../../lib/api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("../../lib/messages/message-action-sheet", () => ({ presentMessageActionSheet: vi.fn() }));
vi.mock("../messages/message-action-menu", () => ({
  presentMessageMenu: mocks.presentMessageMenu,
}));
vi.mock("../messages/message-context-menu", () => ({
  MessageContextMenu: ({
    actions,
    onAction,
    children,
  }: {
    actions: readonly MessageMenuEntry[];
    onAction: (id: string) => void;
    children: unknown;
  }) => {
    mocks.menuActions = actions;
    mocks.onMenuAction = onAction;
    return children;
  },
}));
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("./reply-line", () => ({ ReplyLine: () => null }));
vi.mock("./time-separator", () => ({ TimeSeparator: () => null }));
vi.mock("./unread-divider", () => ({ UnreadDivider: () => null }));
// Capture the accessibility actions MessageRow hands its bubble.
vi.mock("./message-bubble", () => ({
  MessageBubble: ({ actionProps }: { actionProps: MessageActionProps }) => {
    mocks.actionProps = actionProps;
    return null;
  },
}));

import { MessageRow } from "./message-row";

type RowProps = ComponentProps<typeof MessageRow>;

function messageMenu(
  role: "bot" | "user",
  blocks: string[],
  markedUnread = false,
  overrides: Partial<RowProps> = {},
) {
  const text = blocks.map((code) => `\`\`\`\n${code}\n\`\`\``).join("\n\n");
  mocks.markdownCodeBlocks.mockReturnValue(blocks);
  mocks.actionProps = undefined;
  mocks.menuActions = undefined;
  mocks.onMenuAction = undefined;
  const props = {
    message: {
      id: "message-1",
      role,
      createdAt: "2026-01-01T00:00:00.000Z",
      blocks: [{ kind: "text", text }],
    },
    actions: {},
    bubbleBotId: "bot-1",
    showBotSenderName: false,
    bots: [],
    readOnly: false,
    onCall: false,
    canAnswer: false,
    canDismiss: false,
    highlighted: false,
    separator: false,
    headerAdjacent: false,
    unreadDivider: false,
    markedUnread,
    replyAuthor: "",
    waitingForUser: false,
    inGroup: false,
    columnWidth: 400,
    enableJump: false,
    index: 0,
    ...overrides,
  } as unknown as RowProps;
  renderToStaticMarkup(createElement(MessageRow, props));
  const actionProps = mocks.actionProps as MessageActionProps | undefined;
  if (!actionProps?.accessibilityActions || !actionProps.onAccessibilityAction) {
    throw new Error("MessageRow did not pass accessibility actions to its bubble");
  }
  const { accessibilityActions, onAccessibilityAction } = actionProps;
  return {
    accessibilityActions,
    menuActions: (mocks.menuActions ?? []) as readonly MessageMenuEntry[],
    onLongPress: actionProps.onLongPress,
    run: (actionName: string) =>
      onAccessibilityAction({ nativeEvent: { actionName } } as Parameters<
        typeof onAccessibilityAction
      >[0]),
    runContextMenu: (id: string) => mocks.onMenuAction?.(id),
    text,
  };
}

beforeEach(() => {
  mocks.platformOs = "ios";
  mocks.setStringAsync.mockClear();
  mocks.markdownCodeBlocks.mockClear();
  mocks.presentMessageMenu.mockClear();
});

describe("MessageRow code copy accessibility action", () => {
  it("offers Copy code for a bot reply with one block and dispatches its exact text", () => {
    const code = "const a = 1;\n\n  return a;";
    const menu = messageMenu("bot", [code]);
    expect(mocks.markdownCodeBlocks).toHaveBeenCalledWith(menu.text);
    expect(menu.accessibilityActions).toContainEqual({ name: "copyCode", label: "Copy code" });
    menu.run("copyCode");
    expect(mocks.setStringAsync).toHaveBeenCalledExactlyOnceWith(code);
  });

  it.each([
    ["bot", ["first", "second"]],
    ["bot", []],
    ["user", ["first"]],
  ] as const)("omits Copy code for %s with %j", (role, blocks) => {
    const menu = messageMenu(role, [...blocks]);
    expect(menu.accessibilityActions.some((action) => action.name === "copyCode")).toBe(false);
    menu.run("copyCode");
    expect(mocks.setStringAsync).not.toHaveBeenCalled();
    if (role === "user") expect(mocks.markdownCodeBlocks).not.toHaveBeenCalled();
  });
});

it("hides the completed unread action while preserving code copy", () => {
  const available = messageMenu("bot", ["example"]);
  expect(available.accessibilityActions).toContainEqual({
    name: "unread",
    label: "Mark as unread",
  });
  const completed = messageMenu("bot", ["example"], true);
  expect(completed.accessibilityActions.some((action) => action.name === "unread")).toBe(false);
  expect(completed.accessibilityActions).toContainEqual({ name: "copyCode", label: "Copy code" });
});

describe("MessageRow edit message action", () => {
  it("exposes Edit message in context menu and accessibility actions when canEdit is true", () => {
    const editMessage = vi.fn();
    const menu = messageMenu("user", ["hello"], false, {
      canEdit: true,
      actions: { editMessage } as unknown as RowProps["actions"],
    });
    expect(menu.accessibilityActions).toContainEqual({ name: "edit", label: "Edit message" });
    expect(menu.menuActions).toContainEqual({
      id: "edit",
      title: "Edit message",
      symbol: "edit",
    });

    menu.run("edit");
    menu.runContextMenu("edit");
    expect(editMessage).toHaveBeenCalledTimes(2);
    expect(editMessage.mock.calls[0]?.[0]).toMatchObject({ id: "message-1", role: "user" });

    mocks.platformOs = "android";
    const androidMenu = messageMenu("user", ["hello"], false, {
      canEdit: true,
      actions: { editMessage } as unknown as RowProps["actions"],
    });
    androidMenu.onLongPress?.({
      nativeEvent: { pageX: 10, pageY: 20 },
    } as Parameters<NonNullable<MessageActionProps["onLongPress"]>>[0]);
    const spec = mocks.presentMessageMenu.mock.calls[0]?.[0] as {
      groups: { name: string; text: string; icon: string; onPress: () => void }[][];
    };
    const editItem = spec.groups.flat().find((item) => item.name === "edit");
    expect(editItem).toMatchObject({ name: "edit", text: "Edit message", icon: "pencil-outline" });
    editItem?.onPress();
    expect(editMessage).toHaveBeenCalledTimes(3);
  });

  it("omits Edit message when canEdit is false or readOnly is true", () => {
    const editMessage = vi.fn();
    const disabled = messageMenu("user", ["hello"], false, {
      canEdit: false,
      actions: { editMessage } as unknown as RowProps["actions"],
    });
    expect(disabled.accessibilityActions.some((action) => action.name === "edit")).toBe(false);
    expect(disabled.menuActions.some((entry) => entry.id === "edit")).toBe(false);

    const readOnly = messageMenu("user", ["hello"], false, {
      canEdit: true,
      readOnly: true,
      actions: { editMessage } as unknown as RowProps["actions"],
    });
    expect(readOnly.accessibilityActions.some((action) => action.name === "edit")).toBe(false);
    expect(readOnly.menuActions.some((entry) => entry.id === "edit")).toBe(false);
  });
});
