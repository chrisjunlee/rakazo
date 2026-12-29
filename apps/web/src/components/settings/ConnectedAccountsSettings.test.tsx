// @vitest-environment jsdom

import type { ConnectedAccountsOverview } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectedAccounts: vi.fn<() => Promise<ConnectedAccountsOverview>>(),
  beginConnection: vi.fn(),
  reconnectOrganization: vi.fn(),
  revokeConnection: vi.fn(),
  disconnectMcp: vi.fn(),
  clearSharedBrowserSessions: vi.fn(),
  connectMcpOauth: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/ui-web")>()),
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: mocks.toastInfo,
    warning: vi.fn(),
  },
}));

vi.mock("../ConfirmDialog", () => ({
  ConfirmDialog: ({
    open,
    title,
    confirmLabel,
    onConfirm,
    onCancel,
  }: {
    open: boolean;
    title: React.ReactNode;
    confirmLabel: React.ReactNode;
    onConfirm: () => void;
    onCancel: () => void;
  }) =>
    open ? (
      <div data-testid="confirm-dialog">
        <div>{title}</div>
        <button type="button" data-testid="confirm-action" onClick={onConfirm}>
          {confirmLabel}
        </button>
        <button type="button" data-testid="cancel-action" onClick={onCancel}>
          Cancel
        </button>
      </div>
    ) : null,
}));

vi.mock("../../lib/integrations/mcp-connect", () => ({
  connectMcpOauth: mocks.connectMcpOauth,
}));

vi.mock("../../lib/query/query", () => {
  const rpc = {
    connections: {
      begin: mocks.beginConnection,
      reconnectOrganization: mocks.reconnectOrganization,
      revoke: mocks.revokeConnection,
    },
    mcp: {
      oauth: {
        disconnect: mocks.disconnectMcp,
      },
    },
    computer: {
      clearSharedBrowserSessions: mocks.clearSharedBrowserSessions,
    },
  };
  return {
    useSpaceQueries: () => ({
      connections: {
        connectedAccounts: {
          queryOptions: () => ({
            queryKey: ["connections", "connectedAccounts"],
            queryFn: () => mocks.connectedAccounts(),
          }),
        },
      },
    }),
    useSave: ({
      save,
      onSaved,
      onFailed,
    }: {
      save: (input: unknown, client: typeof rpc) => Promise<unknown>;
      onSaved?: (result: unknown, input: unknown) => void;
      onFailed?: (error: unknown, input: unknown) => void;
    }) => ({
      pending: false,
      run: (input: unknown) => {
        void Promise.resolve(save(input, rpc)).then(
          (result) => onSaved?.(result, input),
          (error) => onFailed?.(error, input),
        );
      },
    }),
  };
});

import { ConnectedAccountsSettings } from "./ConnectedAccountsSettings";

const sampleOverview: ConnectedAccountsOverview = {
  connections: [
    {
      id: "conn-1",
      connectorId: "composio",
      provider: "gmail",
      displayName: "Work Gmail",
      health: "connected",
      scope: "box",
      updatedAt: "2026-05-01T11:00:00.000Z",
      organizationManaged: false,
      canReconnect: true,
      canRevoke: true,
    },
  ],
  mcpServers: [
    {
      id: "mcp-1",
      name: "Linear",
      transport: "streamable_http",
      endpoint: "https://mcp.linear.app/mcp",
      authMode: "oauth",
      health: "expiring_soon",
      healthMessage: null,
      scope: "selected_bots",
      botCount: 2,
      allBots: false,
      allSpaces: false,
      lastRefreshedAt: "2026-05-01T11:30:00.000Z",
      expiresAt: "2026-05-01T13:00:00.000Z",
      organizationManaged: false,
      canReconnect: true,
      canRevoke: true,
    },
  ],
  sharedBrowser: {
    available: true,
    computerId: "comp-1",
    computerState: "running",
    defaultBotId: "bot-1",
    domains: [{ domain: "github.com", lastUsedAt: "2026-05-01T11:45:00.000Z" }],
    canClear: true,
  },
  vault: {
    totalCount: 3,
    accountWideCount: 2,
    restrictedCount: 1,
    byKind: [
      { kind: "login", count: 2 },
      { kind: "api_key", count: 1 },
    ],
    items: [],
  },
};

async function renderSettings(onSectionChange = vi.fn()) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ConnectedAccountsSettings onSectionChange={onSectionChange} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="connected-accounts-settings"]')).not.toBeNull();
  });
  return {
    container,
    onSectionChange,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

function findButton(container: HTMLElement, text: string) {
  const match = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text),
  );
  if (!match) throw new Error(`Button not found: ${text}`);
  return match;
}

describe("ConnectedAccountsSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connectedAccounts.mockResolvedValue(sampleOverview);
    mocks.beginConnection.mockResolvedValue({ connectionId: "conn-1", authorizationUrl: null });
    mocks.revokeConnection.mockResolvedValue({ ok: true });
    mocks.disconnectMcp.mockResolvedValue({ ok: true });
    mocks.clearSharedBrowserSessions.mockResolvedValue({ ok: true, cleared: true });
    mocks.connectMcpOauth.mockResolvedValue("connected");
  });

  it("renders all four sections with health badges, scope labels, domain-only caption, and vault summary", async () => {
    const { container, onSectionChange, cleanup } = await renderSettings();
    try {
      expect(container.textContent).toContain("Work Gmail");
      expect(container.textContent).toContain("All bots in box");
      expect(container.textContent).toContain("Linear");
      expect(container.textContent).toContain("Expiring soon");
      expect(container.textContent).toContain("Selected bots (2)");
      expect(container.textContent).toContain("github.com");
      expect(container.textContent).toContain("Cookie values are never read or exposed.");
      expect(container.textContent).toContain("3 saved credentials");
      expect(container.textContent).toContain("2 account-wide");

      await act(async () => {
        findButton(container, "Open Vault").click();
      });
      expect(onSectionChange).toHaveBeenCalledWith("vault");
    } finally {
      await cleanup();
    }
  });

  it("revokes an app connection and clears shared browser sessions after confirmation", async () => {
    const { container, cleanup } = await renderSettings();
    try {
      await act(async () => {
        findButton(container, "Revoke").click();
      });
      const confirmBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="confirm-action"]',
      );
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        confirmBtn!.click();
      });
      expect(mocks.revokeConnection).toHaveBeenCalledWith({ connectionId: "conn-1" });

      await act(async () => {
        findButton(container, "Clear shared browser sessions").click();
      });
      const clearConfirm = container.querySelector<HTMLButtonElement>(
        '[data-testid="confirm-action"]',
      );
      expect(clearConfirm).not.toBeNull();
      await act(async () => {
        clearConfirm!.click();
      });
      expect(mocks.clearSharedBrowserSessions).toHaveBeenCalledWith({ botId: "bot-1" });
    } finally {
      await cleanup();
    }
  });

  it("reconnects an app connection via connections.begin", async () => {
    const { container, cleanup } = await renderSettings();
    try {
      const connectors = container.querySelector<HTMLElement>(
        '[data-testid="connected-accounts-connectors"]',
      )!;
      await act(async () => {
        findButton(connectors, "Reconnect").click();
      });
      expect(mocks.beginConnection).toHaveBeenCalledWith({
        connectorId: "composio",
        provider: "gmail",
        displayName: "Work Gmail",
        scope: "account",
      });
    } finally {
      await cleanup();
    }
  });
});
