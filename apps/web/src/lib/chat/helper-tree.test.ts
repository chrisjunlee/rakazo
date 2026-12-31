import type { FleetHelperSummary } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  buildHelpersByBotId,
  helperElapsedLabel,
  isHelperGroupDefaultExpanded,
  isHelperGroupExpanded,
  nextHelperAutoCollapseDelayMs,
  sortSidebarHelpers,
} from "./helper-tree";

const BASE_MS = Date.parse("2026-12-28T08:00:00.000Z");

function makeHelper(overrides: Partial<FleetHelperSummary> = {}): FleetHelperSummary {
  return {
    runId: "run-1",
    botId: "bot-1",
    spaceId: "space-1",
    threadId: "thread-1",
    sourceMessageId: "msg-1",
    agentId: "agent-1",
    name: "Scout",
    task: "Search docs",
    status: "running",
    startedAt: new Date(BASE_MS - 15_000).toISOString(),
    completedAt: null,
    unseen: false,
    ...overrides,
  };
}

describe("helper-tree Option A rules", () => {
  it("auto-expands when any helper is running or blocked", () => {
    expect(isHelperGroupDefaultExpanded([], BASE_MS)).toBe(false);
    expect(isHelperGroupDefaultExpanded([makeHelper({ status: "running" })], BASE_MS)).toBe(true);
    expect(isHelperGroupDefaultExpanded([makeHelper({ status: "blocked" })], BASE_MS)).toBe(true);
  });

  it("stays expanded for 10m after the latest helper finishes, then auto-collapses", () => {
    const olderDone = makeHelper({
      runId: "r-old",
      status: "done",
      completedAt: new Date(BASE_MS - 12 * 60 * 1000).toISOString(),
    });
    const newerFailed = makeHelper({
      runId: "r-new",
      status: "failed",
      completedAt: new Date(BASE_MS - 9 * 60 * 1000).toISOString(),
    });

    expect(isHelperGroupDefaultExpanded([olderDone, newerFailed], BASE_MS)).toBe(true);
    expect(nextHelperAutoCollapseDelayMs([olderDone, newerFailed], BASE_MS)).toBe(60 * 1000);

    const justBeforeTenMin = BASE_MS + 59_000;
    expect(isHelperGroupDefaultExpanded([olderDone, newerFailed], justBeforeTenMin)).toBe(true);

    const atTenMin = BASE_MS + 60 * 1000;
    expect(isHelperGroupDefaultExpanded([olderDone, newerFailed], atTenMin)).toBe(false);
    expect(nextHelperAutoCollapseDelayMs([olderDone, newerFailed], atTenMin)).toBeNull();
  });

  it("always forces blocked helpers open even when manually collapsed", () => {
    const blocked = makeHelper({ status: "blocked" });
    expect(isHelperGroupExpanded([blocked], false, BASE_MS)).toBe(true);
    expect(isHelperGroupExpanded([blocked], undefined, BASE_MS)).toBe(true);

    const running = makeHelper({ status: "running" });
    expect(isHelperGroupExpanded([running], false, BASE_MS)).toBe(false);
    expect(isHelperGroupExpanded([running], undefined, BASE_MS)).toBe(true);

    const settledOld = makeHelper({
      status: "stopped",
      completedAt: new Date(BASE_MS - 15 * 60 * 1000).toISOString(),
    });
    expect(isHelperGroupExpanded([settledOld], true, BASE_MS)).toBe(true);
    expect(isHelperGroupExpanded([settledOld], undefined, BASE_MS)).toBe(false);
  });

  it("returns null collapse delay while active helpers are present", () => {
    const running = makeHelper({ status: "running" });
    const done = makeHelper({
      runId: "r-done",
      status: "done",
      completedAt: new Date(BASE_MS - 60_000).toISOString(),
    });
    expect(nextHelperAutoCollapseDelayMs([running, done], BASE_MS)).toBeNull();
  });

  it("sorts blocked first, then running, failed, done, stopped", () => {
    const sorted = sortSidebarHelpers([
      makeHelper({ runId: "s", status: "stopped", name: "Stopped" }),
      makeHelper({ runId: "d", status: "done", name: "Done" }),
      makeHelper({ runId: "f", status: "failed", name: "Failed" }),
      makeHelper({ runId: "r", status: "running", name: "Running" }),
      makeHelper({ runId: "b", status: "blocked", name: "Blocked" }),
    ]);
    expect(sorted.map((h) => h.runId)).toEqual(["b", "r", "f", "d", "s"]);
  });

  it("formats elapsed labels and builds bot lookup map", () => {
    expect(helperElapsedLabel(makeHelper({ status: "blocked" }), BASE_MS)).toBe("Needs input");
    expect(
      helperElapsedLabel(
        makeHelper({ status: "running", startedAt: new Date(BASE_MS - 12_000).toISOString() }),
        BASE_MS,
      ),
    ).toBe("12s");
    expect(
      helperElapsedLabel(
        makeHelper({
          status: "done",
          startedAt: new Date(BASE_MS - 5_000).toISOString(),
          completedAt: new Date(BASE_MS).toISOString(),
        }),
        BASE_MS,
      ),
    ).toBe("5s");

    const map = buildHelpersByBotId({
      bots: [
        { botId: "bot-empty" },
        {
          botId: "bot-1",
          helpers: [
            makeHelper({ runId: "done", status: "done" }),
            makeHelper({ runId: "blk", status: "blocked" }),
          ],
        },
      ],
    });
    expect(map.has("bot-empty")).toBe(false);
    expect(map.get("bot-1")?.map((h) => h.runId)).toEqual(["blk", "done"]);
  });

  it("applies recursive Option A rules across nested level-2 helpers", () => {
    const blockedLeaf = makeHelper({
      runId: "l2-blocked",
      parentRunId: "l1-done",
      depth: 2,
      status: "blocked",
      completedAt: null,
    });
    const doneParentWithBlockedLeaf = makeHelper({
      runId: "l1-done",
      depth: 1,
      status: "done",
      completedAt: new Date(BASE_MS - 20 * 60 * 1000).toISOString(),
      children: [blockedLeaf],
    });

    expect(isHelperGroupExpanded([doneParentWithBlockedLeaf], false, BASE_MS)).toBe(true);
    expect(nextHelperAutoCollapseDelayMs([doneParentWithBlockedLeaf], BASE_MS)).toBeNull();

    const recentLeaf = makeHelper({
      runId: "l2-done",
      parentRunId: "l1-old",
      depth: 2,
      status: "done",
      completedAt: new Date(BASE_MS - 8 * 60 * 1000).toISOString(),
    });
    const oldParent = makeHelper({
      runId: "l1-old",
      depth: 1,
      status: "done",
      completedAt: new Date(BASE_MS - 20 * 60 * 1000).toISOString(),
      children: [recentLeaf],
    });

    expect(isHelperGroupDefaultExpanded([oldParent], BASE_MS)).toBe(true);
    expect(nextHelperAutoCollapseDelayMs([oldParent], BASE_MS)).toBe(2 * 60 * 1000);
    expect(isHelperGroupDefaultExpanded([oldParent], BASE_MS + 2 * 60 * 1000)).toBe(false);

    const sorted = sortSidebarHelpers([
      makeHelper({ runId: "l1-plain-done", depth: 1, status: "done", name: "Alpha" }),
      doneParentWithBlockedLeaf,
    ]);
    expect(sorted.map((h) => h.runId)).toEqual(["l1-done", "l1-plain-done"]);
  });
});
