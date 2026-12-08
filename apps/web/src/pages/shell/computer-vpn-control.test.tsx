// @vitest-environment jsdom

import type { ComputerVpnOverview } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: React.ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Checkbox: ({
    checked,
    onCheckedChange,
    ...props
  }: Omit<React.ComponentProps<"input">, "onChange"> & {
    onCheckedChange?: (checked: boolean) => void;
  }) => (
    <input
      type="checkbox"
      checked={Boolean(checked)}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
      {...props}
    />
  ),
  cn: (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" "),
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  Disclosure: ({
    summary,
    children,
  }: {
    summary: ReactNode;
    children: ReactNode;
    contentClassName?: string;
  }) => (
    <div>
      <div>{summary}</div>
      <div>{children}</div>
    </div>
  ),
  Field: ({ children }: { children: ReactNode; orientation?: string }) => <div>{children}</div>,
  FieldLabel: ({ children, htmlFor }: React.ComponentProps<"label">) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  OptionSelect: ({
    value,
    options,
    onValueChange,
    ...props
  }: {
    value: string;
    options: Array<{ value: string; label: string }>;
    onValueChange?: (next: string) => void;
    disabled?: boolean;
    "aria-label"?: string;
  }) => (
    <select
      aria-label={props["aria-label"]}
      disabled={props.disabled}
      value={value}
      onChange={(event) => onValueChange?.(event.target.value)}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  ),
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ render }: { render: ReactNode }) => <div>{render}</div>,
  Switch: ({
    onCheckedChange: _onCheckedChange,
    ...props
  }: React.ComponentProps<"input"> & { onCheckedChange?: (checked: boolean) => void }) => (
    <input type="checkbox" onChange={() => undefined} {...props} />
  ),
}));

import {
  BotVpnAlertBar,
  ComputerVpnFlagChip,
  ComputerVpnPopover,
  resolveBotVpnDisplay,
} from "./computer-vpn-control";
import type { ComputerVpnController } from "./use-computer-vpn";

function makeOverview(state: "vpn" | "blocked" | "fallback"): ComputerVpnOverview {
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
      {
        id: "wg-jp-412",
        name: "wg-JP-412",
        countryCode: "JP",
        countryName: "Japan",
        serverLabel: "JP#412",
        up: true,
        handshakeAgeSec: 10,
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
        exitIp: null,
        exitCountry: null,
      },
    },
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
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

