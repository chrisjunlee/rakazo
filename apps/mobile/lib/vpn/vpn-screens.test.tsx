// @vitest-environment jsdom

import type { ComputerVpnOverview } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VpnSettingsScreen from "../../app/(settings)/vpn";
import BotVpnScreen from "../../app/bot-vpn";

const { rpc, push, alert, invalidateVpnOverview, overviewState } = vi.hoisted(() => ({
  rpc: vi.fn(),
  push: vi.fn(),
  alert: vi.fn(),
  invalidateVpnOverview: vi.fn(async () => undefined),
  overviewState: {
    data: undefined as ComputerVpnOverview | undefined,
    isLoading: false,
    isError: false,
    isRefetching: false,
    refetch: vi.fn(),
  },
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ push }),
  useLocalSearchParams: () => ({ botId: "bot-1", name: "Spam Killer" }),
}));

vi.mock("expo-document-picker", () => ({
  getDocumentAsync: vi.fn(async () => ({ canceled: true, assets: [] })),
}));

vi.mock("expo-file-system", () => ({
  File: class {
    text = async () => "";
  },
}));

vi.mock("@lingui/core/macro", () => ({
  ph: (values: Record<string, unknown>) => String(Object.values(values)[0] ?? ""),
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((acc, part, idx) => acc + part + (values[idx] ?? ""), ""),
  }),
}));

vi.mock("../../lib/api/api", () => ({ rpc }));
vi.mock("../../lib/api/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
}));
vi.mock("../../lib/vpn/use-vpn", () => ({
  useVpnOverview: () => overviewState,
  invalidateVpnOverview,
}));
vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/native/native", () => ({
  native: new Proxy({}, { get: (_, key) => String(key) }),
  useMobileTokens: () => new Proxy({}, { get: (_, key) => String(key) }),
  useThemedStyles: (factory: () => unknown) => factory(),
}));
vi.mock("../../components/ui/row-accessories", () => ({
  Checkmark: () => createElement("span", { "data-check": true }, "✓"),
}));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress?: () => void;
  }) =>
    createElement(
      "button",
      { type: "button", disabled, "aria-label": label, onClick: onPress },
      label,
    ),
}));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ label, children }: { label?: string; children?: ReactNode }) =>
    createElement("section", {}, label ? createElement("h2", {}, label) : null, children),
  SettingsRow: ({
    title,
    detail,
    value,
    trailing,
    onPress,
  }: {
    title: string;
    detail?: string;
    value?: string;
    trailing?: ReactNode;
    onPress?: () => void;
  }) =>
    onPress
      ? createElement(
          "button",
          { type: "button", "aria-label": title, onClick: onPress },
          title,
          detail ?? "",
          value ?? "",
          trailing,
        )
      : createElement("div", {}, title, detail ?? "", value ?? "", trailing),
  SettingsSwitch: ({
    label,
    value,
    disabled,
    onChange,
  }: {
    label: string;
    value: boolean;
    disabled?: boolean;
    onChange: (next: boolean) => void;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        role: "switch",
        disabled,
        "aria-label": label,
        "aria-checked": String(value),
        onClick: () => onChange(!value),
      },
      label,
    ),
}));
vi.mock("react-native", () => ({
  ActivityIndicator: () => createElement("span", {}, "Loading"),
  Alert: { alert },
  RefreshControl: () => null,
  ScrollView: ({ children }: { children?: ReactNode }) => createElement("div", {}, children),
  StyleSheet: { create: (styles: unknown) => styles },
  Text: ({ children }: { children?: ReactNode }) => createElement("span", {}, children),
  View: ({ children }: { children?: ReactNode }) => createElement("div", {}, children),
}));

const sampleOverview: ComputerVpnOverview = {
  supported: true,
  killSwitchAvailable: true,
  hostIp: "203.0.113.10",
  hostCountry: "us",
  profiles: [
    {
      id: "us-nyc-01",
      name: "us-nyc",
      countryCode: "us",
      countryName: "United States",
      serverLabel: "NYC",
      up: true,
      handshakeAgeSec: 8,
      shared: false,
      latencyMs: 35,
      exitIp: "198.51.100.2",
    },
    {
      id: "jp-tyo-01",
      name: "jp-tyo",
      countryCode: "jp",
      countryName: "Japan",
      serverLabel: "TYO",
      up: true,
      handshakeAgeSec: 12,
      shared: true,
      latencyMs: 65,
    },
  ],
  bots: {
    "bot-1": {
      botId: "bot-1",
      computerId: "comp-1",
      computerMode: "dedicated",
      vpnProfile: "us-nyc-01",
      vpnLocked: false,
      state: "vpn",
      exitIp: "198.51.100.2",
      exitCountry: "us",
    },
  },
  pendingPrompts: [
    {
      id: "prompt-1",
      computerId: "comp-1",
      botId: "bot-1",
      failedProfile: "us-nyc-01",
      suggestedProfile: "jp-tyo-01",
      isConfiguredFallback: true,
      failureReason: "Timeout",
      createdAt: "2026-12-23T00:00:00.000Z",
    },
  ],
};

describe("VPN mobile screens", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    rpc.mockReset();
    push.mockClear();
    alert.mockClear();
    invalidateVpnOverview.mockClear();
    overviewState.data = sampleOverview;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("tests a profile and resolves a pending switch prompt in VpnSettingsScreen", async () => {
    rpc.mockResolvedValueOnce({
      profile: sampleOverview.profiles[0],
      outcome: "connected",
      exitIp: "198.51.100.2",
      exitCountry: "us",
      latencyMs: 35,
    });
    rpc.mockResolvedValueOnce(sampleOverview);

    act(() => root.render(createElement(VpnSettingsScreen)));
    expect(container.textContent).toContain("us-nyc");
    expect(container.textContent).toContain("203.0.113.10");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Test"]')!.click();
    });
    expect(rpc).toHaveBeenCalledWith("computer/testVpnProfile", { id: "us-nyc-01" });
    expect(container.textContent).toContain("Connected (198.51.100.2 · US · 35ms)");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Switch"]')!.click();
    });
    expect(rpc).toHaveBeenCalledWith("computer/resolveVpnSwitchPrompt", {
      promptId: "prompt-1",
      action: "switch",
    });
  });

  it("switches profile, toggles kill switch, and rotates VPN in BotVpnScreen", async () => {
    rpc.mockResolvedValue({});
    act(() => root.render(createElement(BotVpnScreen)));
    expect(container.textContent).toContain("198.51.100.2");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="jp-tyo"]')!.click();
    });
    expect(rpc).toHaveBeenCalledWith(
      "computer/setVpn",
      expect.objectContaining({ botId: "bot-1", profile: "jp-tyo-01", locked: false }),
    );

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Kill switch"]')!.click();
    });
    expect(rpc).toHaveBeenCalledWith(
      "computer/setVpn",
      expect.objectContaining({ botId: "bot-1", profile: "us-nyc-01", locked: true }),
    );

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Rotate VPN"]')!.click();
    });
    expect(rpc).toHaveBeenCalledWith("computer/rotateVpn", { botId: "bot-1", reason: "manual" });
  });
});
