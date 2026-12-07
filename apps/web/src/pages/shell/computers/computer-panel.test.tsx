// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Bot, ComputerStatus } from "@rakazo/contracts";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@rakazo/ui-web", () => ({
  BotAvatar: () => null,
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
}));
vi.mock("../../../components/computers/ComputersUnavailableHint", () => ({
  ComputersUnavailableHint: () => null,
}));

import { ComputerPanel } from "./computer-panel";

let container: HTMLDivElement;
let root: Root;

const bot = { id: "bot-1", name: "Ada" } as Bot;

function computer(state: ComputerStatus["state"]): ComputerStatus {
  return {
    botId: "bot-1",
    mode: "team",
    kind: "boat",
    state,
    controlHolder: "none",
    controlBotId: null,
    takeoverRequested: false,
    screenAvailable: state === "running",
    screenWidth: 1280,
    screenHeight: 800,
    homeRevision: null,
    busyBotName: null,
    canUpdate: false,
    terminalAvailable: false,
  };
}

async function render(
  status: ComputerStatus | null,
  onOpen = vi.fn(),
  disk?: { cleaningUpDisk?: boolean; onCleanUpDisk: () => void; onDismissDiskWarning: () => void },
  embeddedScreenUrl: string | null = null,
  onWake = vi.fn(),
  shownAbove = false,
) {
  await act(async () => {
    root.render(
      <ComputerPanel
        bot={bot}
        computer={status}
        computerOpen={false}
        shownAbove={shownAbove}
        embeddedScreenUrl={embeddedScreenUrl}
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        booting={false}
        showingRecoveryHint={false}
        showComputerRecoveryHint={false}
        onRecovered={() => undefined}
        onRecoveryDismissed={() => undefined}
        onWake={onWake}
        onOpen={onOpen}
        {...disk}
      />,
    );
  });
  return onOpen;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each([null, computer("stopped"), computer("suspended")])(
  "shows an idle computer asleep until its Wake button is pressed",
  async (status) => {
    const onWake = vi.fn();
    const onOpen = await render(status, vi.fn(), undefined, null, onWake);
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector('[data-state="idle"]')?.textContent).toContain("Asleep");
    expect(container.querySelector('[data-testid="computer-preview-open"]')).toBeNull();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="computer-preview-wake"]')?.click(),
    );
    // Waking keeps the panel where it is; only the full-screen button opens the window.
    expect(onWake).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
  },
);

it("shows a running computer's live screen with a full-screen button", async () => {
  const onOpen = await render(
    computer("running"),
    vi.fn(),
    undefined,
    "https://screen.example.test/",
  );
  expect(container.querySelector('[data-state="running"] iframe')?.getAttribute("src")).toBe(
    "https://screen.example.test/",
  );
  expect(container.querySelector("iframe")?.tabIndex).toBe(-1);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="computer-preview-open"]')?.click(),
  );
  expect(onOpen).toHaveBeenCalledOnce();
});

it("leaves the live screen to the dock while it is shown above the chat", async () => {
  const url = "https://screen.example.test/";
  await render(computer("running"), vi.fn(), undefined, url, vi.fn(), true);
  expect(container.querySelector("iframe")).toBeNull();
  expect(container.textContent).toContain("Shown above chat");
  expect(container.querySelector('[data-testid="computer-preview-open"]')).not.toBeNull();
});

it("shows the person's own machine from what the server says", async () => {
  await render({ ...computer("running"), kind: "desktop", runsOnUserMachine: false });
  expect(container.querySelector('[data-state="running"]')).not.toBeNull();
  await render({ ...computer("running"), kind: "any-kind", runsOnUserMachine: true });
  expect(container.querySelector('[data-state="running"]')).toBeNull();
  expect(container.textContent).toContain("This bot runs on this computer");
  await render({ ...computer("stopped"), kind: "any-kind", runsOnUserMachine: true });
  expect(container.querySelector('[data-state="idle"]')).toBeNull();
});