describe("BotVpnAlertBar", () => {
  it("shows no alert when the bot VPN is healthy", () => {
    const vpn: ComputerVpnController = {
      overview: makeOverview("vpn"),
      pendingBotId: null,
      refreshVpn: vi.fn(async () => undefined),
      setBotVpn: vi.fn(async () => null),
      openVpnSettings: vi.fn(),
    };
    act(() => {
      root.render(<BotVpnAlertBar botId="bot-br" botName="BrazilFriend" vpn={vpn} />);
    });
    expect(container.querySelector('[data-testid="bot-vpn-alert"]')).toBeNull();
  });

  it("shows the outage alert, marks the active profile as No internet, and switches VPN when picked", async () => {
    const setBotVpn = vi.fn(async () => null);
    const openVpnSettings = vi.fn();
    const vpn: ComputerVpnController = {
      overview: makeOverview("blocked"),
      pendingBotId: null,
      refreshVpn: vi.fn(async () => undefined),
      setBotVpn,
      openVpnSettings,
    };

    act(() => {
      root.render(<BotVpnAlertBar botId="bot-br" botName="BrazilFriend" vpn={vpn} />);
    });

    const alert = container.querySelector('[data-testid="bot-vpn-alert"]');
    expect(alert?.textContent).toContain("VPN stopped working (Brazil (BR#11)).");
    expect(container.textContent).toContain("No internet");

    const jpOption = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Japan"),
    );
    expect(jpOption).toBeTruthy();
    await act(async () => {
      jpOption?.click();
    });
    expect(setBotVpn).toHaveBeenCalledWith({
      botId: "bot-br",
      profile: "wg-jp-412",
      locked: true,
      switchToDedicated: undefined,
    });

    const settingsBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "VPN settings",
    );
    act(() => {
      settingsBtn?.click();
    });
    expect(openVpnSettings).toHaveBeenCalledOnce();

    const dismissBtn = container.querySelector('button[aria-label="Dismiss VPN alert"]');
    act(() => {
      (dismissBtn as HTMLButtonElement | null)?.click();
    });
    expect(container.querySelector('[data-testid="bot-vpn-alert"]')).toBeNull();
  });

  it("renders the permission-to-switch banner when a pending fallback prompt exists", async () => {
    const resolveSwitchPrompt = vi.fn(async () => null);
    const overview = makeOverview("blocked");
    overview.pendingPrompts = [
      {
        id: "prompt-1",
        computerId: "comp-br",
        botId: "bot-br",
        failedProfile: "wg-br-11",
        suggestedProfile: "wg-jp-412",
        isConfiguredFallback: true,
        failureReason: "unreachable",
        createdAt: "2026-12-05T00:00:00.000Z",
      },
    ];
    const vpn: ComputerVpnController = {
      overview,
      pendingBotId: null,
      refreshVpn: vi.fn(async () => undefined),
      setBotVpn: vi.fn(async () => null),
      resolveSwitchPrompt,
    };

    act(() => {
      root.render(<BotVpnAlertBar botId="bot-br" botName="BrazilFriend" vpn={vpn} />);
    });

    const prompt = container.querySelector('[data-testid="vpn-switch-prompt"]');
    expect(prompt?.textContent).toContain("BrazilFriend's VPN (Brazil (BR#11)) stopped working.");
    expect(prompt?.textContent).toContain("Allow switching to fallback Japan (JP#412)?");

    const autoCheckbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    act(() => {
      autoCheckbox?.click();
    });

    const switchBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Switch to Japan (JP#412)"),
    );
    await act(async () => {
      switchBtn?.click();
    });
    expect(resolveSwitchPrompt).toHaveBeenCalledWith({
      promptId: "prompt-1",
      action: "switch",
      targetProfile: "wg-jp-412",
      enableAutoFallback: true,
    });

    const declineBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Keep blocked",
    );
    await act(async () => {
      declineBtn?.click();
    });
    expect(resolveSwitchPrompt).toHaveBeenCalledWith({
      promptId: "prompt-1",
      action: "decline",
    });
  });
});

