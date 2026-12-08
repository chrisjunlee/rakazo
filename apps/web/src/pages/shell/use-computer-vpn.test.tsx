// @vitest-environment jsdom

import type { ComputerVpnOverview } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastDismiss: vi.fn(),
  playVpnSound: vi.fn(),
  primeVpnAudio: vi.fn(),
}));

vi.mock("@rakazo/ui-web", () => ({
  toast: {
    error: mocks.toastError,
    warning: mocks.toastWarning,
    dismiss: mocks.toastDismiss,
  },
}));
vi.mock("../../lib/vpn-sounds", () => ({
  playVpnSound: mocks.playVpnSound,
  primeVpnAudio: mocks.primeVpnAudio,
}));

import { vpnChanges } from "../../lib/query/space-changes";
import { useComputerVpn } from "./use-computer-vpn";

function overviewWith(state: "vpn" | "blocked" | "fallback"): ComputerVpnOverview {
  return {
    supported: true,
    killSwitchAvailable: true,
    hostIp: "198.51.100.1",
    hostCountry: "US",
    profiles: [
      {
        id: "wg-br-11",
        name: "wg-BR-11",
        countryCode: "BR",
        countryName: "Brazil",
        serverLabel: "BR#11",
        up: true,
        handshakeAgeSec: 12,
        shared: true,
      },
    ],
    bots: {
      "bot-br": {
        botId: "bot-br",
        computerId: "comp-br",
        computerMode: "dedicated",
        vpnProfile: "wg-br-11",
        vpnLocked: state !== "fallback",
        state,
        exitIp: state === "vpn" ? "188.241.177.226" : state === "fallback" ? "198.51.100.1" : null,
        exitCountry: state === "vpn" ? "BR" : state === "fallback" ? "US" : null,
      },
    },
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("useComputerVpn outage alerts", () => {
  it("alerts with a toast and Fix VPN action when a bot VPN stops working, and dismisses when it recovers", async () => {
    let current = overviewWith("vpn");
    const vpnState = vi.fn(async () => current);
    const onOpenBotVpn = vi.fn();
    const botNames = new Map([["bot-br", "BrazilFriend"]]);
    let controller: ReturnType<typeof useComputerVpn> | null = null;

    function Harness() {
      controller = useComputerVpn({
        rpc: { computer: { vpnState, setVpn: vi.fn() } } as unknown as Parameters<
          typeof useComputerVpn
        >[0]["rpc"],
        spaceId: "space-1",
        refreshBots: async () => undefined,
        openVpnSettings: vi.fn(),
        botNames,
        onOpenBotVpn,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.playVpnSound).not.toHaveBeenCalled();

    current = overviewWith("blocked");
    await act(async () => {
      await controller?.refreshVpn();
    });

    expect(mocks.playVpnSound).toHaveBeenCalledWith("error");
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    const [message, options] = mocks.toastError.mock.calls[0] as [
      string,
      { id: string; action: { label: string; onClick: () => void } },
    ];
    expect(message).toContain("BrazilFriend's VPN (Brazil (BR#11)) stopped working.");
    expect(options.id).toBe("vpn-down-bot-br");
    expect(options.action.label).toBe("Fix VPN");
    options.action.onClick();
    expect(onOpenBotVpn).toHaveBeenCalledWith("bot-br");

    // Repeated poll in the same outage does not re-toast or re-play sound.
    await act(async () => {
      await controller?.refreshVpn();
    });
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.playVpnSound).toHaveBeenCalledTimes(1);

    // Recovering dismisses the outage toast.
    current = overviewWith("vpn");
    await act(async () => {
      await controller?.refreshVpn();
    });
    expect(mocks.toastDismiss).toHaveBeenCalledWith("vpn-down-bot-br");
  });

  it("alerts with a warning toast when a bot falls back to direct connection", async () => {
    const vpnState = vi.fn(async () => overviewWith("fallback"));
    const botNames = new Map([["bot-br", "BrazilFriend"]]);

    function Harness() {
      useComputerVpn({
        rpc: { computer: { vpnState, setVpn: vi.fn() } } as unknown as Parameters<
          typeof useComputerVpn
        >[0]["rpc"],
        spaceId: "space-1",
        refreshBots: async () => undefined,
        botNames,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    expect(mocks.toastWarning.mock.calls[0]?.[0]).toContain("fell back to direct connection");
    // Initial poll on mount does not play a transition sound.
    expect(mocks.playVpnSound).not.toHaveBeenCalled();
  });

  it("never alerts for a bot without a VPN even if its runtime state reports blocked or fallback", async () => {
    const overview = overviewWith("blocked");
    overview.bots["bot-direct"] = {
      botId: "bot-direct",
      computerId: "comp-team",
      computerMode: "team",
      vpnProfile: null,
      vpnLocked: false,
      state: "blocked",
      exitIp: null,
      exitCountry: null,
    };
    const vpnState = vi.fn(async () => overview);
    const botNames = new Map([
      ["bot-br", "BrazilFriend"],
      ["bot-direct", "DirectBot"],
    ]);

    function Harness() {
      useComputerVpn({
        rpc: { computer: { vpnState, setVpn: vi.fn() } } as unknown as Parameters<
          typeof useComputerVpn
        >[0]["rpc"],
        spaceId: "space-1",
        refreshBots: async () => undefined,
        botNames,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError.mock.calls[0]?.[0]).toContain("BrazilFriend");
    expect(mocks.toastError.mock.calls[0]?.[0]).not.toContain("DirectBot");
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it("refreshes reactively on server vpn change signals and resolves fallback switch prompts", async () => {
    const vpnState = vi.fn(async () => overviewWith("vpn"));
    const switchedOverview = overviewWith("vpn");
    const resolveVpnSwitchPrompt = vi.fn(async () => switchedOverview);
    let controller: ReturnType<typeof useComputerVpn> | null = null;

    function Harness() {
      controller = useComputerVpn({
        rpc: {
          computer: { vpnState, setVpn: vi.fn(), resolveVpnSwitchPrompt },
        } as unknown as Parameters<typeof useComputerVpn>[0]["rpc"],
        spaceId: "space-1",
        refreshBots: async () => undefined,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });
    expect(vpnState).toHaveBeenCalledTimes(1);

    await act(async () => {
      vpnChanges.dispatchEvent(new Event("change"));
    });
    expect(vpnState).toHaveBeenCalledTimes(2);

    await act(async () => {
      await controller?.resolveSwitchPrompt?.({
        promptId: "prompt-1",
        action: "switch",
        targetProfile: "wg-br-11",
      });
    });
    expect(resolveVpnSwitchPrompt).toHaveBeenCalledWith({
      promptId: "prompt-1",
      action: "switch",
      targetProfile: "wg-br-11",
    });
    expect(mocks.playVpnSound).toHaveBeenCalledWith("vpn-on");
  });

  it("dismisses individual and all non-leak privacy warnings and persists across reloads", async () => {
    const overview = overviewWith("vpn");
    overview.bots["bot-de"] = {
      botId: "bot-de",
      computerId: "comp-de",
      computerMode: "dedicated",
      vpnProfile: "wg-br-11",
      vpnLocked: false,
      state: "vpn",
      exitIp: "188.241.177.226",
      exitCountry: "US",
    };
    overview.bots["bot-direct"] = {
      botId: "bot-direct",
      computerId: "comp-direct",
      computerMode: "dedicated",
      vpnProfile: null,
      vpnLocked: false,
      state: "direct",
      exitIp: null,
      exitCountry: "US",
    };
    const vpnState = vi.fn(async () => overview);
    const botNames = new Map([
      ["bot-br", "BrazilFriend"],
      ["bot-de", "GermanyFriend"],
      ["bot-direct", "DirectFriend"],
    ]);
    const ref: { current: ReturnType<typeof useComputerVpn> | null } = { current: null };

    function Harness() {
      ref.current = useComputerVpn({
        rpc: { computer: { vpnState, setVpn: vi.fn() } } as unknown as Parameters<
          typeof useComputerVpn
        >[0]["rpc"],
        spaceId: "space-1",
        refreshBots: async () => undefined,
        botNames,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(ref.current?.opsec?.length).toBeGreaterThanOrEqual(3);
    const shared = ref.current?.opsec?.find((w) => w.kind === "shared-ip");
    expect(shared).toBeDefined();

    await act(async () => {
      ref.current?.dismissOpsecWarning?.(shared!.id);
    });
    expect(ref.current?.opsec?.some((w) => w.id === shared!.id)).toBe(false);
    expect(mocks.toastDismiss).toHaveBeenCalledWith(`opsec-${shared!.id}`);

    await act(async () => {
      ref.current?.dismissAllOpsecWarnings?.();
    });
    expect(ref.current?.opsec).toEqual([]);

    // Re-mounting the hook reads localStorage and keeps warnings dismissed.
    await act(async () => {
      root.render(<Harness key="reload" />);
    });
    expect(ref.current?.opsec).toEqual([]);
  });
});

describe("useComputerVpn opsec ignore", () => {
  function sharedIpOverview(extraBots: string[] = []): ComputerVpnOverview {
    const base = overviewWith("vpn");
    base.bots["bot-2"] = {
      botId: "bot-2",
      computerId: "comp-2",
      computerMode: "dedicated",
      vpnProfile: "wg-br-11",
      vpnLocked: true,
      state: "vpn",
      exitIp: "188.241.177.226",
      exitCountry: "BR",
    };
    for (const botId of extraBots) {
      base.bots[botId] = {
        botId,
        computerId: `comp-${botId}`,
        computerMode: "dedicated",
        vpnProfile: "wg-br-11",
        vpnLocked: true,
        state: "vpn",
        exitIp: "188.241.177.226",
        exitCountry: "BR",
      };
    }
    return base;
  }

  it("ignores a shared-IP warning persistently across refreshes and remounts", async () => {
    let current = sharedIpOverview();
    const vpnState = vi.fn(async () => current);
    const rpc = { computer: { vpnState, setVpn: vi.fn() } } as unknown as Parameters<
      typeof useComputerVpn
    >[0]["rpc"];
    const botNames = new Map([
      ["bot-br", "Alpha"],
      ["bot-2", "Beta"],
      ["bot-3", "Gamma"],
    ]);
    const controller: { current: ReturnType<typeof useComputerVpn> | null } = { current: null };

    function Harness() {
      controller.current = useComputerVpn({
        rpc,
        spaceId: "space-1",
        refreshBots: async () => undefined,
        botNames,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(controller.current?.opsec).toHaveLength(1);
    const warning = controller.current!.opsec![0]!;
    expect(warning.kind).toBe("shared-ip");
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    const toastOptions = mocks.toastWarning.mock.calls[0]?.[1] as {
      cancel?: { label: string; onClick: () => void };
    };
    expect(toastOptions.cancel?.label).toBe("Dismiss");

    act(() => {
      controller.current?.dismissOpsecWarning?.(warning.id);
    });

    expect(controller.current?.opsec).toEqual([]);
    expect(mocks.toastDismiss).toHaveBeenCalledWith(`opsec-${warning.id}`);

    // Subsequent refresh still hides the ignored warning.
    await act(async () => {
      await controller.current?.refreshVpn();
    });
    expect(controller.current?.opsec).toEqual([]);

    // Remounting reads the persisted ignore list from localStorage and never re-toasts it.
    act(() => root.unmount());
    root = createRoot(container);
    mocks.toastWarning.mockClear();
    sessionStorage.clear();

    await act(async () => {
      root.render(<Harness />);
    });
    expect(controller.current?.opsec).toEqual([]);
    expect(mocks.toastWarning).not.toHaveBeenCalled();

    // If a third bot joins the same IP, the new warning ID is still surfaced.
    current = sharedIpOverview(["bot-3"]);
    await act(async () => {
      await controller.current?.refreshVpn();
    });
    expect(controller.current?.opsec).toHaveLength(1);
    expect(controller.current?.opsec?.[0]?.botIds).toEqual(["bot-br", "bot-2", "bot-3"]);
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
  });

  it("ignores the warning when the toast Ignore action is clicked", async () => {
    const vpnState = vi.fn(async () => sharedIpOverview());
    const rpc = { computer: { vpnState, setVpn: vi.fn() } } as unknown as Parameters<
      typeof useComputerVpn
    >[0]["rpc"];
    const botNames = new Map([
      ["bot-br", "Alpha"],
      ["bot-2", "Beta"],
    ]);
    const controller: { current: ReturnType<typeof useComputerVpn> | null } = { current: null };

    function Harness() {
      controller.current = useComputerVpn({
        rpc,
        spaceId: "space-1",
        refreshBots: async () => undefined,
        botNames,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    const toastOptions = mocks.toastWarning.mock.calls[0]?.[1] as {
      cancel?: { label: string; onClick: () => void };
    };
    act(() => {
      toastOptions.cancel?.onClick();
    });

    expect(controller.current?.opsec).toEqual([]);
    expect(localStorage.getItem("rakazo.opsecIgnored")).toContain("shared-ip:");
  });
});
