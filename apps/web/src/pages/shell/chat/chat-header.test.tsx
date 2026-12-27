// @vitest-environment jsdom

import type { BillingStatus, Bot, ComputerVpnOverview } from "@rakazo/contracts";
import { BOT_COLORS } from "@rakazo/contracts";
import type * as UiWeb from "@rakazo/ui-web";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComputerVpnController } from "../use-computer-vpn";

const billing = vi.hoisted(() => ({ status: null as Partial<BillingStatus> | null }));
const writeText = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof UiWeb>();
  const Plain = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    ...actual,
    BotAvatar: () => null,
    Input: (props: Record<string, unknown>) => <input {...props} />,
    GroupAvatar: () => null,
    Button: ({
      variant: _v,
      size: _s,
      ...props
    }: ComponentProps<"button"> & Record<string, unknown>) => <button type="button" {...props} />,
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    DialogContent: Plain,
    DialogHeader: Plain,
    DialogTitle: Plain,
  };
});
vi.mock("../../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/billing/SubscriptionGate", () => ({
  useBilling: () => ({ status: billing.status, showPlans: () => undefined }),
}));

import { ChatHeader } from "./chat-header";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  billing.status = null;
  writeText.mockClear();
  delete window.rakazoDesktop;
  vi.unstubAllGlobals();
});

function vpnOverview(): ComputerVpnOverview {
  return {
    supported: true,
    killSwitchAvailable: true,
    hostIp: "198.51.100.1",
    hostCountry: "US",
    profiles: [
      {
        id: "wg-ph-1",
        name: "wg-PH-1",
        countryCode: "PH",
        countryName: "Philippines",
        serverLabel: "PH#1",
        up: true,
        handshakeAgeSec: 12,
        shared: true,
      },
    ],
    bots: {
      "bot-1": {
        botId: "bot-1",
        computerId: "comp-1",
        computerMode: "dedicated",
        vpnProfile: "wg-ph-1",
        vpnLocked: false,
        state: "vpn",
        exitIp: null,
        exitCountry: "PH",
      },
    },
  };
}

function vpnController(): ComputerVpnController {
  return {
    overview: vpnOverview(),
    pendingBotId: null,
    refreshVpn: vi.fn(async () => undefined),
    setBotVpn: vi.fn(async () => null),
  };
}

function renderHeader({
  inGroup = false,
  vpn,
}: {
  inGroup?: boolean;
  vpn?: ComputerVpnController;
} = {}) {
  act(() =>
    root.render(
      <MemoryRouter>
        <ChatHeader
          inGroup={inGroup}
          active={
            inGroup ? undefined : ({ id: "bot-1", name: "Helper", color: BOT_COLORS[0] } as Bot)
          }
          activeGroup={undefined}
          activeSnapshot={null}
          panelOpen={false}
          onOpenNavigation={() => undefined}
          onTogglePanel={() => undefined}
          vpn={vpn}
        />
      </MemoryRouter>,
    ),
  );
}

const gift = () => container.querySelector<HTMLButtonElement>('[aria-label="Invite a friend"]');

it("places the VPN label to the right of the bot title", () => {
  renderHeader({ vpn: vpnController() });
  const title = container.querySelector("[data-testid='bot-settings-trigger']");
  const vpn = container.querySelector<HTMLButtonElement>('[aria-label="VPN settings for Helper"]');
  expect(title).toBeTruthy();
  expect(vpn).toBeTruthy();
  expect(vpn?.querySelector("[role='img']")?.getAttribute("aria-label")).toContain("PH");
  expect(title!.compareDocumentPosition(vpn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

it("omits the VPN label in a group chat", () => {
  renderHeader({ inGroup: true, vpn: vpnController() });
  expect(container.querySelector('[aria-label="VPN settings for Helper"]')).toBeNull();
});

it("clears the macOS traffic lights beside Open navigation on a narrow desktop window", () => {
  window.rakazoDesktop = { platform: "darwin" } as never;
  renderHeader();
  const spacer = container.querySelector<HTMLElement>('[aria-hidden="true"].app-drag');
  expect(spacer?.style.width).toBe("72px");

  delete window.rakazoDesktop;
  renderHeader();
  expect(container.querySelector(".app-drag")).toBeNull();
});

it("shows no gift when the account cannot invite", () => {
  billing.status = { referral: null };
  renderHeader();
  expect(gift()).toBeNull();
});

it("shows the gift only in a bot chat, as mobile does", () => {
  billing.status = { referral: { url: "https://example.test/sign-up?ref=abc", rewards: 0 } };
  renderHeader({ inGroup: true });
  expect(gift()).toBeNull();
});

it("opens the invite with both rewards and copies the link", async () => {
  billing.status = { referral: { url: "https://example.test/sign-up?ref=abc", rewards: 2 } };
  renderHeader();
  act(() => gift()!.click());
  await act(() => vi.dynamicImportSettled());
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Give a friend 2 weeks free");
  expect(dialog.textContent).toContain("They get 2 weeks free.");
  expect(dialog.textContent).toContain(
    "You get a free month when they start their trial with a new card.",
  );
  // The link is also shown, so it can be copied by hand.
  expect(dialog.querySelector<HTMLInputElement>('input[aria-label="Invite link"]')?.value).toBe(
    "https://example.test/sign-up?ref=abc",
  );
  expect(dialog.textContent).toContain("2 free months earned");
  const copy = [...dialog.querySelectorAll("button")].find(
    (button) => button.textContent === "Copy link",
  )!;
  await act(async () => copy.click());
  expect(writeText).toHaveBeenCalledWith("https://example.test/sign-up?ref=abc");
  expect(dialog.textContent).toContain("Copied");
});