describe("VPN status accuracy", () => {
  it("never reports VPN ON or VPN READY when the assigned profile is down or blocked", () => {
    const overview = makeOverview("blocked");
    overview.profiles[0] = { ...overview.profiles[0]!, up: false };
    overview.bots["bot-br-stale"] = {
      botId: "bot-br-stale",
      computerId: "comp-br-stale",
      computerMode: "dedicated",
      vpnProfile: "wg-br-11",
      vpnLocked: true,
      state: "vpn",
      exitIp: "203.0.113.10",
      exitCountry: "BR",
    };
    overview.bots["bot-br-asleep"] = {
      botId: "bot-br-asleep",
      computerId: "comp-br-asleep",
      computerMode: "dedicated",
      vpnProfile: "wg-br-11",
      vpnLocked: false,
      state: "stopped",
      exitIp: null,
      exitCountry: null,
    };

    expect(resolveBotVpnDisplay(overview.bots["bot-br-stale"], overview)?.state).toBe("blocked");

    act(() => {
      root.render(
        <div>
          <ComputerVpnFlagChip botVpn={overview.bots["bot-br-stale"]} overview={overview} />
          <ComputerVpnFlagChip
            botVpn={overview.bots["bot-br-asleep"]}
            overview={overview}
            iconsOnly
          />
        </div>,
      );
    });

    expect(container.textContent).toContain("VPN BLOCKED");
    expect(container.textContent).not.toContain("VPN ON");
    expect(container.querySelector('[aria-label="VPN DOWN, BR"]')).toBeTruthy();
  });

  it("shows Brazil as No internet in another bot's popover when Brazil is blocked despite up=true", () => {
    const overview = makeOverview("blocked");
    overview.bots["bot-jp"] = {
      botId: "bot-jp",
      computerId: "comp-jp",
      computerMode: "dedicated",
      vpnProfile: "wg-jp-412",
      vpnLocked: true,
      state: "vpn",
      exitIp: "203.0.113.50",
      exitCountry: "JP",
    };
    const vpn: ComputerVpnController = {
      overview,
      pendingBotId: null,
      refreshVpn: vi.fn(async () => undefined),
      setBotVpn: vi.fn(async () => null),
    };

    act(() => {
      root.render(
        <ComputerVpnPopover
          botId="bot-jp"
          botName="JapanBot"
          vpn={vpn}
          trigger={<button type="button">Open VPN</button>}
        />,
      );
    });

    const brazilButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Brazil"),
    );
    expect(brazilButton?.textContent).toContain("No internet");
    expect(brazilButton?.textContent).not.toContain("Tunnel ready");

    const japanButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Japan"),
    );
    expect(japanButton?.textContent).toContain("Tunnel ready");
  });

  it("shows no VPN alert or VPN BLOCKED state for a bot without a VPN profile", () => {
    const overview = makeOverview("blocked");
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
    const vpn: ComputerVpnController = {
      overview,
      pendingBotId: null,
      refreshVpn: vi.fn(async () => undefined),
      setBotVpn: vi.fn(async () => null),
    };

    expect(resolveBotVpnDisplay(overview.bots["bot-direct"], overview)?.state).toBe("direct");

    act(() => {
      root.render(
        <div>
          <BotVpnAlertBar botId="bot-direct" botName="DirectBot" vpn={vpn} />
          <ComputerVpnFlagChip botVpn={overview.bots["bot-direct"]} overview={overview} />
        </div>,
      );
    });

    expect(container.querySelector('[data-testid="bot-vpn-alert"]')).toBeNull();
    expect(container.textContent).toContain("VPN OFF");
    expect(container.textContent).not.toContain("VPN BLOCKED");
  });

  it("renders Dismiss and Dismiss all buttons for privacy warnings in the VPN popover", () => {
    const overview = makeOverview("vpn");
    const dismissOpsecWarning = vi.fn();
    const dismissAllOpsecWarnings = vi.fn();
    const vpn: ComputerVpnController = {
      overview,
      pendingBotId: null,
      refreshVpn: vi.fn(async () => undefined),
      setBotVpn: vi.fn(async () => null),
      dismissOpsecWarning,
      dismissAllOpsecWarnings,
      opsec: [
        {
          id: "shared-ip:ip:203.0.113.9:bot-br,bot-other",
          kind: "shared-ip",
          tone: "warning",
          botIds: ["bot-br", "bot-other"],
          message:
            "Warning: These two bots are sharing the same IP address: BrazilFriend and Other.",
        },
        {
          id: "wrong-country:bot-br:US",
          kind: "wrong-country",
          tone: "warning",
          botIds: ["bot-br"],
          message: "BrazilFriend's VPN is labelled Brazil but comes out in United States.",
        },
      ],
    };

    act(() => {
      root.render(
        <ComputerVpnPopover
          botId="bot-br"
          botName="BrazilFriend"
          vpn={vpn}
          trigger={<button type="button">Open VPN</button>}
        />,
      );
    });

    expect(container.textContent).toContain("sharing the same IP address: BrazilFriend and Other");
    const dismissBtns = container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="opsec-dismiss-button"]',
    );
    expect(dismissBtns).toHaveLength(2);
    expect(dismissBtns[0]?.textContent).toBe("Dismiss");
    act(() => {
      dismissBtns[0]?.click();
    });
    expect(dismissOpsecWarning).toHaveBeenCalledWith("shared-ip:ip:203.0.113.9:bot-br,bot-other");

    const dismissAllBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="opsec-dismiss-all-button"]',
    );
    expect(dismissAllBtn?.textContent).toBe("Dismiss all");
    act(() => {
      dismissAllBtn?.click();
    });
    expect(dismissAllOpsecWarnings).toHaveBeenCalledWith([
      "shared-ip:ip:203.0.113.9:bot-br,bot-other",
      "wrong-country:bot-br:US",
    ]);
  });
});
