import { describe, expect, it } from "vitest";
import {
  BOT_MAX_PARALLEL_SUBAGENTS_MAX,
  BOT_MAX_PARALLEL_SUBAGENTS_MIN,
  MaxParallelSubagentsSchema,
} from "./bot.js";
import { UpdateBotInput } from "./update-bot.js";

describe("maxParallelSubagents contract validation", () => {
  it.each([BOT_MAX_PARALLEL_SUBAGENTS_MIN, 8, BOT_MAX_PARALLEL_SUBAGENTS_MAX])(
    "accepts valid integer override %d",
    (value) => {
      expect(MaxParallelSubagentsSchema.safeParse(value).success).toBe(true);
      expect(
        UpdateBotInput.safeParse({ botId: "bot_1", maxParallelSubagents: value }).success,
      ).toBe(true);
    },
  );

  it("accepts null and undefined to inherit global default", () => {
    expect(UpdateBotInput.safeParse({ botId: "bot_1", maxParallelSubagents: null }).success).toBe(
      true,
    );
    expect(
      UpdateBotInput.safeParse({ botId: "bot_1", maxParallelSubagents: undefined }).success,
    ).toBe(true);
    expect(UpdateBotInput.safeParse({ botId: "bot_1" }).success).toBe(true);
  });

  it.each([0, -1, 33, 999, 2.5, "4", Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects out-of-range or non-integer override %j",
    (value) => {
      expect(MaxParallelSubagentsSchema.safeParse(value).success).toBe(false);
      expect(
        UpdateBotInput.safeParse({ botId: "bot_1", maxParallelSubagents: value }).success,
      ).toBe(false);
    },
  );
});
