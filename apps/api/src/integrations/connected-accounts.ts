import type {
  Actor,
  ConnectedAccountHealth,
  ConnectedAccountScope,
  ConnectedAccountsOverview,
} from "@rakazo/contracts";
import { BotSecretAuth, vaultKind } from "@rakazo/contracts";
import { connectionListIn, managedOrganizationId, mcpServerIn, serverSecretIn } from "@rakazo/db";
import { listSharedBrowserDomains } from "../computers/shared-browser-sessions.js";
import type { RouterContext } from "../routes/context.js";

const EXPIRING_SOON_WINDOW_MS = 2 * 60 * 60 * 1000;

function connectionHealth(status: string): ConnectedAccountHealth {
  if (status === "error") return "needs_reauth";
  if (status === "pending") return "pending";
  if (status === "connected") return "connected";
  return "disconnected";
}

function connectionScope(row: {
  organizationId: string | null;
  spaceId: string | null;
}): ConnectedAccountScope {
  if (row.organizationId) return "organization";
  if (row.spaceId === null) return "box";
  return "space";
}

function mcpServerScope(row: {
  organizationId: string | null;
  allBots: boolean;
  allSpaces: boolean;
}): ConnectedAccountScope {
  if (row.organizationId) return "organization";
  if (row.allBots && row.allSpaces) return "box";
  if (!row.allBots) return "selected_bots";
  return "space";
}

function mcpServerHealth(
  row: { enabled: boolean; healthStatus: string },
  oauth: { status: "none" | "connected" | "reconnect"; expiresAt?: string },
  nowMs: number,
): ConnectedAccountHealth {
  if (!row.enabled) return "disconnected";
  if (row.healthStatus === "error" || oauth.status === "reconnect") return "needs_reauth";
  if (oauth.expiresAt) {
    const expiresMs = Date.parse(oauth.expiresAt);
    if (Number.isFinite(expiresMs)) {
      if (expiresMs <= nowMs) return "needs_reauth";
      if (expiresMs - nowMs <= EXPIRING_SOON_WINDOW_MS) return "expiring_soon";
    }
  }
  return "connected";
}

function extractOriginDomain(origin: string): string | null {
  try {
    const url = new URL(origin);
    return url.hostname || null;
  } catch {
    return null;
  }
}

function extractVaultKind(auth: unknown): string {
  const parsed = BotSecretAuth.safeParse(auth);
  if (parsed.success) return vaultKind(parsed.data.type);
  return "api_key";
}

