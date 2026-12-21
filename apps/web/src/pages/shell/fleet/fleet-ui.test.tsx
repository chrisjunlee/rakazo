// @vitest-environment jsdom

import type { Bot } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { ApprovalsInboxDrawer } from "./ApprovalsInboxDrawer";
import { FleetStatusTicker } from "./FleetStatusTicker";
import type { FleetInboxItem, FleetOverview } from "./fleet-api";
import { MissionControlModal } from "./MissionControlModal";

const SAMPLE_OVERVIEW: FleetOverview = {
  runningCount: 1,
  needsYouCount: 1,
  vpnAlertCount: 1,
  todayCostUsd: 1.25,
  updatedAt: "2026-12-07T20:00:00.000Z",
  bots: [
    {
      botId: "bot-working",
      name: "Alpha Worker",
      spaceId: "space-1",
      spaceName: "Main Space",
      status: "working",
      model: "gpt-5",
      unreadCount: 2,
      todayCostUsd: 0.75,
      needsYouCount: 0,
    },
    {
      botId: "bot-needs",
      name: "Beta Approver",
      spaceId: "space-1",
      spaceName: "Main Space",
      status: "needs_you",
      model: "claude-sonnet",
      unreadCount: 1,
      todayCostUsd: 0.5,
      needsYouCount: 1,
    },
    {
      botId: "bot-vpn",
      name: "Gamma VPN",
      spaceId: "space-2",
      spaceName: "Ops Space",
      status: "vpn_alert",
      vpnAlert: "VPN blocked",
      unreadCount: 0,
      todayCostUsd: 0,
      needsYouCount: 0,
    },
    {
      botId: "bot-idle",
      name: "Delta Idle",
      spaceId: "space-1",
      spaceName: "Main Space",
      status: "idle",
      unreadCount: 0,
      todayCostUsd: 0,
      needsYouCount: 0,
    },
  ],
};

const SAMPLE_INBOX_ITEMS: FleetInboxItem[] = [
  {
    id: "ask:msg-1",
    kind: "approval",
    botId: "bot-needs",
    botName: "Beta Approver",
    spaceId: "space-1",
    spaceName: "Main Space",
    threadId: "thread-1",
    runId: "run-1",
    messageId: "msg-1",
    title: "Read status page",
    detail: "GET https://status.example.com",
    risk: "low",
    createdAt: "2026-12-07T20:00:00.000Z",
  },
  {
    id: "ask:msg-2",
    kind: "approval",
    botId: "bot-working",
    botName: "Alpha Worker",
    spaceId: "space-1",
    spaceName: "Main Space",
    threadId: "thread-2",
    runId: "run-2",
    messageId: "msg-2",
    title: "Post weekly report",
    detail: "Publish to team channel",
    risk: "low",
    createdAt: "2026-12-07T19:59:00.000Z",
  },
  {
    id: "takeover:run-3",
    kind: "captcha_takeover",
    botId: "bot-idle",
    botName: "Delta Idle",
    spaceId: "space-1",
    spaceName: "Main Space",
    threadId: "thread-3",
    runId: "run-3",
    title: "Delta Idle requested computer takeover",
    detail: "Solve login challenge",
    risk: "high",
    createdAt: "2026-12-07T19:58:00.000Z",
  },
];

let host: HTMLDivElement;
let root: Root;

function byTestId(id: string): HTMLElement | null {
  return document.body.querySelector(`[data-testid="${id}"]`);
}

