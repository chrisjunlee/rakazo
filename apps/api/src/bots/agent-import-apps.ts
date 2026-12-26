import type { ImportedMcpServer } from "@rakazo/adapters";
import type {
  Actor,
  ConnectionCatalogItem,
  McpServerConfigInput,
  McpSourcePreset,
} from "@rakazo/contracts";
import {
  featuredConnectorProvidersMatch,
  matchManagedCatalogPreset,
  mcpPresetForEndpoint,
  normalizeConnectorKey,
  normalizeMcpEndpoint,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { connectionListIn, mcpServerIn } from "@rakazo/db";

type ConnectedAccountApp = {
  provider: string;
  displayName: string;
};

type SharedMcpServerMatch = {
  slug: string;
  name: string;
  endpoint: string | null;
};

function appNameCandidates(name: string): string[] {
  const trimmed = name.trim();
  if (!trimmed) return [];
  const base = trimmed.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return base && base !== trimmed ? [trimmed, base] : [trimmed];
}

function appKeysMatch(left: string, right: string): boolean {
  const leftKey = normalizeConnectorKey(left);
  const rightKey = normalizeConnectorKey(right);
  if (!leftKey || !rightKey) return false;
  return leftKey === rightKey || featuredConnectorProvidersMatch(left, right);
}

/** Resolves account-level connected apps, managed catalog apps, and shared MCP servers for an import plan. */
export async function resolveImportedPlanApps(
  prisma: PrismaClient,
  actor: Actor,
  reconnectEntries: readonly { path: string }[],
  hasMcpServers: boolean,
  loadCatalog?: () => Promise<ConnectionCatalogItem[]>,
) {
  const reconnectApps = reconnectEntries.map((entry) => ({
    path: entry.path,
    title: entry.path
      .replace(/^apps: /, "")
      .replace(/\s+/g, " ")
      .slice(0, 80),
  }));
  const accountApps =
    reconnectApps.length > 0 || hasMcpServers
      ? await loadAccountSharedApps(prisma, actor)
      : { connections: [], sharedMcpServers: [] };
  const partitioned = partitionNameOnlyImportApps(reconnectApps, {
    ...accountApps,
    catalog: reconnectApps.length > 0 && loadCatalog ? await loadCatalog() : [],
  });
  return {
    connectedSkipped: partitioned.connectedPaths.map((path) => ({
      path,
      reason: "connected" as const,
    })),
    nameOnlyManagedApps: partitioned.managedApps,
    appLeftovers: partitioned.unmatched.map((entry, index) => ({
      id: `leftover:app:${index}`,
      title: entry.title,
      content: "A connected app. Connect it again.",
    })),
    sharedMcpServers: accountApps.sharedMcpServers,
  };
}

/** Picks a unique MCP slug without colliding with existing slugs, adding the chosen one to `used`. */
export function freeMcpSlug(slug: string, used: Set<string>): string {
  let candidate = slug;
  for (let n = 2; used.has(candidate); n += 1) {
    const tail = `-${n}`;
    candidate = `${slug.slice(0, 64 - tail.length)}${tail}`;
  }
  used.add(candidate);
  return candidate;
}

/** Loads the account's already-connected apps and all-bots shared MCP servers for import dedupe. */
async function loadAccountSharedApps(prisma: PrismaClient, actor: Actor) {
  const [connections, sharedMcpServers] = await Promise.all([
    prisma.connection.findMany({
      where: {
        ...(await connectionListIn(prisma, actor)),
        status: "connected",
      },
      select: { provider: true, displayName: true },
    }),
    prisma.mcpServer.findMany({
      where: { ...mcpServerIn(actor), enabled: true, allBots: true },
      select: { slug: true, name: true, endpoint: true },
    }),
  ]);
  return { connections, sharedMcpServers };
}

/**
 * Classifies name-only imported apps (such as Grok Bot connected apps without an MCP URL)
 * against apps already connected on the account and the managed connector catalog:
 * - Already connected via `connections`, `catalog`, or a shared (`allBots`) MCP server -> skipped as connected.
 * - Unconnected but offered by a managed connector catalog -> deduplicated `app_connect` card.
 * - Everything else -> leftover reconnect note.
 */
function partitionNameOnlyImportApps(
  entries: readonly { path: string; title: string }[],
  account: {
    connections: readonly ConnectedAccountApp[];
    catalog: readonly ConnectionCatalogItem[];
    sharedMcpServers: readonly SharedMcpServerMatch[];
  },
): {
  connectedPaths: string[];
  managedApps: ConnectionCatalogItem[];
  unmatched: { path: string; title: string }[];
} {
  const connectedPaths: string[] = [];
  const managedApps: ConnectionCatalogItem[] = [];
  const seenManaged = new Set<string>();
  const unmatched: { path: string; title: string }[] = [];

  for (const entry of entries) {
    const candidates = appNameCandidates(entry.title);
    const alreadyConnected =
      candidates.some((candidate) =>
        account.connections.some(
          (row) =>
            appKeysMatch(row.provider, candidate) || appKeysMatch(row.displayName, candidate),
        ),
      ) ||
      candidates.some((candidate) =>
        account.catalog.some(
          (item) =>
            item.connected &&
            (appKeysMatch(item.slug, candidate) || appKeysMatch(item.name, candidate)),
        ),
      ) ||
      candidates.some((candidate) =>
        account.sharedMcpServers.some(
          (server) => appKeysMatch(server.slug, candidate) || appKeysMatch(server.name, candidate),
        ),
      );
    if (alreadyConnected) {
      connectedPaths.push(entry.path);
      continue;
    }
    const managed = account.catalog.find((item) =>
      candidates.some(
        (candidate) => appKeysMatch(item.slug, candidate) || appKeysMatch(item.name, candidate),
      ),
    );
    if (managed) {
      const key = `${managed.connectorId}:${managed.slug.toLowerCase()}`;
      if (!seenManaged.has(key)) {
        seenManaged.add(key);
        managedApps.push(managed);
      }
      continue;
    }
    unmatched.push(entry);
  }

  return { connectedPaths, managedApps, unmatched };
}

/** Deduplicates managed catalog apps across name-only and MCP-preset matches. */
export function mergeManagedImportApps(
  first: readonly ConnectionCatalogItem[],
  second: readonly ConnectionCatalogItem[],
): ConnectionCatalogItem[] {
  const merged: ConnectionCatalogItem[] = [];
  const seen = new Set<string>();
  for (const entry of [...first, ...second]) {
    const key = `${entry.connectorId}:${entry.slug.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged;
}

/** Converts blocked MCP presets into reconnect leftovers when personal MCP servers are disabled. */
export function blockedPresetLeftoverItems(
  allowPersonalMcp: boolean | undefined,
  remainingServers: readonly { title: string }[],
) {
  return allowPersonalMcp === false
    ? remainingServers.map((server, index) => ({
        id: `leftover:managed-app:${index}`,
        title: server.title.replace(/\s+/g, " ").slice(0, 80),
        content: "A connected app. Connect it again.",
      }))
    : [];
}

/** True when a remote imported MCP server matches an enabled all-bots server already on the account. */
export function isAlreadySharedMcpEndpoint(
  config: McpServerConfigInput,
  sharedMcpServers: readonly SharedMcpServerMatch[],
): boolean {
  if (config.transport === "stdio") return false;
  const endpoint = normalizeMcpEndpoint(config.endpoint);
  if (!endpoint) return false;
  return sharedMcpServers.some((server) => normalizeMcpEndpoint(server.endpoint) === endpoint);
}

function hasImportedHeaderValue(config: McpServerConfigInput): boolean {
  if (config.transport === "stdio") return false;
  return Object.values(config.headers ?? {}).some((value) => value.trim().length > 0);
}

/** True when an imported server's endpoint matches a built-in preset and carries no custom headers. */
export function isManagedPresetCandidate(config: McpServerConfigInput): boolean {
  return (
    config.transport !== "stdio" &&
    !hasImportedHeaderValue(config) &&
    Boolean(mcpPresetForEndpoint(config.endpoint))
  );
}

/**
 * Splits imported MCP servers whose endpoint matches a built-in preset covered by a managed
 * connector catalog, deduplicating by managed app so multi-account exports produce one card.
 */
export async function partitionManagedImportApps<T extends ImportedMcpServer>(
  servers: readonly T[],
  loadCatalog?: () => Promise<ConnectionCatalogItem[]>,
): Promise<{
  managedApps: ConnectionCatalogItem[];
  remainingServers: T[];
}> {
  const candidatePresets = new Map<string, McpSourcePreset>();
  for (const server of servers) {
    if (server.config.transport === "stdio" || hasImportedHeaderValue(server.config)) continue;
    const preset = mcpPresetForEndpoint(server.config.endpoint);
    if (preset) candidatePresets.set(server.id, preset);
  }
  const catalog = candidatePresets.size > 0 && loadCatalog ? await loadCatalog() : [];
  const managedApps: ConnectionCatalogItem[] = [];
  const seen = new Set<string>();
  const remainingServers: T[] = [];
  for (const server of servers) {
    const preset = candidatePresets.get(server.id);
    const managed = preset ? matchManagedCatalogPreset(catalog, preset) : undefined;
    if (managed) {
      const key = `${managed.connectorId}:${managed.slug.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        managedApps.push(managed);
      }
      continue;
    }
    remainingServers.push(server);
  }
  return { managedApps, remainingServers };
}

/** True when an imported remote server matches a browser OAuth preset and carries no headers. */
export function importedServerNeedsOAuth(
  config: McpServerConfigInput,
  endpoint: string | null,
): boolean {
  if (config.transport === "stdio" || hasImportedHeaderValue(config)) return false;
  const preset = mcpPresetForEndpoint(endpoint);
  return Boolean(preset?.signIn && !preset.deviceFlow);
}
