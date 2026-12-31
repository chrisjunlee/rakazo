import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ORPCError } from "@orpc/server";
import type { AdapterContext, SandboxProvider } from "@rakazo/adapter-kit";
import {
  releaseComputerExecutionLease,
  removeAgentHomeFolders,
  removeComputerWorkspaceDirectories,
  resolveAgentHomePath,
  sandboxKindCapabilities,
  screenLeaseIdForRun,
  teamBrowserProfileName,
  toComputerRef,
} from "@rakazo/adapters";
import type { Actor, ConnectedAccountsOverview } from "@rakazo/contracts";
import { BROWSER_STILL_RUNNING_EXIT, stopBrowserCommand } from "@rakazo/core/node/desktop-runtime";
import { sharedTeamScreenId } from "@rakazo/core/node/shared-browser-profile";
import { IsolationError, runAsSystem } from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";
import { computerContext } from "../routes/shared.js";
import {
  acquireBootLease,
  assertNotAnotherPersonsControl,
  getComputerBot,
} from "./computer-control.js";

const execFileAsync = promisify(execFile);
const SHARED_BROWSER_DOMAIN_CAP = 100;
const CHROMIUM_COOKIES_QUERY_TIMEOUT_MS = 5_000;

// STRICT SECURITY INVARIANT: Only selects distinct normalized host_key and last_access_utc
// timestamps from Chromium's Cookies SQLite DB in read-only immutable mode. Never selects
// cookie names, values, encrypted_value, or paths.
const COOKIE_DOMAINS_PYTHON_SCRIPT = [
  "import json, sqlite3, sys, urllib.parse",
  "from datetime import datetime, timezone",
  "p = sys.argv[1]",
  'uri = "file:" + urllib.parse.quote(p) + "?mode=ro&immutable=1"',
  "conn = sqlite3.connect(uri, uri=True)",
  "try:",
  '  cols = {r[1] for r in conn.execute("PRAGMA table_info(cookies)")}',
  '  if "host_key" not in cols:',
  '    print("[]")',
  "    raise SystemExit(0)",
  '  if "last_access_utc" in cols:',
  "    rows = conn.execute(\"SELECT host_key, MAX(last_access_utc) FROM cookies WHERE host_key IS NOT NULL AND host_key != '' GROUP BY host_key\").fetchall()",
  "  else:",
  "    rows = [(r[0], None) for r in conn.execute(\"SELECT DISTINCT host_key FROM cookies WHERE host_key IS NOT NULL AND host_key != ''\").fetchall()]",
  "finally:",
  "  conn.close()",
  "out = {}",
  "for host, last_us in rows:",
  '  d = str(host).strip().lstrip(".").lower()',
  "  if not d:",
  "    continue",
  "  iso = None",
  "  if isinstance(last_us, (int, float)) and last_us > 0:",
  "    ts = (last_us / 1_000_000) - 11644473600",
  "    if ts > 0:",
  "      iso = datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()",
  "  prev = out.get(d)",
  "  if prev is None or (iso is not None and iso > prev):",
  "    out[d] = iso",
  `items = [{"domain": k, "lastUsedAt": out[k]} for k in sorted(out)[:${SHARED_BROWSER_DOMAIN_CAP}]]`,
  "print(json.dumps(items))",
].join("\n");

function serverOwnsTeamHome(sandbox: SandboxProvider, kind: string) {
  const { serverOwnsStoredTeamHome, serverHomeMount } = sandboxKindCapabilities(kind);
  if (!serverOwnsStoredTeamHome) return false;
  return !(serverHomeMount === "optional" && sandbox.describe().capabilities.persistentHome);
}

async function stopSharedBrowser(
  sandbox: SandboxProvider,
  ref: ReturnType<typeof toComputerRef>,
  screenId: string,
  context: AdapterContext,
): Promise<void> {
  let exitCode: number | undefined;
  let stderr = "";
  for await (const event of sandbox.execute(
    ref,
    { argv: ["bash", "-eu", "-c", stopBrowserCommand(screenId)], cwd: "." },
    context,
  )) {
    if (event.type === "stderr") stderr += event.data;
    if (event.type === "exit") exitCode = event.code;
  }
  if (exitCode === BROWSER_STILL_RUNNING_EXIT) {
    throw new ORPCError("CONFLICT", {
      message: "Shared browser is still running; try again in a moment",
    });
  }
  if (exitCode !== undefined && exitCode !== 0) {
    throw new Error(stderr.trim() || "Could not stop shared browser");
  }
}

