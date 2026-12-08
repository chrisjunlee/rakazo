// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ComputerVpnController } from "../../pages/shell/use-computer-vpn";
import { VpnSettingsPanel } from "./VpnSettingsPanel";

async function renderPanel(vpn: ComputerVpnController) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <VpnSettingsPanel vpn={vpn} botNames={new Map()} />
      </QueryClientProvider>,
    );
  });
  return {
    container,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("renders the guided setup and triggers one-click install when dependencies are missing", async () => {
  const setupVpn = vi.fn(async () => undefined);
  const { container, cleanup } = await renderPanel({
    overview: {
      supported: false,
      killSwitchAvailable: false,
      hostIp: null,
      hostCountry: null,
      profiles: [],
      bots: {},
      setup: {
        dockerComputers: true,
        supervisorReachable: true,
        restrictedEgress: false,
        dnsConfigured: false,
        vpnManagerRunning: false,
        canAutoInstall: true,
        canManageSetup: true,
        reason: null,
      },
    },
    pendingBotId: null,
    refreshVpn: vi.fn(async () => undefined),
    setBotVpn: vi.fn(async () => null),
    setupVpn,
  });
  try {
    const installButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="vpn-setup-install"]',
    );
    expect(installButton).not.toBeNull();
    await act(async () => installButton?.click());
    expect(setupVpn).toHaveBeenCalledTimes(1);
  } finally {
    await cleanup();
  }
});

it("shows a retry state when VPN status could not be loaded", async () => {
  const refreshVpn = vi.fn(async () => undefined);
  const { container, cleanup } = await renderPanel({
    overview: null,
    pendingBotId: null,
    loadError: "Connection refused",
    refreshVpn,
    setBotVpn: vi.fn(async () => null),
  });
  try {
    expect(container.querySelector('[data-testid="vpn-settings-error"]')?.textContent).toContain(
      "Connection refused",
    );
    const retry = container.querySelector<HTMLButtonElement>("button");
    await act(async () => retry?.click());
    expect(refreshVpn).toHaveBeenCalledTimes(1);
  } finally {
    await cleanup();
  }
});

it("lets users dismiss individual or all non-leak privacy warnings in Settings › VPN", async () => {
  const dismissOpsecWarning = vi.fn();
  const dismissAllOpsecWarnings = vi.fn();
  const { container, cleanup } = await renderPanel({
    overview: {
      supported: true,
      killSwitchAvailable: true,
      hostIp: "198.51.100.1",
      hostCountry: "US",
      profiles: [],
      bots: {},
    },
    pendingBotId: null,
    refreshVpn: vi.fn(async () => undefined),
    setBotVpn: vi.fn(async () => null),
    dismissOpsecWarning,
    dismissAllOpsecWarnings,
    opsec: [
      {
        id: "shared-ip:ip:203.0.113.9:a,b",
        kind: "shared-ip",
        tone: "warning",
        botIds: ["a", "b"],
        message: "Warning: These two bots are sharing the same IP address: A and B.",
      },
      {
        id: "no-vpn:d",
        kind: "no-vpn",
        tone: "warning",
        botIds: ["d"],
        message: "D has no VPN: sites see the server's own IP.",
      },
      {
        id: "leak:c",
        kind: "leak",
        tone: "error",
        botIds: ["c"],
        message:
          "C's VPN is down, so it is online from the server's own IP. Lock it to its VPN to stop this.",
      },
    ],
  });
  try {
    const warningsBox = container.querySelector('[data-testid="vpn-opsec-warnings"]');
    expect(warningsBox?.textContent).toContain("sharing the same IP address: A and B");
    const dismissButtons = container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="opsec-dismiss-button"]',
    );
    expect(dismissButtons).toHaveLength(2);
    await act(async () => dismissButtons[0]?.click());
    expect(dismissOpsecWarning).toHaveBeenCalledWith("shared-ip:ip:203.0.113.9:a,b");

    const dismissAllButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="vpn-dismiss-all-warnings"]',
    );
    expect(dismissAllButton?.textContent).toBe("Dismiss all");
    await act(async () => dismissAllButton?.click());
    expect(dismissAllOpsecWarnings).toHaveBeenCalledWith([
      "shared-ip:ip:203.0.113.9:a,b",
      "no-vpn:d",
    ]);
  } finally {
    await cleanup();
  }
});
