// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  clampDockHeight,
  DOCK_MIN_HEIGHT,
  defaultDockHeight,
  screenDockHeightPreference,
  screenDockPreference,
} from "./screen-dock";

afterEach(() => {
  localStorage.clear();
});

describe("screen-dock preferences and height clamping", () => {
  it("persists dock on/off state", () => {
    expect(screenDockPreference.get()).toBe(false);
    screenDockPreference.set(true);
    expect(screenDockPreference.get()).toBe(true);
    screenDockPreference.set(false);
    expect(screenDockPreference.get()).toBe(false);
  });

  it("persists dock height rounded to integer pixels", () => {
    expect(screenDockHeightPreference.get()).toBe(0);
    screenDockHeightPreference.set(312.6);
    expect(localStorage.getItem("rakazo.screenDockHeight")).toBe("313");
  });

  it("clamps dock height to at least DOCK_MIN_HEIGHT and at most 70% (or 40% when viewport < 520px)", () => {
    expect(clampDockHeight(20, 900)).toBe(DOCK_MIN_HEIGHT);
    expect(clampDockHeight(800, 900)).toBe(630);
    expect(clampDockHeight(400, 480)).toBe(192);
  });

  it("uses 45% default height on desktop and 32% on phone", () => {
    expect(defaultDockHeight(1000, false)).toBe(450);
    expect(defaultDockHeight(1000, true)).toBe(320);
  });
});
