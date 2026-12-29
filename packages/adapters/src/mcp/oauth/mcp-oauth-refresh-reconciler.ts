import { InvalidGrantError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { NotificationMessage, NotificationProvider, SecretStore } from "@rakazo/adapter-kit";
import { SecretStoreUnavailableError } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { organizationRole, runAsSystem } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { withRefreshLock } from "../../locks/refresh-lock.js";
import { publishChatAlert } from "../../runs/lifecycle/run-notifications.js";
import type { SecretCleanup, SecretCleanupDeps } from "../../secrets/secret-cleanup.js";
import { attemptSecretCleanup, cleanUpUnsavedSecret } from "../../secrets/secret-cleanup.js";
import { persistPreparedSecret } from "../../secrets/secret-persistence.js";
import { holdSecretNotifications } from "../../secrets/secret-store-factory.js";
import { recordMcpServerHealth } from "../mcp-server-health.js";
import type { RemoteTransportDependencies } from "../remote-mcp.js";
import type { McpOAuthDefaultClientSource } from "./mcp-oauth-default-clients.js";
import { fixedMcpOAuthDefaultClients } from "./mcp-oauth-default-clients.js";
import type { OAuthMaterial, OAuthState } from "./mcp-oauth-material.js";
import { accessTokenExpiresAt, applyGrant } from "./mcp-oauth-material.js";
import { oauthFetch } from "./mcp-oauth-network.js";
import { requestRefresh } from "./mcp-oauth-provider.js";
import { lockMcpOAuthMaterial } from "./mcp-oauth-storage.js";

export const MCP_OAUTH_REFRESH_INTERVAL_MS = 15 * 60_000;
export const MCP_OAUTH_EXPIRING_WITHIN_MS = 2 * 60 * 60_000;
export const MCP_OAUTH_REAUTH_MESSAGE =
  "MCP authorization expired. Reconnect this server in MCP settings.";

export type McpOAuthRefreshReconcilerDeps = {
  prisma: PrismaClient;
  secrets: SecretStore;
  defaultClients?: McpOAuthDefaultClientSource;
  network?: RemoteTransportDependencies;
  allowPrivateEndpoint?: boolean;
  jobs?: SecretCleanupDeps["jobs"];
  events?: Partial<Pick<ThreadEvents, "publishChatAlert">>;
  notifications?: NotificationProvider;
};

export type McpOAuthRefreshOptions = {
  intervalMs?: number;
  expiringWithinMs?: number;
  now?: () => number;
  alertedRevisions?: Map<string, number>;
};

export type McpOAuthRefreshSummary = {
  scanned: number;
  refreshed: number;
  needsReauth: number;
  skipped: number;
  failed: number;
};

type ScannedServer = {
  id: string;
  name: string;
  endpoint: string | null;
  spaceId: string | null;
  userId: string | null;
  organizationId: string | null;
  revision: number;
  healthStatus: string;
  healthMessage: string | null;
  secretId: string | null;
  secret: { id: string; ciphertext: string } | null;
};

type SecretOwner = {
  userId: string | null;
  organizationId: string | null;
  spaceId: string | null;
};

function isExpiringSoon(
  oauth: OAuthState | undefined,
  nowMs: number,
  expiringWithinMs: number,
): boolean {
  if (!oauth?.tokens?.refresh_token) return false;
  const expiresAt = accessTokenExpiresAt(oauth);
  return expiresAt !== undefined && expiresAt <= nowMs + expiringWithinMs;
}

async function readMaterial(
  secrets: SecretStore,
  ciphertext: string,
  recordId: string,
): Promise<OAuthMaterial> {
  try {
    const parsed = JSON.parse(await secrets.load(ciphertext, recordId));
    return parsed && typeof parsed === "object" ? (parsed as OAuthMaterial) : {};
  } catch (error) {
    if (error instanceof SecretStoreUnavailableError) throw error;
    return {};
  }
}

function putMaterial(
  secrets: SecretStore,
  material: OAuthMaterial,
  serverId: string,
  owner: SecretOwner,
): Promise<{ id: string; ciphertext: string }> {
  return secrets.put(JSON.stringify(material), {
    operationId: "mcp.oauth.proactive_refresh",
    traceId: serverId,
    spaceId: owner.spaceId ?? "",
    userId: owner.userId ?? "",
    botId: "mcp",
    signal: new AbortController().signal,
  });
}

async function discardUnsaved(
  deps: Pick<McpOAuthRefreshReconcilerDeps, "prisma" | "secrets" | "jobs">,
  stored: { id: string; ciphertext: string },
): Promise<void> {
  const cleanup: SecretCleanup = {
    kind: "secret_row",
    recordId: stored.id,
    ref: stored.ciphertext,
  };
  const secretDeps = { prisma: deps.prisma, secrets: deps.secrets };
  if (deps.jobs) await cleanUpUnsavedSecret({ ...secretDeps, jobs: deps.jobs }, cleanup);
  else
    await bestEffort("delete an unsaved MCP credential", attemptSecretCleanup(secretDeps, cleanup));
}

async function resolveReauthAlertTargets(
  prisma: PrismaClient,
  server: Pick<ScannedServer, "userId" | "spaceId" | "organizationId">,
): Promise<{ spaceId: string; userIds: string[] } | null> {
  if (server.userId) {
    let spaceId = server.spaceId;
    if (!spaceId) {
      const membership = await prisma.spaceMember.findFirst({
        where: { userId: server.userId, space: { deletingAt: null } },
        orderBy: { createdAt: "asc" },
        select: { spaceId: true },
      });
      spaceId = membership?.spaceId ?? null;
    }
    return spaceId ? { spaceId, userIds: [server.userId] } : null;
  }
  if (!server.organizationId) return null;
  const [space, members] = await Promise.all([
    prisma.space.findFirst({
      where: { organizationId: server.organizationId, deletingAt: null },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: { id: true },
    }),
    prisma.member.findMany({
      where: { organizationId: server.organizationId },
      select: { userId: true, role: true },
    }),
  ]);
  if (!space) return null;
  const userIds = [
    ...new Set(
      members
        .filter((member) => organizationRole(member.role) !== "member")
        .map((member) => member.userId),
    ),
  ];
  return userIds.length > 0 ? { spaceId: space.id, userIds } : null;
}

async function emitReauthAlert(
  deps: Pick<McpOAuthRefreshReconcilerDeps, "prisma" | "events" | "notifications">,
  server: Pick<ScannedServer, "id" | "name" | "userId" | "spaceId" | "organizationId">,
): Promise<void> {
  if (!deps.notifications && !deps.events?.publishChatAlert) return;
  const targets = await resolveReauthAlertTargets(deps.prisma, server);
  if (!targets) return;
  const message: NotificationMessage = {
    kind: "help",
    title: `Reconnect ${server.name}`,
    body: `Your ${server.name} sign-in expired. Reconnect it in MCP settings.`,
    botId: "mcp",
    threadId: `mcp-reauth:${server.id}`,
  };
  await Promise.all(
    targets.userIds.map(async (userId) => {
      const alertPublishedAt = publishChatAlert(
        deps.events?.publishChatAlert
          ? { publishChatAlert: deps.events.publishChatAlert.bind(deps.events) }
          : undefined,
        { spaceId: targets.spaceId, userId },
        message,
        null,
      );
      if (!deps.notifications) {
        await alertPublishedAt;
        return;
      }
      await bestEffort(
        "send MCP re-auth notification",
        deps.notifications.send(
          { ...message, alertPublishedAt },
          {
            operationId: "mcp.oauth.reauth_alert",
            traceId: server.id,
            spaceId: targets.spaceId,
            userId,
            botId: "mcp",
            signal: new AbortController().signal,
          },
        ),
      );
    }),
  );
}

type RefreshOutcome =
  | { kind: "skipped" }
  | { kind: "refreshed" }
  | { kind: "invalid_grant"; revision: number; alreadyMarked: boolean };

async function refreshServerToken(
  deps: McpOAuthRefreshReconcilerDeps,
  server: ScannedServer,
  defaultClients: McpOAuthDefaultClientSource,
  nowMs: number,
  expiringWithinMs: number,
): Promise<RefreshOutcome> {
  if (!server.secret) return { kind: "skipped" };
  const initialMaterial = await readMaterial(
    deps.secrets,
    server.secret.ciphertext,
    server.secret.id,
  );
  if (!isExpiringSoon(initialMaterial.oauth, nowMs, expiringWithinMs)) return { kind: "skipped" };
  const target =
    server.endpoint ??
    initialMaterial.oauthClient?.authorization_server ??
    initialMaterial.oauth?.discoveryState?.authorizationServerUrl;
  if (!target) return { kind: "skipped" };

  const allowPrivateEndpoint = deps.allowPrivateEndpoint ?? false;
  const defaults = await defaultClients.load();
  const network = oauthFetch(
    target,
    deps.network ?? {},
    {},
    allowPrivateEndpoint,
    defaultClients.secrets(),
  );
  let stored: { id: string; ciphertext: string } | undefined;
  try {
    return await holdSecretNotifications(() =>
      persistPreparedSecret(deps.prisma, deps.secrets, undefined, () =>
        withRefreshLock(
          deps.prisma,
          (tx) => lockMcpOAuthMaterial(tx, server.id),
          async (tx): Promise<RefreshOutcome> => {
            const current = await tx.mcpServer.findUnique({
              where: { id: server.id },
              select: {
                id: true,
                enabled: true,
                endpoint: true,
                revision: true,
                healthStatus: true,
                healthMessage: true,
                secretId: true,
              },
            });
            if (!current?.enabled || !current.secretId) return { kind: "skipped" };
            if (current.endpoint !== server.endpoint) return { kind: "skipped" };
            const currentSecret = await tx.secret.findUnique({
              where: { id: current.secretId },
              select: {
                id: true,
                ciphertext: true,
                userId: true,
                organizationId: true,
                spaceId: true,
              },
            });
            if (!currentSecret) return { kind: "skipped" };
            const material = await readMaterial(
              deps.secrets,
              currentSecret.ciphertext,
              currentSecret.id,
            );
            if (!isExpiringSoon(material.oauth, nowMs, expiringWithinMs))
              return { kind: "skipped" };
            const oauth = material.oauth!;
            const currentRefreshToken = oauth.tokens!.refresh_token!;
            let invalidGrant = false;
            try {
              const tokens = await requestRefresh(
                material,
                currentRefreshToken,
                network.fetch,
                allowPrivateEndpoint,
                defaults,
                current.endpoint,
                defaultClients.intact(),
              );
              applyGrant(oauth, { tokens, obtainedAt: nowMs });
            } catch (error) {
              if (!(error instanceof InvalidGrantError)) throw error;
              invalidGrant = true;
              applyGrant(oauth, {});
            }
            stored = await putMaterial(deps.secrets, material, current.id, currentSecret);
            await tx.secret.create({
              data: {
                id: stored.id,
                userId: currentSecret.userId,
                organizationId: currentSecret.organizationId,
                spaceId: currentSecret.spaceId,
                kind: "mcp",
                ciphertext: stored.ciphertext,
              },
            });
            await tx.mcpServer.update({
              where: { id: current.id },
              data: { secretId: stored.id },
            });
            if (currentSecret.id !== stored.id)
              await tx.secret.deleteMany({ where: { id: currentSecret.id } });
            if (invalidGrant) {
              return {
                kind: "invalid_grant",
                revision: current.revision,
                alreadyMarked:
                  current.healthStatus === "error" &&
                  current.healthMessage === MCP_OAUTH_REAUTH_MESSAGE,
              };
            }
            return { kind: "refreshed" };
          },
        ),
      ),
    );
  } catch (error) {
    if (stored) await discardUnsaved(deps, stored);
    throw error;
  } finally {
    await network.close();
  }
}

/** Scans enabled personal and org MCP servers and proactively refreshes expiring OAuth tokens. */
export async function refreshExpiringMcpOAuthTokens(
  deps: McpOAuthRefreshReconcilerDeps,
  options: Omit<McpOAuthRefreshOptions, "intervalMs"> = {},
): Promise<McpOAuthRefreshSummary> {
  const expiringWithinMs = options.expiringWithinMs ?? MCP_OAUTH_EXPIRING_WITHIN_MS;
  const now = options.now ?? Date.now;
  const alertedRevisions = options.alertedRevisions ?? new Map<string, number>();
  const defaultClients = deps.defaultClients ?? fixedMcpOAuthDefaultClients();

  const servers = await deps.prisma.mcpServer.findMany({
    where: { enabled: true, secretId: { not: null } },
    select: {
      id: true,
      name: true,
      endpoint: true,
      spaceId: true,
      userId: true,
      organizationId: true,
      revision: true,
      healthStatus: true,
      healthMessage: true,
      secretId: true,
      secret: { select: { id: true, ciphertext: true } },
    },
  });

  const summary: McpOAuthRefreshSummary = {
    scanned: servers.length,
    refreshed: 0,
    needsReauth: 0,
    skipped: 0,
    failed: 0,
  };

  for (const server of servers) {
    try {
      const outcome = await refreshServerToken(
        deps,
        server,
        defaultClients,
        now(),
        expiringWithinMs,
      );
      if (outcome.kind === "skipped") {
        summary.skipped += 1;
        continue;
      }
      if (outcome.kind === "refreshed") {
        summary.refreshed += 1;
        continue;
      }
      summary.needsReauth += 1;
      await recordMcpServerHealth(
        deps.prisma,
        server.id,
        { status: "error", message: MCP_OAUTH_REAUTH_MESSAGE },
        outcome.revision,
      );
      if (!outcome.alreadyMarked && alertedRevisions.get(server.id) !== outcome.revision) {
        alertedRevisions.set(server.id, outcome.revision);
        await emitReauthAlert(deps, server);
      }
    } catch (error) {
      if (error instanceof SecretStoreUnavailableError) throw error;
      summary.failed += 1;
      getLogger().warn("proactive MCP OAuth refresh failed", {
        "mcp.server.id": server.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return summary;
}

/** Leader-elected periodic reconciler that refreshes expiring MCP OAuth tokens every 15 minutes. */
export function createMcpOAuthRefreshReconciler(
  deps: McpOAuthRefreshReconcilerDeps,
  options: McpOAuthRefreshOptions = {},
): () => Promise<void> {
  const intervalMs = options.intervalMs ?? MCP_OAUTH_REFRESH_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const alertedRevisions = options.alertedRevisions ?? new Map<string, number>();
  let lastRun: number | undefined;

  return async () => {
    const at = now();
    if (lastRun !== undefined && at - lastRun < intervalMs) return;
    lastRun = at;
    const summary = await runAsSystem("proactively refresh expiring MCP OAuth tokens", () =>
      refreshExpiringMcpOAuthTokens(deps, {
        expiringWithinMs: options.expiringWithinMs,
        now,
        alertedRevisions,
      }),
    );
    if (summary.refreshed > 0 || summary.needsReauth > 0 || summary.failed > 0) {
      getLogger().info("mcp.oauth.proactive_refresh", {
        "mcp.oauth.scanned": summary.scanned,
        "mcp.oauth.refreshed": summary.refreshed,
        "mcp.oauth.needs_reauth": summary.needsReauth,
        "mcp.oauth.failed": summary.failed,
      });
    }
  };
}
