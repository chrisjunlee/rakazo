import { describe, expect, it, vi } from "vitest";
import type { BulkBotTarget } from "./bulk-bot-actions";
import { BULK_CONCURRENCY, BULK_CONFIRM_THRESHOLD, runBulkBots } from "./bulk-bot-actions";

function makeBots(count: number): BulkBotTarget[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `bot-${idx + 1}`,
    spaceId: "space-1",
    name: `Bot ${idx + 1}`,
    pinned: false,
    sectionId: null,
    unread: false,
    status: "idle",
    modelProvider: "anthropic",
    modelId: "claude-sonnet-4-5",
  }));
}

describe("runBulkBots", () => {
  it("exports expected concurrency and confirmation threshold constants", () => {
    expect(BULK_CONCURRENCY).toBe(5);
    expect(BULK_CONFIRM_THRESHOLD).toBe(5);
  });

  it("caps in-flight requests to BULK_CONCURRENCY (5) and reports progress", async () => {
    const bots = makeBots(12);
    let inFlight = 0;
    let maxInFlight = 0;
    const progress: Array<[number, number]> = [];

    const outcome = await runBulkBots(
      bots,
      async (bot) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        if (bot.id === "bot-4" || bot.id === "bot-9") {
          throw new Error(`boom-${bot.id}`);
        }
      },
      (done, total) => progress.push([done, total]),
      "fallback error",
    );

    expect(maxInFlight).toBeLessThanOrEqual(BULK_CONCURRENCY);
    expect(maxInFlight).toBe(BULK_CONCURRENCY);
    expect(outcome.succeeded).toHaveLength(10);
    expect(outcome.failed.map((f) => [f.bot.id, f.reason])).toEqual([
      ["bot-4", "boom-bot-4"],
      ["bot-9", "boom-bot-9"],
    ]);
    expect(progress).toHaveLength(12);
    expect(progress.at(-1)).toEqual([12, 12]);
  });

  it("handles empty bot lists without invoking action", async () => {
    const action = vi.fn(async () => undefined);
    const outcome = await runBulkBots([], action);
    expect(action).not.toHaveBeenCalled();
    expect(outcome).toEqual({ succeeded: [], failed: [] });
  });
});
