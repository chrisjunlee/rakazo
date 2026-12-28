import { describe, expect, it } from "vitest";
import {
  computeBotUrgency,
  documentTitleWithUrgency,
  rollupUrgency,
  URGENCY_RANK,
  urgencyCycleOrder,
  urgencyRollupCount,
} from "./urgency";

describe("URGENCY_RANK", () => {
  it("orders blocked > done > working > idle", () => {
    expect(URGENCY_RANK.blocked).toBeGreaterThan(URGENCY_RANK.done);
    expect(URGENCY_RANK.done).toBeGreaterThan(URGENCY_RANK.working);
    expect(URGENCY_RANK.working).toBeGreaterThan(URGENCY_RANK.idle);
  });
});

describe("computeBotUrgency", () => {
  it("classifies human waits, undismissed errors, and broken VPN as blocked", () => {
    expect(computeBotUrgency({ status: "waiting_input" })).toBe("blocked");
    expect(computeBotUrgency({ status: "waiting_takeover" })).toBe("blocked");
    expect(computeBotUrgency({ status: "needs_you" })).toBe("blocked");
    expect(computeBotUrgency({ status: "vpn_alert" })).toBe("blocked");
    expect(computeBotUrgency({ status: "failed" })).toBe("blocked");
    expect(computeBotUrgency({ status: "idle", runErrorId: "err-1" })).toBe("blocked");
    expect(computeBotUrgency({ status: "idle", hasDisplayedRunError: true })).toBe("blocked");
    expect(computeBotUrgency({ status: "running", vpnBroken: true })).toBe("blocked");
  });

  it("ignores dismissed errors and classifies active work as working", () => {
    expect(
      computeBotUrgency({
        status: "idle",
        runErrorId: "err-1",
        dismissedRunErrorIds: new Set(["err-1"]),
      }),
    ).toBe("idle");
    expect(
      computeBotUrgency({
        status: "failed",
        runErrorId: "err-1",
        dismissedRunErrorIds: new Set(["err-1"]),
      }),
    ).toBe("idle");
    expect(computeBotUrgency({ status: "running" })).toBe("working");
    expect(computeBotUrgency({ status: "queued" })).toBe("working");
    expect(computeBotUrgency({ status: "leased" })).toBe("working");
    expect(computeBotUrgency({ status: "working", hasUnseenCompletedRun: true })).toBe("working");
  });

  it("classifies unseen completed runs as done unless focused or marked read", () => {
    expect(computeBotUrgency({ status: "idle", unread: true, hasUnseenCompletedRun: true })).toBe(
      "done",
    );
    expect(computeBotUrgency({ status: "idle", hasUnseenCompletedRun: true })).toBe("done");
    expect(computeBotUrgency({ status: "idle", unread: false, hasUnseenCompletedRun: true })).toBe(
      "idle",
    );
    expect(
      computeBotUrgency({
        status: "idle",
        unread: true,
        hasUnseenCompletedRun: true,
        focused: true,
      }),
    ).toBe("idle");
    expect(
      computeBotUrgency({
        status: "idle",
        unread: true,
        lastCompletedRunAt: "2026-12-28T10:00:00.000Z",
        lastReadAt: "2026-12-28T09:59:00.000Z",
      }),
    ).toBe("done");
    expect(
      computeBotUrgency({
        status: "idle",
        unread: true,
        lastCompletedRunAt: "2026-12-28T09:59:00.000Z",
        lastReadAt: "2026-12-28T10:00:00.000Z",
      }),
    ).toBe("idle");
    expect(
      computeBotUrgency({
        status: "idle",
        unread: true,
        lastCompletedRunAt: "2026-12-28T10:00:00.000Z",
        lastReadAt: null,
      }),
    ).toBe("done");
    expect(computeBotUrgency({ status: "idle", unread: true })).toBe("idle");
  });
});

describe("rollupUrgency", () => {
  it("rolls up worst tier and counts", () => {
    expect(rollupUrgency([])).toEqual({
      urgency: "idle",
      blockedCount: 0,
      doneCount: 0,
      workingCount: 0,
    });
    expect(rollupUrgency(["idle", "working"])).toEqual({
      urgency: "working",
      blockedCount: 0,
      doneCount: 0,
      workingCount: 1,
    });
    const mixed = rollupUrgency(["working", "done", "idle", "done"]);
    expect(mixed).toEqual({ urgency: "done", blockedCount: 0, doneCount: 2, workingCount: 1 });
    expect(urgencyRollupCount(mixed)).toBe(2);
    const blocked = rollupUrgency(["working", "done", "blocked", "blocked"]);
    expect(blocked).toEqual({
      urgency: "blocked",
      blockedCount: 2,
      doneCount: 1,
      workingCount: 1,
    });
    expect(urgencyRollupCount(blocked)).toBe(2);
  });
});

describe("urgencyCycleOrder", () => {
  it("orders urgent bots blocked -> done -> working, preserving sidebar order within each tier", () => {
    const ordered = urgencyCycleOrder([
      { id: "idle-1", urgency: "idle" },
      { id: "work-1", urgency: "working" },
      { id: "done-1", urgency: "done" },
      { id: "block-1", urgency: "blocked" },
      { id: "work-2", urgency: "working" },
      { id: "done-2", urgency: "done" },
      { id: "block-2", urgency: "blocked" },
    ]);
    expect(ordered.map((bot) => bot.id)).toEqual([
      "block-1",
      "block-2",
      "done-1",
      "done-2",
      "work-1",
      "work-2",
    ]);
  });

  it("returns empty when every bot is idle", () => {
    expect(urgencyCycleOrder([{ id: "a", urgency: "idle" }])).toEqual([]);
  });
});

describe("documentTitleWithUrgency", () => {
  it("prioritizes blocked over done and restores cleanly when zero", () => {
    expect(documentTitleWithUrgency("Rakazo", { blockedCount: 2, doneCount: 3 })).toBe(
      "(2 Needs You) Rakazo",
    );
    expect(documentTitleWithUrgency("Rakazo", { blockedCount: 0, doneCount: 3 })).toBe(
      "(3 Done) Rakazo",
    );
    expect(documentTitleWithUrgency("Rakazo", { blockedCount: 0, doneCount: 0 })).toBe("Rakazo");
  });
});
