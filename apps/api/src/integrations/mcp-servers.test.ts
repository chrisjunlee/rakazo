import { MCP_OAUTH_CLIENT_REQUIRED, McpServerSchema, mcpServerConnection } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  assertMcpRemoteEndpoint,
  createMcpServers,
  filterValidMcpServerDtos,
  mcpServerDto,
} from "./mcp-servers.js";

describe("assertMcpRemoteEndpoint", () => {
  const withLookup = (code: string) =>
    ({
      env: {},
      remoteConnectors: {
        resolveHostname: async () => {
          throw Object.assign(new Error(`getaddrinfo ${code} tools.example.test`), { code });
        },
      },
    }) as never;

  it("says when the host does not exist instead of showing the lookup error", async () => {
    await expect(
      assertMcpRemoteEndpoint("https://tools.example.test/mcp", withLookup("ENOTFOUND")),
    ).rejects.toThrow(/^Connector URL host could not be found$/);
  });

  it("keeps other lookup failures as they are", async () => {
    await expect(
      assertMcpRemoteEndpoint("https://tools.example.test/mcp", withLookup("EAI_AGAIN")),
    ).rejects.toThrow("getaddrinfo EAI_AGAIN");
  });
});

describe("mcpServerDto", () => {
  it("shows a stored OAuth client's authorization server only to someone who can edit it", () => {
    const row = {
      id: "srv-1",
      spaceId: null,
      organizationId: "org-1",
      slug: "mail",
      name: "mail",
      description: "",
      transport: "stdio",
      endpoint: null,
      command: "npx",
      args: [],
      hasArgs: false,
      env: {},
      files: {},
      headers: {},
      secretId: "secret-1",
      enabled: true,
      revision: 1,
      healthStatus: "unknown",
      healthMessage: null,
      healthToolCount: null,
      healthCheckedAt: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const oauth = {
      status: "connected" as const,
      clientId: "client-placeholder",
      authorizationServer: "https://issuer.example.test/?x=placeholder",
      credential: true,
      hasBearerToken: false,
      defaultClient: false,
    };
    const oauthRedirectUri = "https://app.example.test/mcp/oauth/callback";
    const asMember = mcpServerDto(row, oauth, {
      spaceId: "space-1",
      managedOrganizationId: null,
      oauthRedirectUri,
    });
    expect(asMember.oauthAuthorizationServer).toBeNull();
    const asManager = mcpServerDto(row, oauth, {
      spaceId: "space-1",
      managedOrganizationId: "org-1",
      oauthRedirectUri,
    });
    expect(asManager.oauthAuthorizationServer).toBe(oauth.authorizationServer);
    expect(asManager.oauthRedirectUri).toBe(oauthRedirectUri);
  });

  it("normalizes legacy hyphenated transport spellings so the DTO passes the output schema", () => {
    const oauth = {
      status: "connected" as const,
      clientId: "client-placeholder",
      authorizationServer: "https://issuer.example.test/?x=placeholder",
      credential: true,
      hasBearerToken: false,
      defaultClient: false,
    };
    const viewer = {
      spaceId: "space-1",
      managedOrganizationId: null,
      oauthRedirectUri: "https://app.example.test/mcp/oauth/callback",
    };
    const row = (transport: string) => ({
      id: "srv-1",
      spaceId: null,
      organizationId: null,
      slug: "mail",
      name: "mail",
      description: "",
      transport,
      endpoint: "https://mcp.example.test/mcp",
      command: null,
      args: [],
      hasArgs: false,
      env: {},
      files: {},
      headers: {},
      secretId: null,
      enabled: true,
      revision: 1,
      healthStatus: "unknown",
      healthMessage: null,
      healthToolCount: null,
      healthCheckedAt: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });

    // Plugin mcp.json / docs and hand-edited rows use the hyphenated spelling;
    // the persisted DTO enum and the RPC output schema use the underscore form.
    for (const legacy of ["streamable-http", "http"]) {
      const dto = mcpServerDto(row(legacy), oauth, viewer);
      expect(dto.transport).toBe("streamable_http");
      expect(McpServerSchema.safeParse(dto).success).toBe(true);
    }
    for (const current of ["streamable_http", "sse", "stdio"]) {
      const dto = mcpServerDto(row(current), oauth, viewer);
      expect(dto.transport).toBe(current);
      expect(McpServerSchema.safeParse(dto).success).toBe(true);
    }
  });
});

describe("filterValidMcpServerDtos", () => {
  const oauth = {
    status: "connected" as const,
    clientId: "client-placeholder",
    authorizationServer: "https://issuer.example.test/",
    credential: true,
    hasBearerToken: false,
    defaultClient: false,
  };
  const viewer = {
    spaceId: "space-1",
    managedOrganizationId: null,
    oauthRedirectUri: "https://app.example.test/mcp/oauth/callback",
  };
  const row = (id: string, transport: string) => ({
    id,
    spaceId: null,
    organizationId: null,
    slug: "mail",
    name: "mail",
    description: "",
    transport,
    endpoint: "https://mcp.example.test/mcp",
    command: null,
    args: [],
    hasArgs: false,
    env: {},
    files: {},
    headers: {},
    secretId: null,
    enabled: true,
    revision: 1,
    healthStatus: "unknown",
    healthMessage: null,
    healthToolCount: null,
    healthCheckedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });

  it("does not treat anonymous tool discovery as sign-in for a protected account", () => {
    const server = {
      ...row("mail", "streamable_http"),
      endpoint: "https://gmailmcp.googleapis.com/mcp/v1",
      healthStatus: "ok",
    };
    const unsigned = { ...oauth, status: "none" as const, clientId: null };
    const accounts = filterValidMcpServerDtos([
      mcpServerDto(server, oauth, viewer),
      mcpServerDto({ ...server, id: "second", accountOfId: server.id }, unsigned, viewer),
    ]);
    expect(accounts.map(mcpServerConnection)).toEqual(["connected", "needs_sign_in"]);
    expect(mcpServerConnection(mcpServerDto(server, unsigned, viewer))).toBe("needs_client");
    for (const client of [{ defaultClient: true }, { clientId: "client" }]) {
      expect(mcpServerConnection(mcpServerDto(server, { ...unsigned, ...client }, viewer))).toBe(
        "needs_sign_in",
      );
    }
    for (const auth of [{ hasBearerToken: true }, { hasRequestHeaders: true }]) {
      expect(mcpServerConnection(mcpServerDto(server, { ...unsigned, ...auth }, viewer))).toBe(
        "connected",
      );
    }
    expect(
      mcpServerConnection(
        mcpServerDto({ ...server, endpoint: "https://public.example.test" }, unsigned, viewer),
      ),
    ).toBe("connected");
  });

  it("offers sign-in after a failed account probe only when its own server can supply the client", () => {
    const parent = mcpServerDto(
      { ...row("parent", "streamable_http"), endpoint: "https://gmailmcp.googleapis.com/mcp/v1" },
      oauth,
      viewer,
    );
    const child: typeof parent = {
      ...parent,
      id: "child",
      accountOfId: parent.id,
      oauthStatus: "none",
      oauthClientId: null,
      health: { ...parent.health, status: "error", code: MCP_OAUTH_CLIENT_REQUIRED },
    };
    expect(filterValidMcpServerDtos([child, parent])[0]?.health.status).toBe("unknown");
    expect(
      filterValidMcpServerDtos([child, { ...parent, endpoint: "https://other.example.test" }])[0]
        ?.health.code,
    ).toBe(MCP_OAUTH_CLIENT_REQUIRED);
  });

  it("keeps valid and normalized DTOs and skips rows that fail the output schema", () => {
    const healthy = mcpServerDto(row("srv-good", "streamable_http"), oauth, viewer);
    const legacy = mcpServerDto(row("srv-legacy", "streamable-http"), oauth, viewer);
    // A DTO-like object that cannot satisfy the output schema stands in for a
    // corrupt row; it must be skipped instead of failing the whole list.
    const corrupt = { id: "srv-bad" } as never;

    const result = filterValidMcpServerDtos([healthy, legacy, corrupt]);

    expect(result.map((server) => server.id)).toEqual(["srv-good", "srv-legacy"]);
  });
});

describe("insertMcpServer sharing defaults", () => {
  const actor = { userId: "user-1", spaceId: "space-1" } as never;
  const input = {
    slug: "docs",
    name: "Docs",
    description: "",
    transport: "streamable_http" as const,
    endpoint: "https://docs.example.test/mcp",
    headers: {},
    enabled: true,
    verbatimResults: false,
  };

  function makeHarness() {
    const serverCreates: Array<Record<string, unknown>> = [];
    const secretCreates: Array<Record<string, unknown>> = [];
    const tx = {
      $executeRaw: async () => 0,
      $queryRaw: async () => [{ bypass: null, key: null, login: "test" }],
      space: { findUniqueOrThrow: async () => ({ organization: { allowPersonalMcp: true } }) },
      spacePolicy: { findUnique: async () => null },
      mcpServer: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          serverCreates.push(data);
          return { id: "srv-1", ...data };
        },
      },
      mcpServerSpace: { createMany: async () => ({ count: 0 }) },
      secret: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          secretCreates.push(data);
          return data;
        },
      },
    };
    const deps = {
      prisma: {
        spaceMember: { findFirst: async () => null },
        organizationMember: { findFirst: async () => null },
      },
      env: { webOrigin: "https://app.example.test" },
    } as never;
    const { insertMcpServer } = createMcpServers(deps, {} as never);
    return { insertMcpServer, tx: tx as never, serverCreates, secretCreates };
  }

  const stored = { id: "sec-1", ref: "ref-1", ciphertext: "enc" };

  it("defaults personal MCP servers to allSpaces: true and allBots: true", async () => {
    const h = makeHarness();
    await h.insertMcpServer(h.tx, actor, input, stored);
    expect(h.serverCreates[0]).toMatchObject({ allSpaces: true, allBots: true });
    expect(h.secretCreates[0]).toMatchObject({ userId: "user-1", spaceId: null });
  });

  it("preserves explicit allBots: false", async () => {
    const h = makeHarness();
    await h.insertMcpServer(h.tx, actor, input, null, { allBots: false });
    expect(h.serverCreates[0]).toMatchObject({ allSpaces: true, allBots: false });
  });

  it("preserves explicit allSpaces: false and keeps its secret in the acting space", async () => {
    const h = makeHarness();
    await h.insertMcpServer(h.tx, actor, input, stored, { allSpaces: false });
    expect(h.serverCreates[0]).toMatchObject({ allSpaces: false, allBots: true });
    expect(h.secretCreates[0]).toMatchObject({ userId: "user-1", spaceId: "space-1" });
  });

  it("preserves explicit everywhere: false", async () => {
    const h = makeHarness();
    await h.insertMcpServer(h.tx, actor, input, stored, { everywhere: false });
    expect(h.serverCreates[0]).toMatchObject({ allSpaces: false, allBots: false });
    expect(h.secretCreates[0]).toMatchObject({ userId: "user-1", spaceId: "space-1" });
  });

  it("preserves explicit availability with allSpaces: false and allBots: false", async () => {
    const h = makeHarness();
    await h.insertMcpServer(h.tx, actor, input, null, {
      availability: { allSpaces: false, spaceIds: ["space-1"] },
      allBots: false,
    });
    expect(h.serverCreates[0]).toMatchObject({ allSpaces: false, allBots: false });
  });
});
