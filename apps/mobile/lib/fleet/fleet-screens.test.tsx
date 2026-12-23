// @vitest-environment jsdom

import type { FleetInboxItem, FleetOverview } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ApprovalsInboxScreen from "../../app/approvals-inbox";
import MissionControlScreen from "../../app/mission-control";
import { FleetStatusTicker } from "../../components/fleet/fleet-status-ticker";

const { push, alert, overviewState, inboxState, resolveAsync } = vi.hoisted(() => ({
  push: vi.fn(),
  alert: vi.fn(),
  overviewState: {
    data: undefined as FleetOverview | undefined,
    isLoading: false,
    isError: false,
    isRefetching: false,
    refetch: vi.fn(),
  },
  inboxState: {
    data: undefined as FleetInboxItem[] | undefined,
    isLoading: false,
    isError: false,
    isRefetching: false,
    refetch: vi.fn(),
  },
  resolveAsync: vi.fn(async () => ({ resolved: 1, failed: [] })),
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ push }),
}));

vi.mock("@lingui/core/macro", () => ({
  ph: (values: Record<string, unknown>) => String(Object.values(values)[0] ?? ""),
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((acc, part, idx) => acc + part + (values[idx] ?? ""), ""),
  }),
}));

vi.mock("../../lib/fleet/fleet-api", () => ({
  formatFleetCost: (usd: number, complete = true) =>
    `$${(usd > 0 ? usd : 0).toFixed(2)}${complete ? "" : "+"}`,
}));
vi.mock("../../lib/fleet/use-fleet", () => ({
  useFleetOverview: () => overviewState,
  useFleetInbox: () => inboxState,
  useResolveFleetInbox: () => ({ mutateAsync: resolveAsync }),
}));

vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/api/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
}));
vi.mock("../../lib/native/native", () => ({
  native: new Proxy({}, { get: (_, key) => String(key) }),
  useMobileTokens: () => new Proxy({}, { get: (_, key) => String(key) }),
  useThemedStyles: (factory: () => unknown) => factory(),
}));

vi.mock("../../components/native/native-symbol", () => ({
  NativeSymbol: () => null,
}));

vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress?: () => void;
  }) =>
    createElement(
      "button",
      { type: "button", disabled, "aria-label": label, onClick: onPress },
      label,
    ),
}));

vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ label, children }: { label?: string; children?: ReactNode }) =>
    createElement("section", {}, label ? createElement("h2", {}, label) : null, children),
  SettingsRow: ({
    title,
    detail,
    value,
    onPress,
  }: {
    title: string;
    detail?: string;
    value?: string;
    onPress?: () => void;
  }) =>
    onPress
      ? createElement(
          "button",
          { type: "button", "aria-label": title, onClick: onPress },
          title,
          detail ?? "",
          value ?? "",
        )
      : createElement("div", {}, title, detail ?? "", value ?? ""),
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => createElement("span", {}, "Loading"),
  Alert: { alert },
  Pressable: ({
    children,
    accessibilityLabel,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) =>
    createElement(
      "button",
      { type: "button", "aria-label": accessibilityLabel, onClick: onPress },
      children,
    ),
  RefreshControl: () => null,
  ScrollView: ({ children }: { children?: ReactNode }) => createElement("div", {}, children),
  StyleSheet: { create: (styles: unknown) => styles },
  Text: ({ children }: { children?: ReactNode }) => createElement("span", {}, children),
  View: ({ children }: { children?: ReactNode }) => createElement("div", {}, children),
}));

const sampleOverview: FleetOverview = {
  generatedAt: "2026-12-23T00:00:00.000Z",
  summary: {
    totalBots: 3,
    workingCount: 1,
    needsAttentionCount: 2,
    vpnAlertsCount: 0,
    todayCostUsd: 1.5,
    todayCostComplete: true,
    todayTimezone: "Asia/Manila",
  },
  bots: [
    {
      botId: "bot-1",
      spaceId: "space-1",
      spaceName: "Personal",
      threadId: "thread-1",
      name: "Spam Killer",
      description: null,
      color: "#22c55e",
      avatarArtifactId: null,
      modelId: "qwen4-openuncensored-q8",
      computerId: "comp-1",
      computerMode: "team",
      computerState: "running",
      runStatus: "working",
      activeRunId: "run-1",
      activeRunTrigger: "chat",
      unreadCount: 0,
      pendingApprovalsCount: 1,
      todayCostUsd: 0.75,
      updatedAt: "2026-12-23T00:00:00.000Z",
    },
  ],
};

const sampleApproval: FleetInboxItem = {
  id: "approval:m-1",
  kind: "approval",
  spaceId: "space-1",
  spaceName: "Personal",
  botId: "bot-1",
  botName: "Spam Killer",
  threadId: "thread-1",
  runId: "run-1",
  messageId: "m-1",
  promptId: null,
  title: "Send unsubscribe email",
  detail: "POST https://example.com/unsub",
  createdAt: "2026-12-23T00:00:00.000Z",
  actions: [
    { id: "approve", label: "Approve", variant: "primary" },
    { id: "deny", label: "Deny", variant: "danger" },
  ],
};

describe("fleet mobile components and screens", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    push.mockClear();
    alert.mockClear();
    resolveAsync.mockClear();
    overviewState.data = sampleOverview;
    overviewState.isLoading = false;
    overviewState.isError = false;
    inboxState.data = [sampleApproval];
    inboxState.isLoading = false;
    inboxState.isError = false;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders FleetStatusTicker and navigates to mission control and approvals inbox", () => {
    act(() => root.render(createElement(FleetStatusTicker, { enabled: true })));
    expect(container.textContent).toContain("1 active · $1.50");
    expect(container.textContent).toContain("2 pending");

    act(() =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Mission Control"]')!.click(),
    );
    act(() =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Approvals Inbox"]')!.click(),
    );
    expect(push).toHaveBeenNthCalledWith(1, "/mission-control");
    expect(push).toHaveBeenNthCalledWith(2, "/approvals-inbox");
  });

  it("renders MissionControlScreen summary and bot rows and opens a bot thread", () => {
    act(() => root.render(createElement(MissionControlScreen)));
    expect(container.textContent).toContain("Fleet overview");
    expect(container.textContent).toContain("$1.50");
    expect(container.textContent).toContain("Spam Killer");

    act(() =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Spam Killer"]')!.click(),
    );
    expect(push).toHaveBeenCalledWith({
      pathname: "/thread",
      params: { botId: "bot-1" },
    });
  });

  it("resolves an approval item and shows empty state when inbox is clear", async () => {
    act(() => root.render(createElement(ApprovalsInboxScreen)));
    expect(container.textContent).toContain("Send unsubscribe email");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Approve"]')!.click();
    });
    expect(resolveAsync).toHaveBeenCalledWith([
      expect.objectContaining({
        id: "approval:m-1",
        kind: "approval",
        spaceId: "space-1",
        threadId: "thread-1",
        runId: "run-1",
        messageId: "m-1",
        action: "approve",
      }),
    ]);

    inboxState.data = [];
    act(() => root.render(createElement(ApprovalsInboxScreen)));
    expect(container.textContent).toContain("All caught up");
  });
});
