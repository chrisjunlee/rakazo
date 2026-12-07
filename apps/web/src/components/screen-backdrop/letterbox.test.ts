import { describe, expect, it } from "vitest";
import { letterboxBars } from "./letterbox";

describe("letterboxBars", () => {
  it("leaves bars at the sides of a wide box", () => {
    expect(letterboxBars({ width: 1000, height: 450 }, { width: 1600, height: 900 })).toEqual([
      { x: 0, y: 0, width: 100, height: 450 },
      { x: 900, y: 0, width: 100, height: 450 },
    ]);
  });

  it("leaves bars above and below a tall box", () => {
    expect(letterboxBars({ width: 800, height: 650 }, { width: 1600, height: 900 })).toEqual([
      { x: 0, y: 0, width: 800, height: 100 },
      { x: 0, y: 550, width: 800, height: 100 },
    ]);
  });

  it("leaves nothing when the screen nearly fills the box", () => {
    expect(letterboxBars({ width: 810, height: 450 }, { width: 1600, height: 900 })).toEqual([]);
  });
});
