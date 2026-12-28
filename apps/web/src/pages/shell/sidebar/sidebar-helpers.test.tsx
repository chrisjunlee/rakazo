// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { FleetHelperSummary } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELPER_AUTO_COLLAPSE_MS } from "../../../lib/chat/helper-tree";
import { SidebarHelpers } from "./sidebar-helpers";

function helper(overrides: Partial<FleetHelperSummary> = {}): FleetHelperSummary {
  return {
    runId: "run-1",
    botId: "bot-1",
    spaceId: "space-1",
    threadId: "thread-1",
    sourceMessageId: "msg-1",
    agentId: "agent-1",
    name: "Scout",
    task: "Check venues",
    status: "running",
    startedAt: new Date("2026-12-28T08:00:00.000Z").toISOString(),
    completedAt: null,
    unseen: false,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-28T08:00:30.000Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderHelpers(
  helpers: FleetHelperSummary[],
  onOpenHelper: (helper: FleetHelperSummary) => void = () => undefined,
) {
  act(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarHelpers botId="bot-1" helpers={helpers} onOpenHelper={onOpenHelper} />
      </I18nProvider>,
    );
  });
}

describe("SidebarHelpers", () => {
  it("auto-expands running helpers, allows manual collapse, and calls onOpenHelper on click", () => {
    const onOpenHelper = vi.fn();
    const item = helper({ status: "running" });
    renderHelpers([item], onOpenHelper);

    const wrapper = container.querySelector('[data-sidebar-helpers="bot-1"]');
    expect(wrapper?.getAttribute("data-sidebar-helpers-expanded")).toBe("true");

    const row = container.querySelector(
      '[data-sidebar-helper-id="run-1"]',
    ) as HTMLButtonElement | null;
    expect(row?.textContent).toContain("Scout");
    act(() => row?.click());
    expect(onOpenHelper).toHaveBeenCalledExactlyOnceWith(item);

    const toggle = container.querySelector(
      '[data-sidebar-helpers-toggle="bot-1"]',
    ) as HTMLButtonElement;
    act(() => toggle.click());
    expect(wrapper?.getAttribute("data-sidebar-helpers-expanded")).toBe("false");
    expect(container.querySelector('[data-sidebar-helper-id="run-1"]')).toBeNull();
  });

  it("forces blocked helpers open and prevents manual collapse from hiding them", () => {
    renderHelpers([helper({ status: "blocked", name: "Approver" })]);

    const wrapper = container.querySelector('[data-sidebar-helpers="bot-1"]');
    expect(wrapper?.getAttribute("data-sidebar-helpers-expanded")).toBe("true");
    expect(wrapper?.getAttribute("data-sidebar-helpers-blocked")).toBe("true");

    const toggle = container.querySelector(
      '[data-sidebar-helpers-toggle="bot-1"]',
    ) as HTMLButtonElement;
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    act(() => toggle.click());
    expect(wrapper?.getAttribute("data-sidebar-helpers-expanded")).toBe("true");
    expect(container.querySelector('[data-sidebar-helper-id="run-1"]')).not.toBeNull();
  });

  it("auto-collapses 10 minutes after the latest helper finishes", () => {
    const finishedAt = new Date("2026-12-28T08:00:30.000Z").toISOString();
    renderHelpers([helper({ status: "done", completedAt: finishedAt })]);

    const wrapper = container.querySelector('[data-sidebar-helpers="bot-1"]');
    expect(wrapper?.getAttribute("data-sidebar-helpers-expanded")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(HELPER_AUTO_COLLAPSE_MS - 1_000);
    });
    expect(wrapper?.getAttribute("data-sidebar-helpers-expanded")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(wrapper?.getAttribute("data-sidebar-helpers-expanded")).toBe("false");
    expect(container.querySelector('[data-sidebar-helper-id="run-1"]')).toBeNull();
  });
});
