import { afterEach, describe, expect, it, vi } from "vitest";
import { helperResultText, maxParallelSubagents } from "./pi-runtime-subagent.js";

const limit = 100;

describe("helper result text", () => {
  it("keeps a short result unchanged", () => {
    expect(helperResultText("done.", undefined, limit)).toBe("done.");
    expect(helperResultText("Checked.", "Stopped.", limit)).toBe("Checked.\n\nStopped.");
  });

  it("clips a long result without a stop text to the limit", () => {
    const text = helperResultText("x".repeat(500), undefined, limit);
    expect(text).toHaveLength(limit);
    expect(text.endsWith("…")).toBe(true);
  });

  it("keeps the whole stop text and shortens only the narration before it", () => {
    const text = helperResultText("x".repeat(500), "Stopped here.", limit);
    expect(text.length).toBeLessThanOrEqual(limit);
    expect(text.endsWith("\n\nStopped here.")).toBe(true);
  });

  it("clips a stop text longer than the limit to the limit", () => {
    const text = helperResultText("x".repeat(50), "y".repeat(500), limit);
    expect(text).toHaveLength(limit);
    expect(text.startsWith("yyy")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
  });

  it("returns the stop text alone when it leaves no room for narration", () => {
    expect(helperResultText("x".repeat(50), "y".repeat(99), limit)).toBe("y".repeat(99));
  });
});

describe("maxParallelSubagents", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("inherits RAKAZO_MAX_PARALLEL_SUBAGENTS or default 8 when override is null or undefined", () => {
    vi.stubEnv("RAKAZO_MAX_PARALLEL_SUBAGENTS", "");
    expect(maxParallelSubagents()).toBe(8);
    expect(maxParallelSubagents(null)).toBe(8);
    expect(maxParallelSubagents(undefined)).toBe(8);

    vi.stubEnv("RAKAZO_MAX_PARALLEL_SUBAGENTS", "6");
    expect(maxParallelSubagents(null)).toBe(6);
    expect(maxParallelSubagents(undefined)).toBe(6);
  });

  it("applies lower-than-global and higher-than-global per-bot overrides", () => {
    vi.stubEnv("RAKAZO_MAX_PARALLEL_SUBAGENTS", "6");
    expect(maxParallelSubagents(2)).toBe(2);
    expect(maxParallelSubagents(12)).toBe(12);
    expect(maxParallelSubagents(32)).toBe(32);
  });

  it("clamps oversized overrides and ignores invalid non-positive or fractional overrides", () => {
    vi.stubEnv("RAKAZO_MAX_PARALLEL_SUBAGENTS", "5");
    expect(maxParallelSubagents(999)).toBe(32);
    expect(maxParallelSubagents(0)).toBe(5);
    expect(maxParallelSubagents(-3)).toBe(5);
    expect(maxParallelSubagents(2.5)).toBe(5);
    expect(maxParallelSubagents(Number.NaN)).toBe(5);
  });
});
