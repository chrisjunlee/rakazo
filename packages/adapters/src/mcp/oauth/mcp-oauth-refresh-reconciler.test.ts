import type { NotificationProvider, SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { OAuthMaterial } from "./mcp-oauth-material.js";
import {
  createMcpOAuthRefreshReconciler,
  MCP_OAUTH_EXPIRING_WITHIN_MS,
  MCP_OAUTH_REAUTH_MESSAGE,
  MCP_OAUTH_REFRESH_INTERVAL_MS,
  refreshExpiringMcpOAuthTokens,
} from "./mcp-oauth-refresh-reconciler.js";

const ISSUER = "https://auth.example.com";
const TOKEN_ENDPOINT = `${ISSUER}/oauth/token`;
const ENDPOINT = "https://mcp.example.com/mcp";
const RESOLVE_PUBLIC = async () => [{ address: "93.184.216.34", family: 4 as const }];

type StoredSecretRow = {
  id: string;
  ciphertext: string;
  userId: string | null;
  organizationId: string | null;
  spaceId: string | null;
  kind: string;
};

type StoredServerRow = {
  id: string;
  name: string;
  endpoint: string | null;
  enabled: boolean;
  spaceId: string | null;
  userId: string | null;
  organizationId: string | null;
  revision: number;
  healthStatus: string;
  healthMessage: string | null;
  healthToolCount: number | null;
  healthCheckedAt: Date | null;
  secretId: string | null;
};

function makeMaterial(
  overrides: {
    accessToken?: string;
    refreshToken?: string;
    obtainedAt?: number;
    expiresIn?: number;
  } = {},
): OAuthMaterial {
  return {
    oauth: {
      tokens: {
        access_token: overrides.accessToken ?? "at-old",
        token_type: "Bearer",
        ...(overrides.refreshToken !== undefined
          ? { refresh_token: overrides.refreshToken }
          : { refresh_token: "rt-old" }),
        ...(overrides.expiresIn !== undefined ? { expires_in: overrides.expiresIn } : {}),
      },
      ...(overrides.obtainedAt !== undefined ? { obtainedAt: overrides.obtainedAt } : {}),
      clientInformation: { client_id: "client-1" },
      discoveryState: {
        authorizationServerUrl: ISSUER,
        authorizationServerMetadata: {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/oauth/authorize`,
          token_endpoint: TOKEN_ENDPOINT,
          response_types_supported: ["code"],
        },
      },
    },
  };
}

function makeHarness(initialServers: Array<{ server: StoredServerRow; material: OAuthMaterial }>) {
  const servers = new Map<string, StoredServerRow>();
  const secretsById = new Map<string, StoredSecretRow>();
  const ciphertexts = new Map<string, string>();
  let secretCounter = 0;

  for (const { server, material } of initialServers) {
    servers.set(server.id, { ...server });
    if (server.secretId) {
      const ciphertext = `enc:${server.secretId}`;
      ciphertexts.set(ciphertext, JSON.stringify(material));
      secretsById.set(server.secretId, {
        id: server.secretId,
        ciphertext,
        userId: server.userId,
        organizationId: server.organizationId,
        spaceId: server.spaceId,
        kind: "mcp",
      });
    }
  }

  const executeRawCalls: unknown[][] = [];
  const transactionCalls: number[] = [];

  const tx = {
    $executeRaw: vi.fn(async (...args: unknown[]) => {
      executeRawCalls.push(args);
      return 1;
    }),
    mcpServer: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = servers.get(where.id);
        return row ? { ...row } : null;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<StoredServerRow> }) => {
          const row = servers.get(where.id);
          if (!row) throw new Error("server not found");
          Object.assign(row, data);
          return { ...row };
        },
      ),
    },
    secret: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = secretsById.get(where.id);
        return row ? { ...row } : null;
      }),
      create: vi.fn(async ({ data }: { data: StoredSecretRow }) => {
        secretsById.set(data.id, { ...data });
        return { ...data };
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
        const existed = secretsById.delete(where.id);
        return { count: existed ? 1 : 0 };
      }),
    },
  };

  const orgMembers: Array<{ organizationId: string; userId: string; role: string }> = [];
  const orgSpaces: Array<{ id: string; organizationId: string; isDefault: boolean }> = [];

  const prisma = {
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
      transactionCalls.push(Date.now());
      return fn(tx);
    }),
    mcpServer: {
      findMany: vi.fn(async () =>
        [...servers.values()]
          .filter((row) => row.enabled && row.secretId !== null)
          .map((row) => ({
            ...row,
            secret: row.secretId ? (secretsById.get(row.secretId) ?? null) : null,
          })),
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            id?: string;
            revision?: number;
            AND?: Array<{ id?: string; revision?: number }>;
          };
          data: Partial<StoredServerRow>;
        }) => {
          const id = where.id ?? where.AND?.[0]?.id;
          const revision = where.revision ?? where.AND?.[0]?.revision;
          const row = id ? servers.get(id) : undefined;
          if (!row) return { count: 0 };
          if (revision !== undefined && row.revision !== revision) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      ),
    },
    space: {
      findFirst: vi.fn(async ({ where }: { where: { organizationId: string } }) => {
        const match = orgSpaces.find((s) => s.organizationId === where.organizationId);
        return match ? { id: match.id } : null;
      }),
    },
    member: {
      findMany: vi.fn(async ({ where }: { where: { organizationId: string } }) =>
        orgMembers.filter((m) => m.organizationId === where.organizationId),
      ),
    },
    spaceMember: {
      findFirst: vi.fn(async () => null),
    },
  } as unknown as PrismaClient;

  const secrets: SecretStore = {
    describe: () => ({
      id: "memory",
      name: "memory",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { rotate: false, degraded: false },
    }),
    put: vi.fn(async (plaintext: string) => {
      secretCounter += 1;
      const id = `secret-new-${secretCounter}`;
      const ciphertext = `enc:${id}`;
      ciphertexts.set(ciphertext, plaintext);
      return { id, ref: ciphertext, ciphertext };
    }),
    load: vi.fn(async (ciphertext: string) => {
      const value = ciphertexts.get(ciphertext);
      if (value === undefined) throw new Error(`missing ciphertext ${ciphertext}`);
      return value;
    }),
    delete: vi.fn(async () => undefined),
    isRemote: () => false,
    redact: (value: string) => value,
    onChange: () => () => undefined,
    start: async () => undefined,
    close: async () => undefined,
  };

  const publishChatAlert = vi.fn(async () => undefined);
  const events: Partial<Pick<ThreadEvents, "publishChatAlert">> = { publishChatAlert };
  const sendNotification = vi.fn<NotificationProvider["send"]>(async () => undefined);
  const notifications: NotificationProvider = {
    describe: () => ({
      id: "test",
      name: "test",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { push: true, email: false },
    }),
    send: sendNotification,
  };

  const readServerMaterial = (serverId: string): OAuthMaterial | undefined => {
    const server = servers.get(serverId);
    if (!server?.secretId) return undefined;
    const secret = secretsById.get(server.secretId);
    if (!secret) return undefined;
    const raw = ciphertexts.get(secret.ciphertext);
    return raw ? (JSON.parse(raw) as OAuthMaterial) : undefined;
  };

  return {
    prisma,
    tx,
    secrets,
    events,
    notifications,
    publishChatAlert,
    sendNotification,
    servers,
    secretsById,
    ciphertexts,
    orgMembers,
    orgSpaces,
    executeRawCalls,
    transactionCalls,
    readServerMaterial,
  };
}

function personalServer(overrides: Partial<StoredServerRow> = {}): StoredServerRow {
  return {
    id: "srv-1",
    name: "Linear",
    endpoint: ENDPOINT,
    enabled: true,
    spaceId: "space-1",
    userId: "user-1",
    organizationId: null,
    revision: 1,
    healthStatus: "ok",
    healthMessage: null,
    healthToolCount: 3,
    healthCheckedAt: null,
    secretId: "secret-1",
    ...overrides,
  };
}

describe("refreshExpiringMcpOAuthTokens", () => {
  it("refreshes an expiring personal token under withRefreshLock and rotates the stored secret", async () => {
    const nowMs = 1_700_000_000_000;
    const h = makeHarness([
      {
        server: personalServer(),
        material: makeMaterial({
          obtainedAt: nowMs - 30 * 60_000,
          expiresIn: 60 * 60, // expires in 30 min (< 2h window)
        }),
      },
    ]);

    const fetchFn = vi.fn(async () =>
      Response.json({
        access_token: "at-rotated",
        token_type: "Bearer",
        refresh_token: "rt-rotated",
        expires_in: 7200,
      }),
    );

    const summary = await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
        events: h.events,
        notifications: h.notifications,
      },
      { now: () => nowMs },
    );

    expect(summary).toEqual({ scanned: 1, refreshed: 1, needsReauth: 0, skipped: 0, failed: 0 });
    expect(h.transactionCalls).toHaveLength(1);
    // lock_timeout + pg_advisory_xact_lock
    expect(h.executeRawCalls.length).toBeGreaterThanOrEqual(2);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(h.servers.get("srv-1")?.secretId).toBe("secret-new-1");
    expect(h.secretsById.has("secret-1")).toBe(false);
    expect(h.secretsById.get("secret-new-1")).toMatchObject({
      userId: "user-1",
      spaceId: "space-1",
      organizationId: null,
    });
    expect(h.readServerMaterial("srv-1")?.oauth?.tokens).toMatchObject({
      access_token: "at-rotated",
      refresh_token: "rt-rotated",
    });
    expect(h.sendNotification).not.toHaveBeenCalled();
  });

  it("refreshes an expiring organization server token and preserves org secret ownership", async () => {
    const nowMs = 1_700_000_000_000;
    const h = makeHarness([
      {
        server: personalServer({
          id: "org-srv-1",
          name: "Org GitHub",
          userId: null,
          spaceId: null,
          organizationId: "org-1",
          secretId: "secret-org-1",
        }),
        material: makeMaterial({
          obtainedAt: nowMs - 50 * 60_000,
          expiresIn: 3600,
        }),
      },
    ]);

    const fetchFn = vi.fn(async () =>
      Response.json({
        access_token: "at-org-new",
        token_type: "Bearer",
        refresh_token: "rt-org-new",
        expires_in: 7200,
      }),
    );

    const summary = await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
      },
      { now: () => nowMs },
    );

    expect(summary).toEqual({ scanned: 1, refreshed: 1, needsReauth: 0, skipped: 0, failed: 0 });
    expect(h.secretsById.get("secret-new-1")).toMatchObject({
      userId: null,
      spaceId: null,
      organizationId: "org-1",
    });
    expect(h.readServerMaterial("org-srv-1")?.oauth?.tokens?.access_token).toBe("at-org-new");
  });

  it("skips tokens not expiring soon, missing refresh tokens, or missing expiry metadata", async () => {
    const nowMs = 1_700_000_000_000;
    const h = makeHarness([
      {
        server: personalServer({ id: "srv-fresh", secretId: "s-fresh" }),
        material: makeMaterial({
          obtainedAt: nowMs,
          expiresIn: (MCP_OAUTH_EXPIRING_WITHIN_MS + 60_000) / 1000,
        }),
      },
      {
        server: personalServer({ id: "srv-no-rt", secretId: "s-no-rt" }),
        material: {
          oauth: {
            tokens: { access_token: "at", token_type: "Bearer", expires_in: 60 },
            obtainedAt: nowMs,
          },
        },
      },
      {
        server: personalServer({ id: "srv-no-exp", secretId: "s-no-exp" }),
        material: makeMaterial({ obtainedAt: nowMs }),
      },
    ]);

    const fetchFn = vi.fn();
    const summary = await refreshExpiringMcpOAuthTokens(
      { prisma: h.prisma, secrets: h.secrets, network: { fetch: fetchFn } },
      { now: () => nowMs },
    );

    expect(summary).toEqual({ scanned: 3, refreshed: 0, needsReauth: 0, skipped: 3, failed: 0 });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(h.transactionCalls).toHaveLength(0);
  });

  it("marks server as needing re-auth and emits a deduped alert on terminal invalid_grant", async () => {
    const nowMs = 1_700_000_000_000;
    const h = makeHarness([
      {
        server: personalServer(),
        material: makeMaterial({
          obtainedAt: nowMs - 55 * 60_000,
          expiresIn: 3600,
        }),
      },
    ]);

    const fetchFn = vi.fn(async () =>
      Response.json(
        { error: "invalid_grant", error_description: "Token revoked" },
        { status: 400 },
      ),
    );
    const alertedRevisions = new Map<string, number>();

    const first = await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
        events: h.events,
        notifications: h.notifications,
      },
      { now: () => nowMs, alertedRevisions },
    );

    expect(first).toEqual({ scanned: 1, refreshed: 0, needsReauth: 1, skipped: 0, failed: 0 });
    // Tokens cleared so oauthStatus becomes "reconnect"
    expect(h.readServerMaterial("srv-1")?.oauth?.tokens).toBeUndefined();
    // Health marked as error with re-auth message
    expect(h.servers.get("srv-1")).toMatchObject({
      healthStatus: "error",
      healthMessage: MCP_OAUTH_REAUTH_MESSAGE,
    });
    // Proactive alert sent once to the owner
    expect(h.publishChatAlert).toHaveBeenCalledTimes(1);
    expect(h.sendNotification).toHaveBeenCalledTimes(1);
    expect(h.sendNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "help",
        title: "Reconnect Linear",
        threadId: "mcp-reauth:srv-1",
      }),
      expect.objectContaining({ spaceId: "space-1", userId: "user-1" }),
    );

    // Second pass skips because tokens were cleared (no spam)
    const second = await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
        events: h.events,
        notifications: h.notifications,
      },
      { now: () => nowMs + MCP_OAUTH_REFRESH_INTERVAL_MS, alertedRevisions },
    );
    expect(second).toEqual({ scanned: 1, refreshed: 0, needsReauth: 0, skipped: 1, failed: 0 });
    expect(h.sendNotification).toHaveBeenCalledTimes(1);

    // Even if a stale token were still present on the same revision, dedupe prevents duplicate alert
    const sameRevSecret = h.secretsById.get(h.servers.get("srv-1")!.secretId!)!;
    h.ciphertexts.set(
      sameRevSecret.ciphertext,
      JSON.stringify(makeMaterial({ obtainedAt: nowMs - 55 * 60_000, expiresIn: 3600 })),
    );
    await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
        events: h.events,
        notifications: h.notifications,
      },
      { now: () => nowMs + 2 * MCP_OAUTH_REFRESH_INTERVAL_MS, alertedRevisions },
    );
    expect(h.sendNotification).toHaveBeenCalledTimes(1);

    // After user reconnects (revision bumps and health resets), a new outage alerts again
    const srv = h.servers.get("srv-1")!;
    srv.revision = 2;
    srv.healthStatus = "ok";
    srv.healthMessage = null;
    h.ciphertexts.set(
      h.secretsById.get(srv.secretId!)!.ciphertext,
      JSON.stringify(makeMaterial({ obtainedAt: nowMs - 55 * 60_000, expiresIn: 3600 })),
    );
    await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
        events: h.events,
        notifications: h.notifications,
      },
      { now: () => nowMs + 3 * MCP_OAUTH_REFRESH_INTERVAL_MS, alertedRevisions },
    );
    expect(h.sendNotification).toHaveBeenCalledTimes(2);
  });

  it("alerts organization owners/admins (not regular members) when an org server hits invalid_grant", async () => {
    const nowMs = 1_700_000_000_000;
    const h = makeHarness([
      {
        server: personalServer({
          id: "org-srv-2",
          name: "Org Slack",
          userId: null,
          spaceId: null,
          organizationId: "org-1",
          secretId: "secret-org-2",
        }),
        material: makeMaterial({
          obtainedAt: nowMs - 55 * 60_000,
          expiresIn: 3600,
        }),
      },
    ]);
    h.orgSpaces.push({ id: "org-space-1", organizationId: "org-1", isDefault: true });
    h.orgMembers.push(
      { organizationId: "org-1", userId: "owner-1", role: "owner" },
      { organizationId: "org-1", userId: "admin-1", role: "admin" },
      { organizationId: "org-1", userId: "member-1", role: "member" },
    );

    const fetchFn = vi.fn(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));

    const summary = await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
        events: h.events,
        notifications: h.notifications,
      },
      { now: () => nowMs },
    );

    expect(summary.needsReauth).toBe(1);
    expect(h.sendNotification).toHaveBeenCalledTimes(2);
    const notifiedUsers = h.sendNotification.mock.calls.map((call) => call[1].userId);
    expect(notifiedUsers.sort()).toEqual(["admin-1", "owner-1"]);
  });

  it("does not clear tokens or alert on transient 5xx refresh failures", async () => {
    const nowMs = 1_700_000_000_000;
    const h = makeHarness([
      {
        server: personalServer(),
        material: makeMaterial({
          obtainedAt: nowMs - 55 * 60_000,
          expiresIn: 3600,
        }),
      },
    ]);

    const fetchFn = vi.fn(async () => new Response("upstream down", { status: 503 }));

    const summary = await refreshExpiringMcpOAuthTokens(
      {
        prisma: h.prisma,
        secrets: h.secrets,
        network: { fetch: fetchFn, resolveHostname: RESOLVE_PUBLIC },
        events: h.events,
        notifications: h.notifications,
      },
      { now: () => nowMs },
    );

    expect(summary).toEqual({ scanned: 1, refreshed: 0, needsReauth: 0, skipped: 0, failed: 1 });
    expect(h.readServerMaterial("srv-1")?.oauth?.tokens?.refresh_token).toBe("rt-old");
    expect(h.servers.get("srv-1")?.healthStatus).toBe("ok");
    expect(h.sendNotification).not.toHaveBeenCalled();
  });
});

describe("createMcpOAuthRefreshReconciler", () => {
  it("throttles scans to intervalMs", async () => {
    let clock = 1_700_000_000_000;
    const h = makeHarness([]);
    const run = createMcpOAuthRefreshReconciler(
      { prisma: h.prisma, secrets: h.secrets },
      { intervalMs: MCP_OAUTH_REFRESH_INTERVAL_MS, now: () => clock },
    );

    await run();
    expect(h.prisma.mcpServer.findMany).toHaveBeenCalledTimes(1);

    clock += MCP_OAUTH_REFRESH_INTERVAL_MS - 1_000;
    await run();
    expect(h.prisma.mcpServer.findMany).toHaveBeenCalledTimes(1);

    clock += 1_000;
    await run();
    expect(h.prisma.mcpServer.findMany).toHaveBeenCalledTimes(2);
  });
});