describe("Fleet UI components", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
  });

  it("renders FleetStatusTicker counts and triggers open callbacks", async () => {
    const onOpenMissionControl = vi.fn();
    const onOpenFleetWall = vi.fn();
    const onOpenInbox = vi.fn();

    await act(async () => {
      root.render(
        <FleetStatusTicker
          overview={SAMPLE_OVERVIEW}
          inboxCount={3}
          onOpenMissionControl={onOpenMissionControl}
          onOpenFleetWall={onOpenFleetWall}
          onOpenInbox={onOpenInbox}
        />,
      );
    });

    const ticker = byTestId("fleet-status-ticker");
    expect(ticker).not.toBeNull();
    expect(ticker?.textContent).toContain("1 running");
    expect(ticker?.textContent).toContain("3 need you");
    expect(ticker?.textContent).toContain("$1.25 today");
    expect(byTestId("fleet-inbox-badge")?.textContent).toBe("3");

    await act(async () => {
      byTestId("open-mission-control-btn")?.click();
      byTestId("open-fleet-wall-btn")?.click();
      byTestId("open-approvals-inbox-btn")?.click();
    });

    expect(onOpenMissionControl).toHaveBeenCalledTimes(1);
    expect(onOpenFleetWall).toHaveBeenCalledTimes(1);
    expect(onOpenInbox).toHaveBeenCalledTimes(1);
  });

  it("filters MissionControlModal across all/working/needs_you/vpn_alert/idle and search", async () => {
    const rpc = {
      threads: { stop: vi.fn().mockResolvedValue(undefined) },
    } as unknown as ReturnType<typeof createSpaceRpc>;

    await act(async () => {
      root.render(
        <MissionControlModal
          open={true}
          onOpenChange={vi.fn()}
          overview={SAMPLE_OVERVIEW}
          loading={false}
          bots={[] as Bot[]}
          rpc={rpc}
          onRefresh={vi.fn().mockResolvedValue(undefined)}
          onJumpToChat={vi.fn()}
          onOpenInMultiview={vi.fn()}
        />,
      );
    });

    expect(byTestId("mission-row-bot-working")).not.toBeNull();
    expect(byTestId("mission-row-bot-needs")).not.toBeNull();
    expect(byTestId("mission-row-bot-vpn")).not.toBeNull();
    expect(byTestId("mission-row-bot-idle")).not.toBeNull();

    await act(async () => {
      byTestId("mission-filter-working")?.click();
    });
    expect(byTestId("mission-row-bot-working")).not.toBeNull();
    expect(byTestId("mission-row-bot-idle")).toBeNull();

    await act(async () => {
      byTestId("mission-filter-needs_you")?.click();
    });
    expect(byTestId("mission-row-bot-needs")).not.toBeNull();
    expect(byTestId("mission-row-bot-working")).toBeNull();

    await act(async () => {
      byTestId("mission-filter-vpn_alert")?.click();
    });
    expect(byTestId("mission-row-bot-vpn")).not.toBeNull();
    expect(byTestId("mission-row-bot-needs")).toBeNull();

    await act(async () => {
      byTestId("mission-filter-idle")?.click();
    });
    expect(byTestId("mission-row-bot-idle")).not.toBeNull();
    expect(byTestId("mission-row-bot-vpn")).toBeNull();

    await act(async () => {
      byTestId("mission-filter-all")?.click();
    });
    const searchInput = document.body.querySelector(
      'input[aria-label="Search fleet bots"]',
    ) as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(searchInput, "claude");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(byTestId("mission-row-bot-needs")).not.toBeNull();
    expect(byTestId("mission-row-bot-working")).toBeNull();
  });

  it("batch-resolves low-risk approvals in ApprovalsInboxDrawer", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ resolved: 2, failed: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const onItemsResolved = vi.fn();
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        <ApprovalsInboxDrawer
          open={true}
          onOpenChange={vi.fn()}
          items={SAMPLE_INBOX_ITEMS}
          loading={false}
          onRefresh={onRefresh}
          onItemsResolved={onItemsResolved}
          onTakeoverBot={vi.fn()}
        />,
      );
    });

    const batchBtn = byTestId("approve-all-low-risk-btn");
    expect(batchBtn?.textContent).toContain("Approve All Low-Risk (2)");

    await act(async () => {
      batchBtn?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onItemsResolved).toHaveBeenCalledWith(["ask:msg-1", "ask:msg-2"]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/fleet/inbox/resolve",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      }),
    );
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({
      id: "ask:msg-1",
      kind: "approval",
      action: "approve",
    });
  });

  it("renders + suffix and timezone label in MissionControlModal when todayCostComplete is false", async () => {
    const partialOverview: FleetOverview = {
      ...SAMPLE_OVERVIEW,
      todayCostComplete: false,
      todayTimezone: "Asia/Singapore",
      bots: [
        {
          ...SAMPLE_OVERVIEW.bots[0]!,
          todayCostComplete: false,
        },
        ...SAMPLE_OVERVIEW.bots.slice(1),
      ],
    };
    const rpc = { threads: { stop: vi.fn() } } as unknown as ReturnType<typeof createSpaceRpc>;

    await act(async () => {
      root.render(
        <MissionControlModal
          open={true}
          onOpenChange={vi.fn()}
          overview={partialOverview}
          loading={false}
          bots={[] as Bot[]}
          rpc={rpc}
          onRefresh={vi.fn().mockResolvedValue(undefined)}
          onJumpToChat={vi.fn()}
          onOpenInMultiview={vi.fn()}
        />,
      );
    });

    const modalText = byTestId("mission-control-modal")?.textContent ?? "";
    expect(modalText).toContain("Today's Spend (Asia/Singapore)");
    expect(modalText).toContain("$1.25+");
    expect(modalText).toContain("$0.75+");
  });
});
