// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TITLE_BAR_COLOR_CSS_VAR,
  TITLE_BAR_COLOR_PRESETS,
  titleBarColorPreference,
} from "../lib/preferences/title-bar-color";
import { applyUiAppearance } from "../lib/preferences/ui-appearance";
import { TitleBar } from "./TitleBar";
import { menuPosition } from "./TitleBarColorMenu";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function stubOverlay(visible: boolean) {
  const listeners = new Set<() => void>();
  const overlay = {
    visible,
    addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
  };
  Object.defineProperty(navigator, "windowControlsOverlay", {
    configurable: true,
    value: overlay,
  });
  return overlay;
}

function rightClick(element: Element, x = 40, y = 24) {
  act(() => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y }),
    );
  });
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  titleBarColorPreference.set(null);
  localStorage.clear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (navigator as Navigator & { windowControlsOverlay?: unknown }).windowControlsOverlay;
  delete document.documentElement.dataset.titleBar;
  document.documentElement.removeAttribute("style");
  vi.unstubAllGlobals();
});

describe("TitleBar", () => {
  it("renders nothing outside a window-controls-overlay window", () => {
    act(() => root.render(<TitleBar />));
    expect(host.childNodes).toHaveLength(0);
    expect(document.documentElement.dataset.titleBar).toBeUndefined();
  });

  it("reserves the titlebar strip and labels itself when the overlay is visible", () => {
    stubOverlay(true);
    act(() => root.render(<TitleBar />));
    expect(host.querySelector('[data-testid="title-bar"]')?.textContent).toBe("RockHyraxo");
    expect(document.documentElement.dataset.titleBar).toBe("wco");
  });

  it("opens the color menu on right-click and applies a preset immediately", () => {
    stubOverlay(true);
    act(() => root.render(<TitleBar />));
    rightClick(host.querySelector('[data-testid="title-bar"]')!, 120, 20);
    const menu = document.body.querySelector('[data-testid="title-bar-color-menu"]');
    expect(menu).not.toBeNull();

    const swatch = menu!.querySelector<HTMLButtonElement>(
      `button[aria-label="${TITLE_BAR_COLOR_PRESETS[1]!.name}"]`,
    )!;
    click(swatch);

    expect(titleBarColorPreference.get()).toBe(TITLE_BAR_COLOR_PRESETS[1]!.value);
    expect(localStorage.getItem("rakazo.titleBarColor")).toBe(TITLE_BAR_COLOR_PRESETS[1]!.value);
    expect(document.documentElement.style.getPropertyValue(TITLE_BAR_COLOR_CSS_VAR)).toBe(
      TITLE_BAR_COLOR_PRESETS[1]!.value,
    );
    expect(document.body.querySelector('[data-testid="title-bar-color-menu"]')).toBeNull();
  });

  it("applies a custom hex color and rejects an invalid one", () => {
    stubOverlay(true);
    act(() => root.render(<TitleBar />));
    rightClick(host.querySelector('[data-testid="title-bar"]')!);
    const menu = document.body.querySelector('[data-testid="title-bar-color-menu"]')!;
    const input = menu.querySelector<HTMLInputElement>('input[aria-label="Custom color"]')!;
    const apply = menu.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    setInputValue(input, "nope");
    expect(apply.disabled).toBe(true);

    setInputValue(input, "#08F");
    expect(apply.disabled).toBe(false);
    act(() => {
      apply
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(titleBarColorPreference.get()).toBe("#0088ff");
    expect(document.documentElement.style.getPropertyValue(TITLE_BAR_COLOR_CSS_VAR)).toBe(
      "#0088ff",
    );
  });

  it("returns to the theme color from the menu", () => {
    stubOverlay(true);
    titleBarColorPreference.set("#14532d");
    act(() => root.render(<TitleBar />));
    rightClick(host.querySelector('[data-testid="title-bar"]')!);
    const menu = document.body.querySelector('[data-testid="title-bar-color-menu"]')!;
    const reset = [...menu.querySelectorAll("button")].find(
      (button) => button.textContent === "Use theme color",
    )!;
    click(reset);
    expect(titleBarColorPreference.get()).toBeNull();
    expect(document.documentElement.style.getPropertyValue(TITLE_BAR_COLOR_CSS_VAR)).toBe("");
  });

  it("closes on Escape", () => {
    stubOverlay(true);
    act(() => root.render(<TitleBar />));
    rightClick(host.querySelector('[data-testid="title-bar"]')!);
    expect(document.body.querySelector('[data-testid="title-bar-color-menu"]')).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="title-bar-color-menu"]')).toBeNull();
  });

  it("keeps the light/dark appearance resolving while a title bar color is set", () => {
    document.head.innerHTML = '<meta name="theme-color" content="#ffffff">';
    const meta = document.querySelector('meta[name="theme-color"]')!;
    titleBarColorPreference.set("#1e3a5f");

    applyUiAppearance("dark", "dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(meta.getAttribute("content")).toBe("#1e3a5f");

    titleBarColorPreference.set(null);
    applyUiAppearance("light", "light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(meta.getAttribute("content")).not.toBe("#1e3a5f");
  });
});

describe("menuPosition", () => {
  it("keeps the menu inside the viewport", () => {
    expect(menuPosition({ x: 1000, y: 700 }, { width: 1024, height: 768 })).toEqual({
      x: 800,
      y: 552,
    });
    expect(menuPosition({ x: 4, y: 2 }, { width: 1024, height: 768 })).toEqual({ x: 8, y: 8 });
  });
});