export type SharedBrowserSessionDeps = {
  getComputerBot: typeof getComputerBot;
  assertNotAnotherPersonsControl: typeof assertNotAnotherPersonsControl;
  acquireBootLease: typeof acquireBootLease;
  releaseComputerExecutionLease: typeof releaseComputerExecutionLease;
  removeComputerWorkspaceDirectories: typeof removeComputerWorkspaceDirectories;
  removeAgentHomeFolders: typeof removeAgentHomeFolders;
  ownsStoredTeamHome: typeof serverOwnsTeamHome;
  teamBrowserProfileName: typeof teamBrowserProfileName;
  toComputerRef: typeof toComputerRef;
  screenLeaseIdForRun: typeof screenLeaseIdForRun;
};

const defaultOps: SharedBrowserSessionDeps = {
  getComputerBot,
  assertNotAnotherPersonsControl,
  acquireBootLease,
  releaseComputerExecutionLease,
  removeComputerWorkspaceDirectories,
  removeAgentHomeFolders,
  ownsStoredTeamHome: serverOwnsTeamHome,
  teamBrowserProfileName,
  toComputerRef,
  screenLeaseIdForRun,
};

export async function clearSharedBrowserSessions(
  deps: RouterContext["deps"],
  actor: Actor,
  botId: string,
  ops: SharedBrowserSessionDeps = defaultOps,
): Promise<{ ok: true; cleared: boolean }> {
  const bot = await ops.getComputerBot(deps, actor, botId);
  if (!bot.computer) throw new IsolationError();
  if (bot.computer.scope !== "team") {
    throw new ORPCError("BAD_REQUEST", {
      message: "Shared browser sessions only apply to the Team Computer",
    });
  }
  ops.assertNotAnotherPersonsControl(bot.computer, actor);

  const screenId = sharedTeamScreenId(actor.spaceId);
  const profileName = ops.teamBrowserProfileName(screenId);
  if (!profileName) return { ok: true, cleared: false };

  const computer = bot.computer;
  const ownsStoredHome = ops.ownsStoredTeamHome(deps.sandbox, computer.kind);

  if (computer.state !== "running" || !computer.providerRef) {
    if (!ownsStoredHome) {
      throw new ORPCError("CONFLICT", {
        message: "Start the Team Computer before clearing shared browser sessions",
      });
    }
    await ops.removeAgentHomeFolders(
      deps.home,
      computer.homeKey,
      ".browser-profiles",
      [profileName],
      deps.dataDir,
    );
    return { ok: true, cleared: true };
  }

  const runId = `clear-browser:${randomUUID()}`;
  const { lease, owned } = await ops.acquireBootLease(deps.prisma, {
    computerId: computer.id,
    runId,
    botId: bot.id,
  });
  const ctx: AdapterContext = {
    ...computerContext(actor, bot.id, "boot"),
    screenLeaseId: ops.screenLeaseIdForRun(lease, runId),
  };
  const ref = ops.toComputerRef(computer);
  try {
    await stopSharedBrowser(deps.sandbox, ref, screenId, ctx);
    await ops.removeComputerWorkspaceDirectories(
      deps.sandbox,
      ref,
      ".browser-profiles",
      [profileName],
      ctx,
    );
    if (ownsStoredHome) {
      await ops.removeAgentHomeFolders(
        deps.home,
        computer.homeKey,
        ".browser-profiles",
        [profileName],
        deps.dataDir,
      );
    }
    return { ok: true, cleared: true };
  } finally {
    if (owned) await ops.releaseComputerExecutionLease(deps.prisma, lease);
  }
}

type SharedBrowserDomain = ConnectedAccountsOverview["sharedBrowser"]["domains"][number];
type SharedBrowserOverview = ConnectedAccountsOverview["sharedBrowser"];

