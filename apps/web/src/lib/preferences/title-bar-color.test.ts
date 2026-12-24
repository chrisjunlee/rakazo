// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyTitleBarColor,
  normalizeTitleBarColor,
  TITLE_BAR_COLOR_CSS_VAR,
  TITLE_BAR_COLOR_STORAGE_KEY,
  titleBarColorPreference,
} from "./title-bar-color";

function rootElement() {
  const properties = new Map<string, string>();
  return {
    properties,
    style: {
      setProperty: (name: string, value: string) => void properties.set(name, value),
      removeProperty: (name: string) => void properties.delete(name),
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  titleBarColorPreference.set(null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("title bar color preference", () => {
  it("normalizes hex colors and reads anything else as no color", () => {
    expect(normalizeTitleBarColor("#1E3A5F")).toBe("#1e3a5f");
    expect(normalizeTitleBarColor(" 1e3a5f ")).toBe("#1e3a5f");
    expect(normalizeTitleBarColor("#abc")).toBe("#aabbcc");
    expect(normalizeTitleBarColor("")).toBeNull();
    expect(normalizeTitleBarColor("#12345")).toBeNull();
    expect(normalizeTitleBarColor("red")).toBeNull();
    expect(normalizeTitleBarColor(null)).toBeNull();
  });

  it("defaults to following the theme and saves a chosen color", () => {
    expect(titleBarColorPreference.get()).toBeNull();
    titleBarColorPreference.set("#1E3A5F");
    expect(titleBarColorPreference.get()).toBe("#1e3a5f");
    expect(localStorage.getItem(TITLE_BAR_COLOR_STORAGE_KEY)).toBe("#1e3a5f");
    titleBarColorPreference.set(null);
    expect(localStorage.getItem(TITLE_BAR_COLOR_STORAGE_KEY)).toBeNull();
  });

  it("ignores a saved value that is not a hex color", async () => {
    localStorage.setItem(TITLE_BAR_COLOR_STORAGE_KEY, "not-a-color");
    vi.resetModules();
    const { titleBarColorPreference: fresh } = await import("./title-bar-color");
    expect(fresh.get()).toBeNull();
  });

  it("paints the custom property for the chrome element and clears it for null", () => {
    const root = rootElement();
    applyTitleBarColor("#1e3a5f", root as unknown as HTMLElement);
    expect(root.properties.get(TITLE_BAR_COLOR_CSS_VAR)).toBe("#1e3a5f");
    applyTitleBarColor(null, root as unknown as HTMLElement);
    expect(root.properties.has(TITLE_BAR_COLOR_CSS_VAR)).toBe(false);
  });

  it("paints the stored preference on the document by default", () => {
    titleBarColorPreference.set("#14532d");
    applyTitleBarColor();
    expect(document.documentElement.style.getPropertyValue(TITLE_BAR_COLOR_CSS_VAR)).toBe(
      "#14532d",
    );
    applyTitleBarColor(null);
    expect(document.documentElement.style.getPropertyValue(TITLE_BAR_COLOR_CSS_VAR)).toBe("");
  });
});