it("still shows the person's own machine when an older server names it only by kind", async () => {
  await render({ ...computer("running"), kind: "desktop" });
  expect(container.querySelector('[data-state="running"]')).toBeNull();
  expect(container.textContent).toContain("This bot runs on this computer");
});

it("shows a computer of a kind this build does not know like any other", async () => {
  await render({ ...computer("stopped"), kind: "a-provider-since-removed" });
  expect(container.querySelector('[data-state="idle"]')?.textContent).toContain("Asleep");
  await render({ ...computer("running"), kind: "a-provider-since-removed" });
  expect(container.querySelector('[data-state="running"]')?.textContent).toContain(
    "Connecting to the screen…",
  );
});

it.each([computer("running"), computer("suspended")])(
  "warns that the disk is nearly full and offers a clean up",
  async (status) => {
    const disk = { onCleanUpDisk: vi.fn(), onDismissDiskWarning: vi.fn() };
    await render({ ...status, diskFullPercent: 93 }, vi.fn(), disk);
    const warning = container.querySelector('[data-testid="computer-disk-warning"]');
    expect(warning?.textContent).toContain("Clean up");
    const [cleanUp, dismiss] = warning?.querySelectorAll("button") ?? [];
    await act(async () => cleanUp?.click());
    await act(async () => dismiss?.click());
    expect(disk.onCleanUpDisk).toHaveBeenCalledOnce();
    expect(disk.onDismissDiskWarning).toHaveBeenCalledOnce();
  },
);

it("holds Clean up while a clean up is being sent", async () => {
  const disk = { cleaningUpDisk: true, onCleanUpDisk: vi.fn(), onDismissDiskWarning: vi.fn() };
  await render({ ...computer("running"), diskFullPercent: 93 }, vi.fn(), disk);
  const [cleanUp] =
    container.querySelector('[data-testid="computer-disk-warning"]')?.querySelectorAll("button") ??
    [];
  expect(cleanUp?.hasAttribute("disabled")).toBe(true);
});

it("shows no disk warning while the disk has room", async () => {
  await render(computer("running"), vi.fn(), {
    onCleanUpDisk: vi.fn(),
    onDismissDiskWarning: vi.fn(),
  });
  expect(container.querySelector('[data-testid="computer-disk-warning"]')).toBeNull();
});

it("never shows another bot's computer status or screen iframe across a bot switch", async () => {
  const otherComputer = { ...computer("running"), botId: "bot-2", diskFullPercent: 95 };
  await render(otherComputer, vi.fn(), undefined, "https://example.test/bot-2/screen");
  expect(container.querySelector("iframe")).toBeNull();
  expect(container.querySelector('[data-state="idle"]')?.textContent).toContain("Asleep");
  expect(container.querySelector('[data-testid="computer-disk-warning"]')).toBeNull();

  // Even when computer.botId matches, a screen URL owned by another bot is suppressed.
  await act(async () => {
    root.render(
      <ComputerPanel
        bot={bot}
        computer={computer("running")}
        computerOpen={false}
        embeddedScreenUrl="https://example.test/bot-2/screen"
        screenBotId="bot-2"
        heldScreen={{ url: "https://example.test/bot-2/held", key: "held-2" }}
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        booting={false}
        showingRecoveryHint={false}
        showComputerRecoveryHint={false}
        onRecovered={() => undefined}
        onRecoveryDismissed={() => undefined}
        onWake={() => undefined}
        onOpen={vi.fn()}
      />,
    );
  });
  expect(container.querySelector("iframe")).toBeNull();
  expect(container.querySelector('[data-state="running"]')?.textContent).toContain(
    "Connecting to the screen…",
  );
});