function parseSharedBrowserDomains(rawOutput: string): SharedBrowserDomain[] {
  const trimmed = rawOutput.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const byDomain = new Map<string, string | null>();
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const rawDomain = "domain" in entry && typeof entry.domain === "string" ? entry.domain : "";
    const domain = rawDomain.trim().replace(/^\.+/, "").toLowerCase();
    if (!domain) continue;
    const rawLastUsed =
      "lastUsedAt" in entry && typeof entry.lastUsedAt === "string" ? entry.lastUsedAt : null;
    const prev = byDomain.get(domain);
    if (prev === undefined || (rawLastUsed !== null && (prev === null || rawLastUsed > prev))) {
      byDomain.set(domain, rawLastUsed);
    }
  }
  return [...byDomain.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, SHARED_BROWSER_DOMAIN_CAP)
    .map(([domain, lastUsedAt]) => ({ domain, lastUsedAt }));
}

async function readLocalCookiesDomains(cookiesPath: string): Promise<SharedBrowserDomain[]> {
  try {
    await access(cookiesPath);
  } catch {
    return [];
  }
  try {
    const { stdout } = await execFileAsync(
      "python3",
      ["-c", COOKIE_DOMAINS_PYTHON_SCRIPT, cookiesPath],
      { timeout: CHROMIUM_COOKIES_QUERY_TIMEOUT_MS, maxBuffer: 256 * 1024 },
    );
    return parseSharedBrowserDomains(stdout);
  } catch {
    return [];
  }
}

async function readSandboxCookiesDomains(
  sandbox: SandboxProvider,
  ref: ReturnType<typeof toComputerRef>,
  cookiesRelPath: string,
  context: AdapterContext,
): Promise<SharedBrowserDomain[]> {
  try {
    let stdout = "";
    let exitCode: number | undefined;
    for await (const event of sandbox.execute(
      ref,
      {
        argv: ["python3", "-c", COOKIE_DOMAINS_PYTHON_SCRIPT, cookiesRelPath],
        cwd: ".",
        timeoutMs: CHROMIUM_COOKIES_QUERY_TIMEOUT_MS,
      },
      context,
    )) {
      if (event.type === "stdout") stdout += event.data;
      if (event.type === "exit") exitCode = event.code;
    }
    if (exitCode !== undefined && exitCode !== 0) return [];
    return parseSharedBrowserDomains(stdout);
  } catch {
    return [];
  }
}

type SharedBrowserDomainListDeps = {
  ownsStoredTeamHome: typeof serverOwnsTeamHome;
  teamBrowserProfileName: typeof teamBrowserProfileName;
  toComputerRef: typeof toComputerRef;
  resolveAgentHomePath: typeof resolveAgentHomePath;
  readLocalCookiesDomains: typeof readLocalCookiesDomains;
  readSandboxCookiesDomains: typeof readSandboxCookiesDomains;
};

const defaultListOps: SharedBrowserDomainListDeps = {
  ownsStoredTeamHome: serverOwnsTeamHome,
  teamBrowserProfileName,
  toComputerRef,
  resolveAgentHomePath,
  readLocalCookiesDomains,
  readSandboxCookiesDomains,
};

