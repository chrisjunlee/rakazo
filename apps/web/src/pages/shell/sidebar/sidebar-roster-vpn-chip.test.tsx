// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { ComputerVpnOverview, Space, SpaceBot } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerVpnController } from "../use-computer-vpn";
import { SidebarRoster } from "./sidebar-roster";
import { sidebarGroupsForSpaces } from "./space-sidebar";

function bot(id: string, name: string, pinned = false): SpaceBot {
  return {
    id,
    spaceId: "space-1",
    name,
    title: "",
    color: "#F97316",
    notifyOnFinish: false,
    pinned,
    sectionId: null,
    unread: false,
    parentBotId: null,
    preview: "hello",
    status: "idle",
    runErrorId: null,
    updatedAt: "2026-12-24T10:00:00.000Z",
    conversationMode: "shared",
  };
}

function overview(botId: string): ComputerVpnOverview {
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
      [botId]: {
        botId,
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

function vpnFor(botId: string, withWarning = false): ComputerVpnController {
  return {
    overview: overview(botId),
    pendingBotId: null,
    refreshVpn: vi.fn(async () => undefined),
    setBotVpn: vi.fn(async () => null),
    opsec: withWarning
      ? [
          {
            id: "warn-1",
            kind: "shared-ip",
            tone: "warning",
            botIds: [botId],
            message: "Shares an exit address",
          },
        ]
      : [],
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  i18n.load("en", {});
  i18n.activate("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function renderRoster({
  name,
  density = "comfortable",
  mini = false,
  pinned = false,
  withWarning = false,
}: {
  name: string;
  density?: "comfortable" | "compact" | "minimal";
  mini?: boolean;
  pinned?: boolean;
  withWarning?: boolean;
}) {
  const chat = bot("bot-ph", name, pinned);
  const groups = sidebarGroupsForSpaces<SpaceBot, Space["groups"][number]>(
    [
      {
        id: "space-1",
        name: "Personal",
        bots: [chat],
        groups: [],
        botSections: [],
      },
    ],
    "",
  );
  act(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarRoster
          inbox={{ options: [], selected: undefined, labels: new Map(), spaces: [] }}
          setFilter={() => undefined}
          sidebarGroups={groups}
          collapsedSidebarSections={new Set()}
          bootstrapMe={null}
          botSections={[]}
          spaces={[]}
          rosterDropKey={null}
          setRosterDropKey={() => undefined}
          rosterDropAction={() => null}
          applyRosterDrop={() => undefined}
          openSpaceChat={() => undefined}
          openSpaceSettings={() => undefined}
          setRenameSectionTarget={() => undefined}
          setDeleteSectionTarget={() => undefined}
          toggleSidebarSection={() => undefined}
          inGroup={false}
          active={undefined}
          activeGroup={undefined}
          botsSidebarDensity={density}
          dismissedRunErrorIds={new Set()}
          displayedRunError={null}
          draggedBotId={null}
          setDraggedBotId={() => undefined}
          chatMenu={{ menu: null, setMenu: () => undefined, content: null, has: () => false }}
          reorderRosterBot={() => undefined}
          activeSnapshot={null}
          mini={mini}
          vpn={vpnFor(chat.id, withWarning)}
        />
      </I18nProvider>,
    );
  });
}

function vpnButton(name: string): HTMLButtonElement {
  const button = host.querySelector(`button[aria-label="VPN for ${name}"]`);
  if (!(button instanceof HTMLButtonElement)) throw new Error(`missing VPN chip for ${name}`);
  return button;
}

function rowButton(name: string): HTMLButtonElement {
  const button = [...host.querySelectorAll("button")].find(
    (candidate) =>
      candidate.getAttribute("aria-label") !== `VPN for ${name}` &&
      candidate.textContent?.includes(name),
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`missing roster row for ${name}`);
  return button;
}

describe("sidebar roster VPN chip", () => {
  it("renders the chip popover trigger, flag label, and privacy warning on default rows", () => {
    renderRoster({ name: "Manila", withWarning: true });
    const chip = vpnButton("Manila");
    expect(chip.closest("[data-slot='popover-trigger']")).toBeTruthy();
    expect(host.querySelector("[data-testid='roster-opsec-warning']")).toBeTruthy();
    expect(chip.querySelector("[role='img']")?.getAttribute("aria-label")).toContain("PH");
    expect(rowButton("Manila")).toBeTruthy();
  });

  it("renders the VPN chip and row in compact and minimal densities", () => {
    renderRoster({ name: "Manila", density: "compact" });
    expect(vpnButton("Manila").querySelector("[role='img']")?.getAttribute("aria-label")).toContain(
      "PH",
    );
    expect(rowButton("Manila")).toBeTruthy();

    renderRoster({ name: "Manila", density: "minimal" });
    expect(vpnButton("Manila").querySelector("[role='img']")?.getAttribute("aria-label")).toContain(
      "PH",
    );
    expect(rowButton("Manila")).toBeTruthy();
  });

  it("renders the VPN chip in mini and pinned tile rows", () => {
    renderRoster({ name: "Manila", mini: true });
    expect(vpnButton("Manila").closest("[data-slot='popover-trigger']")).toBeTruthy();

    renderRoster({ name: "Manila", pinned: true });
    expect(vpnButton("Manila").closest("[data-slot='popover-trigger']")).toBeTruthy();
  });
});