it("lets a running preview take control on click while keeping full screen on its corner button", async () => {
  const onOpen = vi.fn();
  const onTakeControl = vi.fn();
  await act(async () => {
    root.render(
      <ComputerPanel
        bot={bot}
        computer={computer("running")}
        computerOpen={false}
        embeddedScreenUrl="https://screen.example.test/"
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        booting={false}
        showingRecoveryHint={false}
        showComputerRecoveryHint={false}
        onRecovered={() => undefined}
        onRecoveryDismissed={() => undefined}
        onWake={vi.fn()}
        onOpen={onOpen}
        onTakeControl={onTakeControl}
      />,
    );
  });
  const controlBtn = container.querySelector<HTMLButtonElement>(
    '[data-testid="computer-preview-control"]',
  );
  expect(controlBtn?.textContent).toContain("Click to take control");
  await act(async () => controlBtn?.click());
  expect(onTakeControl).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();

  const onRelease = vi.fn();
  await act(async () => {
    root.render(
      <ComputerPanel
        bot={bot}
        computer={{ ...computer("running"), controlHolder: "user" }}
        computerOpen={false}
        hasControl
        embeddedScreenUrl="https://screen.example.test/"
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        booting={false}
        showingRecoveryHint={false}
        showComputerRecoveryHint={false}
        onRecovered={() => undefined}
        onRecoveryDismissed={() => undefined}
        onWake={vi.fn()}
        onOpen={onOpen}
        onTakeControl={onTakeControl}
        onRelease={onRelease}
      />,
    );
  });
  expect(container.querySelector('[data-testid="computer-preview-control"]')).toBeNull();
  expect(container.querySelector<HTMLIFrameElement>("iframe")?.style.pointerEvents).toBe("auto");
  expect(container.querySelector('[data-testid="computer-preview-control-ring"]')).not.toBeNull();
  expect(
    container.querySelector('[data-testid="computer-preview-control-tag"]')?.textContent,
  ).toContain("You're in control");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="computer-preview-release"]')?.click(),
  );
  expect(onRelease).toHaveBeenCalledOnce();
});

it("always lets the preview and dedicated button take or release control even when controlHolder is bot", async () => {
  const onOpen = vi.fn();
  const onTakeControl = vi.fn();
  const onRelease = vi.fn();
  await act(async () => {
    root.render(
      <ComputerPanel
        bot={bot}
        computer={{ ...computer("running"), controlHolder: "bot" }}
        computerOpen={false}
        embeddedScreenUrl="https://screen.example.test/"
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        booting={false}
        showingRecoveryHint={false}
        showComputerRecoveryHint={false}
        onRecovered={() => undefined}
        onRecoveryDismissed={() => undefined}
        onWake={vi.fn()}
        onOpen={onOpen}
        onTakeControl={onTakeControl}
        onRelease={onRelease}
      />,
    );
  });

  const hoverBtn = container.querySelector<HTMLButtonElement>(
    '[data-testid="computer-preview-control"]',
  );
  expect(hoverBtn).not.toBeNull();
  await act(async () => hoverBtn?.click());
  expect(onTakeControl).toHaveBeenCalledTimes(1);

  const dedicatedBtn = container.querySelector<HTMLButtonElement>(
    '[data-testid="computer-preview-take-control-button"]',
  );
  expect(dedicatedBtn?.textContent).toContain("Take control");
  await act(async () => dedicatedBtn?.click());
  expect(onTakeControl).toHaveBeenCalledTimes(2);

  await act(async () => {
    root.render(
      <ComputerPanel
        bot={bot}
        computer={{ ...computer("running"), controlHolder: "user" }}
        computerOpen={false}
        hasControl
        embeddedScreenUrl="https://screen.example.test/"
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        booting={false}
        showingRecoveryHint={false}
        showComputerRecoveryHint={false}
        onRecovered={() => undefined}
        onRecoveryDismissed={() => undefined}
        onWake={vi.fn()}
        onOpen={onOpen}
        onTakeControl={onTakeControl}
        onRelease={onRelease}
      />,
    );
  });

  expect(
    container.querySelector('[data-testid="computer-preview-take-control-button"]'),
  ).toBeNull();
  const releaseBtn = container.querySelector<HTMLButtonElement>(
    '[data-testid="computer-preview-release-button"]',
  );
  expect(releaseBtn?.textContent).toContain("Release control");
  await act(async () => releaseBtn?.click());
  expect(onRelease).toHaveBeenCalledOnce();
});
