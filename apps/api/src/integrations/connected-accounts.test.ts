import { describe, expect, it, vi } from "vitest";
import { getConnectedAccountsOverview } from "./connected-accounts.js";

const actor = { userId: "user-1", spaceId: "space-1", email: "owner@example.com" } as const;

describe("getConnectedAccountsOverview", () => {
  it("aggregates connections, MCP servers, shared browser domains, and vault metadata without decrypting secrets", async () => {
    const nowMs = Date.parse("2026-05-01T12:00:00.000Z");
    const vaultFindMany = vi.fn(async (_query?: unknown) => [
      {
        id: "vault-1",
        name: "github_login",
        title: "GitHub",
        origin: "https://github.com/login",
        auth: { type: "login", username: "chris" },
        spaceId: null,
        updatedAt: new Date("2026-05-01T10:00:00.000Z"),
        _count: { limits: 0 },
      },
      {
        id: "vault-2",
        name: "stripe_key",
        title: "",
        origin: "https://api.stripe.com",
        auth: { type: "bearer" },
        spaceId: "space-1",
        updatedAt: new Date("2026-04-30T10:00:00.000Z"),
        _count: { limits: 1 },
      },
    ]);

    const deps = {
      prisma: {
        space: {
          findFirst: vi.fn(async () => ({
            organizationId: "org-1",
            organization: {
              members: [{ role: "owner" }],
            },
          })),
          findUnique: vi.fn(async () => ({ organizationId: "org-1" })),
        },
        member: {
          findFirst: vi.fn(async () => ({ organizationId: "org-1", role: "owner" })),
        },
        connection: {
          findMany: vi.fn(async () => [
            {
              id: "conn-1",
              connectorId: "composio",
              provider: "gmail",
              displayName: "Work Gmail",
              status: "connected",
              spaceId: null,
              organizationId: null,
              updatedAt: new Date("2026-05-01T11:00:00.000Z"),
            },
            {
              id: "conn-2",
              connectorId: "composio",
              provider: "slack",
              displayName: "Team Slack",
              status: "error",
              spaceId: "space-1",
              organizationId: "org-1",
              updatedAt: new Date("2026-05-01T09:00:00.000Z"),
            },
            {
              id: "conn-3",
              connectorId: "composio",
              provider: "notion",
              displayName: "Notion",
              status: "pending",
              spaceId: "space-1",
              organizationId: null,
              updatedAt: new Date("2026-05-01T08:00:00.000Z"),
            },
          ]),
        },
        mcpServer: {
          findMany: vi.fn(async () => [
            {
              id: "mcp-1",
              name: "Linear",
              transport: "streamable_http",
              endpoint: "https://mcp.linear.app/mcp",
              secretId: "sec-1",
              enabled: true,
              healthStatus: "ok",
              healthMessage: null,
              healthCheckedAt: new Date("2026-05-01T11:30:00.000Z"),
              allBots: true,
              allSpaces: true,
              organizationId: null,
              _count: { assignments: 3 },
            },
            {
              id: "mcp-2",
              name: "Sentry",
              transport: "streamable_http",
              endpoint: "https://mcp.sentry.dev/mcp",
              secretId: "sec-2",
              enabled: true,
              healthStatus: "error",
              healthMessage: "Token rejected",
              healthCheckedAt: null,
              allBots: false,
              allSpaces: false,
              organizationId: null,
              _count: { assignments: 1 },
            },
            {
              id: "mcp-3",
              name: "Disabled Server",
              transport: "streamable_http",
              endpoint: "https://mcp.example.com/mcp",
              secretId: null,
              enabled: false,
              healthStatus: "ok",
              healthMessage: null,
              healthCheckedAt: null,
              allBots: true,
              allSpaces: false,
              organizationId: "org-1",
              _count: { assignments: 0 },
            },
          ]),
        },
        secret: {
          findMany: vi.fn(async () => [
            { id: "sec-1", ciphertext: "cipher-1" },
            { id: "sec-2", ciphertext: "cipher-2" },
          ]),
        },
        vaultCredential: {
          findMany: vaultFindMany,
        },
      },
      sandbox: {},
      home: {},
      dataDir: "/tmp/rakazo-test",
    };

    const mcpOAuth = {
      summaryForCiphertext: vi.fn(async (ciphertext: string | undefined) => {
        if (ciphertext === "cipher-1") {
          return {
            status: "connected" as const,
            clientId: "client-1",
            authorizationServer: "https://linear.app",
            credential: true,
            hasBearerToken: false,
            defaultClient: false,
            // 1 hour from nowMs -> expiring_soon
            expiresAt: "2026-05-01T13:00:00.000Z",
          };
        }
        if (ciphertext === "cipher-2") {
          return {
            status: "reconnect" as const,
            clientId: "client-2",
            authorizationServer: "https://sentry.io",
            credential: true,
            hasBearerToken: false,
            defaultClient: false,
          };
        }
        return {
          status: "none" as const,
          clientId: null,
          authorizationServer: null,
          credential: false,
          hasBearerToken: false,
          defaultClient: false,
        };
      }),
    };

    const listSharedBrowser = vi.fn(async () => ({
      available: true,
      computerId: "comp-1",
      computerState: "running",
      defaultBotId: "bot-1",
      domains: [{ domain: "github.com", lastUsedAt: "2026-05-01T11:45:00.000Z" }],
      canClear: true,
    }));

    const overview = await getConnectedAccountsOverview(
      { deps: deps as never, mcpOAuth: mcpOAuth as never },
      actor as never,
      { nowMs, listSharedBrowser },
    );

    expect(overview.connections).toEqual([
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
      {
        id: "conn-2",
        connectorId: "composio",
        provider: "slack",
        displayName: "Team Slack",
        health: "needs_reauth",
        scope: "organization",
        updatedAt: "2026-05-01T09:00:00.000Z",
        organizationManaged: true,
        canReconnect: true,
        canRevoke: true,
      },
      {
        id: "conn-3",
        connectorId: "composio",
        provider: "notion",
        displayName: "Notion",
        health: "pending",
        scope: "space",
        updatedAt: "2026-05-01T08:00:00.000Z",
        organizationManaged: false,
        canReconnect: true,
        canRevoke: true,
      },
    ]);

    expect(overview.mcpServers).toEqual([
      {
        id: "mcp-1",
        name: "Linear",
        transport: "streamable_http",
        endpoint: "https://mcp.linear.app/mcp",
        authMode: "oauth",
        health: "expiring_soon",
        healthMessage: null,
        scope: "box",
        botCount: 3,
        allBots: true,
        allSpaces: true,
        lastRefreshedAt: "2026-05-01T11:30:00.000Z",
        expiresAt: "2026-05-01T13:00:00.000Z",
        organizationManaged: false,
        canReconnect: true,
        canRevoke: true,
      },
      {
        id: "mcp-2",
        name: "Sentry",
        transport: "streamable_http",
        endpoint: "https://mcp.sentry.dev/mcp",
        authMode: "oauth",
        health: "needs_reauth",
        healthMessage: "Token rejected",
        scope: "selected_bots",
        botCount: 1,
        allBots: false,
        allSpaces: false,
        lastRefreshedAt: null,
        expiresAt: null,
        organizationManaged: false,
        canReconnect: true,
        canRevoke: true,
      },
      {
        id: "mcp-3",
        name: "Disabled Server",
        transport: "streamable_http",
        endpoint: "https://mcp.example.com/mcp",
        authMode: "none",
        health: "disconnected",
        healthMessage: null,
        scope: "organization",
        botCount: 0,
        allBots: true,
        allSpaces: false,
        lastRefreshedAt: null,
        expiresAt: null,
        organizationManaged: true,
        canReconnect: false,
        canRevoke: false,
      },
    ]);

    expect(overview.sharedBrowser).toEqual({
      available: true,
      computerId: "comp-1",
      computerState: "running",
      defaultBotId: "bot-1",
      domains: [{ domain: "github.com", lastUsedAt: "2026-05-01T11:45:00.000Z" }],
      canClear: true,
    });

    expect(overview.vault).toEqual({
      totalCount: 2,
      accountWideCount: 1,
      restrictedCount: 1,
      byKind: [
        { kind: "api_key", count: 1 },
        { kind: "login", count: 1 },
      ],
      items: [
        {
          id: "vault-1",
          label: "GitHub",
          kind: "login",
          domain: "github.com",
          scope: "box",
          updatedAt: "2026-05-01T10:00:00.000Z",
        },
        {
          id: "vault-2",
          label: "stripe_key",
          kind: "api_key",
          domain: "api.stripe.com",
          scope: "selected_bots",
          updatedAt: "2026-04-30T10:00:00.000Z",
        },
      ],
    });

    // Strict security invariant: ciphertext is never queried.
    const vaultQueryArg = vaultFindMany.mock.calls[0]?.[0] as
      | { select?: Record<string, unknown> }
      | undefined;
    expect(vaultQueryArg?.select).toBeDefined();
    expect(vaultQueryArg?.select).not.toHaveProperty("ciphertext");
  });
});
