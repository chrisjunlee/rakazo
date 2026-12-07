// @vitest-environment jsdom

import type { Bot, ComputerStatus } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screenDockHeightPreference } from "../../lib/screen-dock";

let isMobile = false;
vi.mock("@rakazo/ui-web/hooks/use-mobile", () => ({
  useIsMobile: () => isMobile,
}));

import { DockedScreen } from "./DockedScreen";

let host: HTMLDivElement;
let root: Root;

const testBot = {
  id: "bot-1",
  spaceId: "space-1",
  name: "Scout",
  color: "blue",
  status: "online",
  computerMode: "dedicated",
} as unknown as Bot;

function computerStatus(overrides: Partial<ComputerStatus> = {}): ComputerStatus {
  return {
    botId: "bot-1",
    mode: "dedicated",
    kind: "docker",
    state: "running",
    controlHolder: "none",
    controlBotId: null,
    takeoverRequested: false,
    screenAvailable: true,
    screenWidth: 1280,
    screenHeight: 800,
    homeRevision: null,
    busyBotName: null,
    canUpdate: false,
    terminalAvailable: true,
    ...overrides,
  };
}

beforeEach(() => {
  isMobile = false;
  localStorage.clear();
  Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("DockedScreen", () => {
  it("renders on desktop with persisted divider height and controls", () => {
    screenDockHeightPreference.set(320);
    const onOpenFullWindow = vi.fn();
    const onClose = vi.fn();
    const onRefresh = vi.fn();

    act(() => {
      root.render(
        <DockedScreen
          bot={testBot}
          computer={computerStatus()}
          embeddedScreenUrl="http://localhost:5173/novnc/session/view/9999999999.sig/vnc.html"
          screenBotId="bot-1"
          computerScreenError={null}
          computerBooting={null}
          booting={false}
          onWake={vi.fn()}
          onRefresh={onRefresh}
          onOpenFullWindow={onOpenFullWindow}
          onClose={onClose}
        />,
      );
    });

    const divider = host.querySelector('[data-testid="docked-screen-divider"]') as HTMLElement;
    expect(divider).not.toBeNull();
    expect(divider.getAttribute("aria-valuenow")).toBe("320");

    // Keyboard resize persists updated height
    act(() => {
      divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      divider.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowDown", bubbles: true }));
    });
    expect(divider.getAttribute("aria-valuenow")).toBe("340");
    expect(screenDockHeightPreference.get()).toBe(340);

    // Desktop maximize invokes onOpenFullWindow
    const fullBtn = host.querySelector('[data-testid="docked-screen-full"]') as HTMLButtonElement;
    act(() => fullBtn.click());
    expect(onOpenFullWindow).toHaveBeenCalledOnce();

    // Refresh & close
    const refreshBtn = host.querySelector(
      '[data-testid="docked-screen-refresh"]',
    ) as HTMLButtonElement;
    act(() => refreshBtn.click());
    expect(onRefresh).toHaveBeenCalledOnce();

    const closeBtn = host.querySelector('[data-testid="docked-screen-close"]') as HTMLButtonElement;
    act(() => closeBtn.click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("supports mobile fullscreen mode, Wake when stopped, and 5x max wheel zoom with 1x reset", () => {
    isMobile = true;
    const onWake = vi.fn();
    const onTakeControl = vi.fn(() => true);

    act(() => {
      root.render(
        <DockedScreen
          bot={testBot}
          computer={computerStatus({ state: "stopped" })}
          embeddedScreenUrl={null}
          screenBotId="bot-1"
          computerScreenError={null}
          computerBooting={null}
          booting={false}
          onWake={onWake}
          onClose={vi.fn()}
        />,
      );
    });

    const wakeBtn = Array.from(host.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Wake",
    );
    expect(wakeBtn).toBeDefined();
    act(() => wakeBtn?.click());
    expect(onWake).toHaveBeenCalledOnce();

    // Render running screen on mobile
    act(() => {
      root.render(
        <DockedScreen
          bot={testBot}
          computer={computerStatus()}
          embeddedScreenUrl="http://localhost:5173/novnc/session/view/9999999999.sig/vnc.html"
          screenBotId="bot-1"
          computerScreenError={null}
          computerBooting={null}
          booting={false}
          onWake={onWake}
          onTakeControl={onTakeControl}
          onClose={vi.fn()}
        />,
      );
    });

    const view = host.querySelector('[data-testid="docked-screen-view"]') as HTMLElement;
    vi.spyOn(view, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 300,
      right: 400,
      bottom: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Ctrl+wheel zooms in and caps at 5.00x
    act(() => {
      for (let i = 0; i < 20; i++) {
        view.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -100,
            ctrlKey: true,
            clientX: 200,
            clientY: 150,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    });
    const zoomEl = host.querySelector('[data-testid="docked-screen-zoom"]') as HTMLElement;
    expect(zoomEl.dataset.zoom).toBe("5.00");

    // Reset zoom button resets back to 1.00
    const resetBtn = host.querySelector(
      '[data-testid="docked-screen-zoom-reset"]',
    ) as HTMLButtonElement;
    expect(resetBtn).not.toBeNull();
    act(() => resetBtn.click());
    expect(zoomEl.dataset.zoom).toBe("1.00");

    // Full screen on mobile sets data-full and Escape exits
    const fullBtn = host.querySelector('[data-testid="docked-screen-full"]') as HTMLButtonElement;
    act(() => fullBtn.click());
    expect(view.hasAttribute("data-full")).toBe(true);
    expect(onTakeControl).toHaveBeenCalledOnce();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(view.hasAttribute("data-full")).toBe(false);
  });

  it("asks for takeover confirmation when the bot holds control", () => {
    const onTakeControl = vi.fn(() => true);
    act(() => {
      root.render(
        <DockedScreen
          bot={testBot}
          computer={computerStatus({ controlHolder: "bot" })}
          embeddedScreenUrl="http://localhost:5173/novnc/session/view/9999999999.sig/vnc.html"
          screenBotId="bot-1"
          computerScreenError={null}
          computerBooting={null}
          booting={false}
          onWake={vi.fn()}
          onTakeControl={onTakeControl}
          onClose={vi.fn()}
        />,
      );
    });

    const takeBtn = host.querySelector(
      '[data-testid="docked-screen-take-control"]',
    ) as HTMLButtonElement;
    act(() => takeBtn.click());
    expect(host.querySelector('[data-testid="docked-screen-takeover"]')).not.toBeNull();
    expect(onTakeControl).not.toHaveBeenCalled();

    const confirmBtn = Array.from(
      host.querySelectorAll('[data-testid="docked-screen-takeover"] button'),
    ).find((b) => b.textContent === "Take over") as HTMLButtonElement;
    act(() => confirmBtn.click());
    expect(onTakeControl).toHaveBeenCalledOnce();
  });
});