export async function listSharedBrowserDomains(
  deps: Pick<RouterContext["deps"], "prisma" | "sandbox" | "home" | "dataDir">,
  actor: Actor,
  overrides?: Partial<SharedBrowserDomainListDeps>,
): Promise<SharedBrowserOverview> {
  const ops: SharedBrowserDomainListDeps = overrides
    ? { ...defaultListOps, ...overrides }
    : defaultListOps;
  const computer = await deps.prisma.computer.findFirst({
    where: { spaceId: actor.spaceId, scope: "team" },
    select: {
      id: true,
      kind: true,
      state: true,
      providerRef: true,
      homeKey: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (!computer) {
    return {
      available: false,
      computerId: null,
      computerState: null,
      defaultBotId: null,
      domains: [],
      canClear: false,
    };
  }

  const defaultBot = await deps.prisma.bot.findFirst({
    where: { spaceId: actor.spaceId, computerId: computer.id, archivedAt: null },
    select: { id: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const defaultBotId = defaultBot?.id ?? null;
  const ownsStoredHome = ops.ownsStoredTeamHome(deps.sandbox, computer.kind);
  const canClear = Boolean(defaultBotId) && (computer.state === "running" || ownsStoredHome);

  const screenId = sharedTeamScreenId(actor.spaceId);
  const profileName = ops.teamBrowserProfileName(screenId);
  if (!profileName) {
    return {
      available: true,
      computerId: computer.id,
      computerState: computer.state,
      defaultBotId,
      domains: [],
      canClear,
    };
  }

  let domains: SharedBrowserDomain[] = [];
  if (computer.state === "running" && computer.providerRef) {
    const cookiesRelPath = path.posix.join(".browser-profiles", profileName, "Default", "Cookies");
    const ctx = computerContext(actor, defaultBotId ?? computer.id, "inspect");
    domains = await ops.readSandboxCookiesDomains(
      deps.sandbox,
      ops.toComputerRef(computer as Parameters<typeof toComputerRef>[0]),
      cookiesRelPath,
      ctx,
    );
  } else if (ownsStoredHome) {
    const homeDir = ops.resolveAgentHomePath(deps.home, computer.homeKey, deps.dataDir);
    const cookiesPath = path.join(homeDir, ".browser-profiles", profileName, "Default", "Cookies");
    domains = await ops.readLocalCookiesDomains(cookiesPath);
  }

  return {
    available: true,
    computerId: computer.id,
    computerState: computer.state,
    defaultBotId,
    domains,
    canClear,
  };
}

const BOT_BROWSER_PROFILE_PATTERN = /^chromium-bot-[0-9a-f]{32}$/;

function filterOrphanedBrowserProfiles(
  entries: readonly string[],
  keepProfiles: ReadonlySet<string>,
): string[] {
  const orphans = new Set<string>();
  for (const entry of entries) {
    const name = entry.startsWith(".browser-profiles/")
      ? entry.slice(".browser-profiles/".length)
      : entry;
    if (!BOT_BROWSER_PROFILE_PATTERN.test(name)) continue;
    if (keepProfiles.has(name)) continue;
    orphans.add(name);
  }
  return [...orphans].sort();
}

async function listLocalBrowserProfiles(profilesDir: string): Promise<string[]> {
  try {
    return await readdir(profilesDir);
  } catch {
    return [];
  }
}

async function listSandboxBrowserProfiles(
  sandbox: SandboxProvider,
  ref: ReturnType<typeof toComputerRef>,
  context: AdapterContext,
): Promise<string[]> {
  if (sandbox.workspaceDirectories) {
    return sandbox.workspaceDirectories(ref, { action: "list" }, context);
  }
  let stdout = "";
  let exitCode: number | undefined;
  for await (const event of sandbox.execute(
    ref,
    {
      argv: [
        "bash",
        "-eu",
        "-c",
        'if [ -d .browser-profiles ] && [ ! -L .browser-profiles ]; then for e in .browser-profiles/*; do if [ -e "$e" ] || [ -L "$e" ]; then printf \'%s\\n\' "$e"; fi; done; fi',
      ],
      cwd: ".",
    },
    context,
  )) {
    if (event.type === "stdout") stdout += event.data;
    if (event.type === "exit") exitCode = event.code;
  }
  if (exitCode !== undefined && exitCode !== 0) {
    throw new Error("Could not list browser profiles");
  }
  return stdout.split("\n").filter(Boolean);
}

type SweepOrphanedBrowserProfilesDeps = {
  ownsStoredTeamHome: typeof serverOwnsTeamHome;
  teamBrowserProfileName: typeof teamBrowserProfileName;
  toComputerRef: typeof toComputerRef;
  resolveAgentHomePath: typeof resolveAgentHomePath;
  removeComputerWorkspaceDirectories: typeof removeComputerWorkspaceDirectories;
  removeAgentHomeFolders: typeof removeAgentHomeFolders;
  listLocalBrowserProfiles: typeof listLocalBrowserProfiles;
  listSandboxBrowserProfiles: typeof listSandboxBrowserProfiles;
};

const defaultSweepOps: SweepOrphanedBrowserProfilesDeps = {
  ownsStoredTeamHome: serverOwnsTeamHome,
  teamBrowserProfileName,
  toComputerRef,
  resolveAgentHomePath,
  removeComputerWorkspaceDirectories,
  removeAgentHomeFolders,
  listLocalBrowserProfiles,
  listSandboxBrowserProfiles,
};

/**
 * Remove `.browser-profiles/chromium-bot-*` directories on a space's Team Computer
 * that do not correspond to any existing bot in the space (including archived bots)
 * or the space's shared team browser profile.
 */
export async function sweepOrphanedBrowserProfiles(
  deps: Pick<RouterContext["deps"], "prisma" | "sandbox" | "home" | "dataDir">,
  actor: Pick<Actor, "spaceId" | "userId">,
  overrides?: Partial<SweepOrphanedBrowserProfilesDeps>,
): Promise<{ swept: number; removed: string[] }> {
  const ops: SweepOrphanedBrowserProfilesDeps = overrides
    ? { ...defaultSweepOps, ...overrides }
    : defaultSweepOps;
  const computer = await deps.prisma.computer.findFirst({
    where: { spaceId: actor.spaceId, scope: "team" },
    select: {
      id: true,
      kind: true,
      state: true,
      providerRef: true,
      homeKey: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (!computer) return { swept: 0, removed: [] };

  const bots = await deps.prisma.bot.findMany({
    where: { spaceId: actor.spaceId },
    select: { id: true },
  });
  const keep = new Set<string>();
  const sharedProfile = ops.teamBrowserProfileName(sharedTeamScreenId(actor.spaceId));
  if (sharedProfile) keep.add(sharedProfile);
  for (const bot of bots) {
    const profile = ops.teamBrowserProfileName(bot.id);
    if (profile) keep.add(profile);
  }

  const removed = new Set<string>();
  const ownsStoredHome = ops.ownsStoredTeamHome(deps.sandbox, computer.kind);

  if (computer.state === "running" && computer.providerRef) {
    const ref = ops.toComputerRef(computer as Parameters<typeof toComputerRef>[0]);
    const ctx = computerContext(actor, computer.id, "inspect");
    const present = await ops.listSandboxBrowserProfiles(deps.sandbox, ref, ctx);
    const orphans = filterOrphanedBrowserProfiles(present, keep);
    if (orphans.length > 0) {
      await ops.removeComputerWorkspaceDirectories(
        deps.sandbox,
        ref,
        ".browser-profiles",
        orphans,
        ctx,
      );
      for (const name of orphans) removed.add(name);
    }
  }

  if (ownsStoredHome) {
    const homeDir = ops.resolveAgentHomePath(deps.home, computer.homeKey, deps.dataDir);
    const present = await ops.listLocalBrowserProfiles(path.join(homeDir, ".browser-profiles"));
    const orphans = filterOrphanedBrowserProfiles(present, keep);
    if (orphans.length > 0) {
      await ops.removeAgentHomeFolders(
        deps.home,
        computer.homeKey,
        ".browser-profiles",
        orphans,
        deps.dataDir,
      );
      for (const name of orphans) removed.add(name);
    }
  }

  const sortedRemoved = [...removed].sort();
  return { swept: sortedRemoved.length, removed: sortedRemoved };
}

export const BROWSER_PROFILE_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function sweepAllOrphanedBrowserProfiles(
  deps: Pick<RouterContext["deps"], "prisma" | "sandbox" | "home" | "dataDir">,
  options?: {
    overrides?: Partial<SweepOrphanedBrowserProfilesDeps>;
    onError?: (error: unknown) => void;
  },
): (signal: AbortSignal) => Promise<void> {
  return (signal) =>
    runAsSystem("sweep orphaned browser profiles", async () => {
      const computers = await deps.prisma.computer.findMany({
        where: { scope: "team" },
        select: { spaceId: true, userId: true },
        distinct: ["spaceId"],
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      for (const computer of computers) {
        if (signal.aborted) break;
        try {
          await sweepOrphanedBrowserProfiles(
            deps,
            { spaceId: computer.spaceId, userId: computer.userId },
            options?.overrides,
          );
        } catch (error) {
          options?.onError?.(error);
        }
      }
    });
}
