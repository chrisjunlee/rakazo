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

describe("sidebar roster VPN chip placement", () => {
  it("places the default chip on the end of the row and clears the timestamp", () => {
    renderRoster({ name: "Manila", withWarning: true });
    const chip = vpnButton("Manila");
    expect(chip.className).toContain("end-2");
    expect(chip.className).toContain("top-1/2");
    expect(chip.className).not.toContain("start-2");
    expect(chip.closest("[data-slot='popover-trigger']")).toBeTruthy();
    expect(host.querySelector("[data-testid='roster-opsec-warning']")).toBeTruthy();
    expect(chip.querySelector("[role='img']")?.getAttribute("aria-label")).toContain("PH");

    const row = rowButton("Manila");
    expect(row.className).toContain("pe-[44px]");
    expect(row.className).toContain("ps-2.5");
    expect(row.className).not.toContain("ps-[44px]");
  });

  it("reserves end padding in compact and minimal rows", () => {
    renderRoster({ name: "Manila", density: "compact" });
    expect(rowButton("Manila").className).toContain("pe-[40px]");
    expect(rowButton("Manila").className).not.toContain("ps-[40px]");

    renderRoster({ name: "Manila", density: "minimal" });
    expect(rowButton("Manila").className).toContain("pe-8");
    expect(rowButton("Manila").className).toContain("ps-2");
    expect(rowButton("Manila").className).not.toContain("ps-8");
  });

  it("keeps mini and tile chips on the bottom end corner", () => {
    renderRoster({ name: "Manila", mini: true });
    const miniChip = vpnButton("Manila");
    expect(miniChip.className).toContain("bottom-0.5");
    expect(miniChip.className).toContain("end-0.5");
    expect(miniChip.className).not.toContain("start-0.5");
    expect(miniChip.className).not.toContain("end-2");

    renderRoster({ name: "Manila", pinned: true });
    const tileChip = vpnButton("Manila");
    expect(tileChip.className).toContain("bottom-0.5");
    expect(tileChip.className).toContain("end-0.5");
    expect(tileChip.className).not.toContain("start-0.5");
  });
});