export async function getConnectedAccountsOverview(
  ctx: Pick<RouterContext, "deps" | "mcpOAuth">,
  actor: Actor,
  options?: {
    nowMs?: number;
    listSharedBrowser?: typeof listSharedBrowserDomains;
  },
): Promise<ConnectedAccountsOverview> {
  const { deps, mcpOAuth } = ctx;
  const nowMs = options?.nowMs ?? Date.now();
  const readSharedBrowser = options?.listSharedBrowser ?? listSharedBrowserDomains;

  const [connectionRows, mcpRows, sharedBrowser, vaultRows] = await Promise.all([
    deps.prisma.connection.findMany({
      where: await connectionListIn(deps.prisma, actor),
      select: {
        id: true,
        connectorId: true,
        provider: true,
        displayName: true,
        status: true,
        spaceId: true,
        organizationId: true,
        updatedAt: true,
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    }),
    deps.prisma.mcpServer.findMany({
      where: mcpServerIn(actor),
      select: {
        id: true,
        name: true,
        transport: true,
        endpoint: true,
        secretId: true,
        enabled: true,
        healthStatus: true,
        healthMessage: true,
        healthCheckedAt: true,
        allBots: true,
        allSpaces: true,
        organizationId: true,
        _count: { select: { assignments: true } },
      },
      orderBy: [{ name: "asc" }, { createdAt: "asc" }],
    }),
    readSharedBrowser(deps, actor),
    // STRICT SECURITY INVARIANT: Never select `ciphertext` or decrypt vault secrets here.
    deps.prisma.vaultCredential.findMany({
      where: {
        userId: actor.userId,
        OR: [{ spaceId: null }, { spaceId: actor.spaceId }],
      },
      select: {
        id: true,
        name: true,
        title: true,
        origin: true,
        auth: true,
        spaceId: true,
        updatedAt: true,
        _count: { select: { limits: true } },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    }),
  ]);

  const hasOrgItems =
    connectionRows.some((row) => row.organizationId) || mcpRows.some((row) => row.organizationId);
  const managedOrgId = hasOrgItems ? await managedOrganizationId(deps.prisma, actor) : null;

  const connections: ConnectedAccountsOverview["connections"] = connectionRows.map((row) => {
    const organizationManaged = Boolean(row.organizationId);
    const canManage = !row.organizationId || row.organizationId === managedOrgId;
    return {
      id: row.id,
      connectorId: row.connectorId,
      provider: row.provider,
      displayName: row.displayName,
      health: connectionHealth(row.status),
      scope: connectionScope(row),
      updatedAt: row.updatedAt.toISOString(),
      organizationManaged,
      canReconnect: canManage,
      canRevoke: canManage && row.status !== "revoked",
    };
  });

  const secretIds = mcpRows.flatMap((row) => (row.secretId ? [row.secretId] : []));
  const secrets = secretIds.length
    ? await deps.prisma.secret.findMany({
        where: {
          id: { in: secretIds },
          ...serverSecretIn(actor),
        },
        select: { id: true, ciphertext: true },
      })
    : [];
  const ciphertextById = new Map(secrets.map((secret) => [secret.id, secret.ciphertext]));

  const mcpServers: ConnectedAccountsOverview["mcpServers"] = await Promise.all(
    mcpRows.map(async (row) => {
      const oauth = await mcpOAuth.summaryForCiphertext(
        row.secretId ? ciphertextById.get(row.secretId) : undefined,
        row.secretId ?? undefined,
        row.endpoint,
      );
      const authMode: ConnectedAccountsOverview["mcpServers"][number]["authMode"] =
        oauth.status !== "none" || oauth.clientId || oauth.defaultClient
          ? "oauth"
          : oauth.hasBearerToken
            ? "bearer"
            : oauth.hasRequestHeaders
              ? "headers"
              : "none";
      const organizationManaged = Boolean(row.organizationId);
      const canManage = !row.organizationId || row.organizationId === managedOrgId;
      return {
        id: row.id,
        name: row.name,
        transport: row.transport,
        endpoint: row.endpoint,
        authMode,
        health: mcpServerHealth(row, oauth, nowMs),
        healthMessage: row.healthMessage,
        scope: mcpServerScope(row),
        botCount: row._count.assignments,
        allBots: row.allBots,
        allSpaces: row.allSpaces,
        lastRefreshedAt: row.healthCheckedAt ? row.healthCheckedAt.toISOString() : null,
        expiresAt: oauth.expiresAt ?? null,
        organizationManaged,
        canReconnect: canManage && row.transport !== "stdio" && authMode === "oauth",
        canRevoke: canManage && oauth.status !== "none",
      };
    }),
  );

  const kindCounts = new Map<string, number>();
  let accountWideCount = 0;
  let restrictedCount = 0;
  const vaultItems: ConnectedAccountsOverview["vault"]["items"] = vaultRows.map((row) => {
    const kind = extractVaultKind(row.auth);
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
    const isAccountWide = row.spaceId === null && row._count.limits === 0;
    if (isAccountWide) accountWideCount += 1;
    else restrictedCount += 1;
    const scope: ConnectedAccountScope = isAccountWide
      ? "box"
      : row._count.limits > 0
        ? "selected_bots"
        : "space";
    return {
      id: row.id,
      label: row.title.trim() || row.name,
      kind,
      domain: extractOriginDomain(row.origin),
      scope,
      updatedAt: row.updatedAt.toISOString(),
    };
  });

  const byKind = [...kindCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind, count]) => ({ kind, count }));

  return {
    connections,
    mcpServers,
    sharedBrowser,
    vault: {
      totalCount: vaultRows.length,
      accountWideCount,
      restrictedCount,
      byKind,
      items: vaultItems,
    },
  };
}
