// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ComputerVpnController } from "../../pages/shell/use-computer-vpn";
import { BotNetworkCard } from "./BotNetworkCard";

it("renders Dismiss and Dismiss all buttons for privacy warnings in BotNetworkCard", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const dismissOpsecWarning = vi.fn();
  const dismissAllOpsecWarnings = vi.fn();
  const vpn: ComputerVpnController = {
    overview: {
      supported: true,
      killSwitchAvailable: true,
      hostIp: "198.51.100.1",
      hostCountry: "US",
      profiles: [
        {
          id: "de-1",
          name: "de-1",
          countryCode: "DE",
          countryName: "Germany",
          serverLabel: "Berlin",
          up: true,
          handshakeAgeSec: 5,
          shared: false,
        },
      ],
      bots: {
        "bot-a": {
          botId: "bot-a",
          computerId: "comp-a",
          computerMode: "dedicated",
          vpnProfile: "de-1",
          vpnLocked: false,
          state: "vpn",
          exitIp: "203.0.113.9",
          exitCountry: "DE",
        },
      },
    },
    pendingBotId: null,
    refreshVpn: vi.fn(async () => undefined),
    setBotVpn: vi.fn(async () => null),
    dismissOpsecWarning,
    dismissAllOpsecWarnings,
    opsec: [
      {
        id: "shared-ip:ip:203.0.113.9:bot-a,bot-b",
        kind: "shared-ip",
        tone: "warning",
        botIds: ["bot-a", "bot-b"],
        message: "Warning: These two bots are sharing the same IP address: A and B.",
      },
      {
        id: "wrong-country:bot-a:US",
        kind: "wrong-country",
        tone: "warning",
        botIds: ["bot-a"],
        message: "A's VPN is labelled Germany but comes out in United States.",
      },
    ],
  };

  try {
    await act(async () => {
      root.render(<BotNetworkCard botId="bot-a" vpn={vpn} />);
    });
    expect(container.textContent).toContain("sharing the same IP address: A and B");
    const dismissBtns = container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="opsec-dismiss-button"]',
    );
    expect(dismissBtns).toHaveLength(2);
    await act(async () => {
      dismissBtns[0]?.click();
    });
    expect(dismissOpsecWarning).toHaveBeenCalledWith("shared-ip:ip:203.0.113.9:bot-a,bot-b");

    const dismissAllBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="network-card-dismiss-all-warnings"]',
    );
    expect(dismissAllBtn?.textContent).toBe("Dismiss all");
    await act(async () => {
      dismissAllBtn?.click();
    });
    expect(dismissAllOpsecWarnings).toHaveBeenCalledWith([
      "shared-ip:ip:203.0.113.9:bot-a,bot-b",
      "wrong-country:bot-a:US",
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("shows compact IP/country, latency, and clickable Kill Switch icon without verbose rows", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const setBotVpn = vi.fn(async () => null);
  const vpn: ComputerVpnController = {
    overview: {
      supported: true,
      killSwitchAvailable: true,
      hostIp: "198.51.100.1",
      hostCountry: "US",
      profiles: [
        {
          id: "sg-109",
          name: "sg-109",
          countryCode: "SG",
          countryName: "Singapore",
          serverLabel: "SG#109",
          up: true,
          handshakeAgeSec: 12,
          latencyMs: 18,
          shared: false,
        },
      ],
      bots: {
        "bot-a": {
          botId: "bot-a",
          computerId: "comp-a",
          computerMode: "dedicated",
          vpnProfile: "sg-109",
          vpnLocked: true,
          fallbackProfiles: ["sg-109"],
          autoFallback: true,
          state: "vpn",
          exitIp: "159.26.115.11",
          exitCountry: "SG",
        },
      },
    },
    pendingBotId: null,
    refreshVpn: vi.fn(async () => undefined),
    setBotVpn,
  };

  try {
    await act(async () => {
      root.render(<BotNetworkCard botId="bot-a" vpn={vpn} />);
    });
    expect(container.textContent).toContain("Singapore");
    expect(container.querySelector('[data-testid="bot-network-ip"]')?.textContent).toBe(
      "159.26.115.11",
    );
    expect(container.textContent).toContain("18ms");
    expect(container.textContent).not.toContain("On: never online without the VPN");

    const killSwitchBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Kill Switch on: never online without the VPN"]',
    );
    expect(killSwitchBtn).not.toBeNull();
    await act(async () => {
      killSwitchBtn?.click();
    });
    expect(setBotVpn).toHaveBeenCalledWith({
      botId: "bot-a",
      profile: "sg-109",
      locked: false,
      fallbackProfiles: ["sg-109"],
      autoFallback: true,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
