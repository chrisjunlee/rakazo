import { sharedTeamScreenId } from "@rakazo/core/node/shared-browser-profile";
import { describe, expect, it } from "vitest";
import type { ScreenAssignment } from "./supervisor-logic.js";
import { nextScreenIndex } from "./supervisor-logic.js";

describe("shared Team Computer screen concurrency", () => {
  it("allows concurrent bots on the shared team screen without rejecting older leases", () => {
    const assigned = new Map<string, ScreenAssignment>();
    const shared = sharedTeamScreenId("space-personal");

    const idxA = nextScreenIndex(assigned, shared, "run-a:10");
    const idxB = nextScreenIndex(assigned, shared, "run-b:11");
    // Bot A continuing with its earlier fence must NOT be rejected on a shared team screen.
    const idxAAgain = nextScreenIndex(assigned, shared, "run-a:10");

    expect(idxA).toBe(0);
    expect(idxB).toBe(0);
    expect(idxAAgain).toBe(0);
  });

  it("still enforces strict lease fencing for isolated per-bot screens", () => {
    const assigned = new Map<string, ScreenAssignment>();
    const isolated = "bot-isolated-1";

    expect(nextScreenIndex(assigned, isolated, "run-a:10")).toBe(0);
    expect(nextScreenIndex(assigned, isolated, "run-b:11")).toBe(0);
    expect(() => nextScreenIndex(assigned, isolated, "run-a:10")).toThrow(
      "This Team Computer screen is owned by a newer execution.",
    );
  });
});
