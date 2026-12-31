import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ORPCError } from "@orpc/server";
import { BROWSER_STILL_RUNNING_EXIT } from "@rakazo/core/node/desktop-runtime";
import { sharedTeamScreenId } from "@rakazo/core/node/shared-browser-profile";
import { describe, expect, it, vi } from "vitest";
import type { SharedBrowserSessionDeps } from "./shared-browser-sessions.js";
import {
  clearSharedBrowserSessions,
  listSharedBrowserDomains,
  sweepAllOrphanedBrowserProfiles,
  sweepOrphanedBrowserProfiles,
} from "./shared-browser-sessions.js";

const actor = { userId: "user-1", spaceId: "space-1", email: "a@example.com" } as const;

function makeOps(overrides?: Partial<SharedBrowserSessionDeps>): SharedBrowserSessionDeps {
  return {
    getComputerBot: vi.fn(),
    assertNotAnotherPersonsControl: vi.fn(),
    acquireBootLease: vi.fn(async () => ({
      lease: { id: "lease-1" } as never,
      owned: true,
    })),
    releaseComputerExecutionLease: vi.fn(async () => undefined),
    removeComputerWorkspaceDirectories: vi.fn(async () => undefined),
    removeAgentHomeFolders: vi.fn(async () => undefined),
    ownsStoredTeamHome: vi.fn(() => true),
    teamBrowserProfileName: vi.fn(() => "chromium-bot-0123456789abcdef0123456789abcdef"),
    toComputerRef: vi.fn(
      (computer) => ({ id: computer.id, providerRef: computer.providerRef }) as never,
    ),
    screenLeaseIdForRun: vi.fn((_lease, runId) => `lease:${runId}`),
    ...overrides,
  };
}

function makeDeps(
  executeEvents: Array<{ type: "exit"; code: number } | { type: "stderr"; data: string }> = [
    { type: "exit", code: 0 },
  ],
) {
  const execute = vi.fn(async function* () {
    for (const event of executeEvents) yield event;
  });
  return {
    prisma: {},
    home: { kind: "home" },
    dataDir: "/tmp/rakazo-test",
    sandbox: { execute },
  };
}

describe("clearSharedBrowserSessions", () => {
  it("rejects non-team computers", async () => {
    const ops = makeOps({
      getComputerBot: vi.fn(async () => ({
        id: "bot-1",
        computer: {
          id: "comp-1",
          scope: "dedicated",
          kind: "docker",
          state: "running",
          providerRef: "ref-1",
          homeKey: "home-1",
        },
      })) as never,
    });
    await expect(
      clearSharedBrowserSessions(makeDeps() as never, actor as never, "bot-1", ops),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(ops.acquireBootLease).not.toHaveBeenCalled();
  });

  it("stops the shared browser, clears live and stored profiles, and releases the lease", async () => {
    const ops = makeOps({
      getComputerBot: vi.fn(async () => ({
        id: "bot-1",
        computer: {
          id: "comp-1",
          scope: "team",
          kind: "docker",
          state: "running",
          providerRef: "ref-1",
          homeKey: "home-1",
        },
      })) as never,
    });
    const deps = makeDeps();

    const result = await clearSharedBrowserSessions(deps as never, actor as never, "bot-1", ops);

    expect(result).toEqual({ ok: true, cleared: true });
    expect(ops.assertNotAnotherPersonsControl).toHaveBeenCalledTimes(1);
    expect(ops.teamBrowserProfileName).toHaveBeenCalledWith(sharedTeamScreenId("space-1"));
    expect(ops.acquireBootLease).toHaveBeenCalledTimes(1);
    expect(deps.sandbox.execute).toHaveBeenCalledTimes(1);
    expect(ops.removeComputerWorkspaceDirectories).toHaveBeenCalledWith(
      deps.sandbox,
      { id: "comp-1", providerRef: "ref-1" },
      ".browser-profiles",
      ["chromium-bot-0123456789abcdef0123456789abcdef"],
      expect.objectContaining({ botId: "bot-1" }),
    );
    expect(ops.removeAgentHomeFolders).toHaveBeenCalledWith(
      deps.home,
      "home-1",
      ".browser-profiles",
      ["chromium-bot-0123456789abcdef0123456789abcdef"],
      "/tmp/rakazo-test",
    );
    expect(ops.releaseComputerExecutionLease).toHaveBeenCalledWith(deps.prisma, {
      id: "lease-1",
    });
  });

  it("returns CONFLICT and releases the lease if the shared browser stays running", async () => {
    const ops = makeOps({
      getComputerBot: vi.fn(async () => ({
        id: "bot-1",
        computer: {
          id: "comp-1",
          scope: "team",
          kind: "docker",
          state: "running",
          providerRef: "ref-1",
          homeKey: "home-1",
        },
      })) as never,
    });
    const deps = makeDeps([{ type: "exit", code: BROWSER_STILL_RUNNING_EXIT }]);

    await expect(
      clearSharedBrowserSessions(deps as never, actor as never, "bot-1", ops),
    ).rejects.toBeInstanceOf(ORPCError);
    expect(ops.removeComputerWorkspaceDirectories).not.toHaveBeenCalled();
    expect(ops.releaseComputerExecutionLease).toHaveBeenCalledWith(deps.prisma, {
      id: "lease-1",
    });
  });

  it("clears the stored home directly when stopped and server owns the home", async () => {
    const ops = makeOps({
      getComputerBot: vi.fn(async () => ({
        id: "bot-1",
        computer: {
          id: "comp-1",
          scope: "team",
          kind: "docker",
          state: "stopped",
          providerRef: null,
          homeKey: "home-1",
        },
      })) as never,
    });
    const deps = makeDeps();

    const result = await clearSharedBrowserSessions(deps as never, actor as never, "bot-1", ops);

    expect(result).toEqual({ ok: true, cleared: true });
    expect(ops.acquireBootLease).not.toHaveBeenCalled();
    expect(ops.removeAgentHomeFolders).toHaveBeenCalledTimes(1);
  });

  it("rejects stopped computers when the server does not own the stored home", async () => {
    const ops = makeOps({
      ownsStoredTeamHome: vi.fn(() => false),
      getComputerBot: vi.fn(async () => ({
        id: "bot-1",
        computer: {
          id: "comp-1",
          scope: "team",
          kind: "desktop",
          state: "stopped",
          providerRef: null,
          homeKey: "home-1",
        },
      })) as never,
    });

    await expect(
      clearSharedBrowserSessions(makeDeps() as never, actor as never, "bot-1", ops),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(ops.removeAgentHomeFolders).not.toHaveBeenCalled();
  });
});

describe("listSharedBrowserDomains", () => {
  it("returns available: false when no Team Computer exists in the space", async () => {
    const deps = {
      prisma: {
        computer: { findFirst: vi.fn(async () => null) },
        bot: { findFirst: vi.fn() },
      },
      sandbox: { execute: vi.fn() },
      home: {},
      dataDir: "/tmp/rakazo-test",
    };

    const result = await listSharedBrowserDomains(deps as never, actor as never);
    expect(result).toEqual({
      available: false,
      computerId: null,
      computerState: null,
      defaultBotId: null,
      domains: [],
      canClear: false,
    });
  });

  it("reads only normalized domain names from a stored Cookies SQLite DB and never exposes cookie values", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "rakazo-cookies-test-"));
    try {
      const profileName = "chromium-bot-0123456789abcdef0123456789abcdef";
      const profileDir = path.join(tempDir, ".browser-profiles", profileName, "Default");
      mkdirSync(profileDir, { recursive: true });
      const cookiesPath = path.join(profileDir, "Cookies");

      // Create a Chromium-like Cookies SQLite DB containing sensitive values that must never leak.
      execFileSync("python3", [
        "-c",
        [
          "import sqlite3, sys",
          "conn = sqlite3.connect(sys.argv[1])",
          "conn.execute('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, last_access_utc INTEGER)')",
          "conn.execute(\"INSERT INTO cookies VALUES ('.github.com', 'user_session', 'SUPER_SECRET_COOKIE_1', X'deadbeef', 13380000000000000)\")",
          "conn.execute(\"INSERT INTO cookies VALUES ('github.com', 'logged_in', 'SUPER_SECRET_COOKIE_2', X'cafebabe', 13380000100000000)\")",
          "conn.execute(\"INSERT INTO cookies VALUES ('.Linear.app', 'sid', 'SECRET_LINEAR', X'0102', 0)\")",
          "conn.commit()",
          "conn.close()",
        ].join("\n"),
        cookiesPath,
      ]);

      const deps = {
        prisma: {
          computer: {
            findFirst: vi.fn(async () => ({
              id: "comp-1",
              kind: "docker",
              state: "stopped",
              providerRef: null,
              homeKey: "home-1",
            })),
          },
          bot: {
            findFirst: vi.fn(async () => ({ id: "bot-1" })),
          },
        },
        sandbox: { execute: vi.fn() },
        home: {},
        dataDir: tempDir,
      };
      const result = await listSharedBrowserDomains(deps as never, actor as never, {
        ownsStoredTeamHome: () => true,
        teamBrowserProfileName: () => profileName,
        resolveAgentHomePath: () => tempDir,
      });

      expect(result.available).toBe(true);
      expect(result.computerId).toBe("comp-1");
      expect(result.computerState).toBe("stopped");
      expect(result.defaultBotId).toBe("bot-1");
      expect(result.canClear).toBe(true);
      expect(result.domains).toEqual([
        { domain: "github.com", lastUsedAt: expect.any(String) },
        { domain: "linear.app", lastUsedAt: null },
      ]);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("SUPER_SECRET_COOKIE");
      expect(serialized).not.toContain("SECRET_LINEAR");
      expect(serialized).not.toContain("user_session");
      expect(serialized).not.toContain("logged_in");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("queries sandbox when the Team Computer is running and degrades cleanly on error", async () => {
    const readSandboxCookiesDomains = vi.fn(async () => [
      { domain: "github.com", lastUsedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const deps = {
      prisma: {
        computer: {
          findFirst: vi.fn(async () => ({
            id: "comp-1",
            kind: "docker",
            state: "running",
            providerRef: "ref-1",
            homeKey: "home-1",
          })),
        },
        bot: {
          findFirst: vi.fn(async () => ({ id: "bot-1" })),
        },
      },
      sandbox: { execute: vi.fn() },
      home: {},
      dataDir: "/tmp/rakazo-test",
    };

    const result = await listSharedBrowserDomains(deps as never, actor as never, {
      ownsStoredTeamHome: () => true,
      teamBrowserProfileName: () => "chromium-bot-0123456789abcdef0123456789abcdef",
      toComputerRef: (computer) => ({ id: "comp-1", providerRef: computer.providerRef }) as never,
      resolveAgentHomePath: () => "/tmp/rakazo-test",
      readLocalCookiesDomains: vi.fn(async () => []),
      readSandboxCookiesDomains,
    });

    expect(result).toEqual({
      available: true,
      computerId: "comp-1",
      computerState: "running",
      defaultBotId: "bot-1",
      domains: [{ domain: "github.com", lastUsedAt: "2026-01-01T00:00:00.000Z" }],
      canClear: true,
    });
    expect(readSandboxCookiesDomains).toHaveBeenCalledTimes(1);
  });

  it("returns empty domains and canClear: false when stopped without server-owned home", async () => {
    const deps = {
      prisma: {
        computer: {
          findFirst: vi.fn(async () => ({
            id: "comp-1",
            kind: "desktop",
            state: "stopped",
            providerRef: null,
            homeKey: "home-1",
          })),
        },
        bot: {
          findFirst: vi.fn(async () => ({ id: "bot-1" })),
        },
      },
      sandbox: { execute: vi.fn() },
      home: {},
      dataDir: "/tmp/rakazo-test",
    };

    const result = await listSharedBrowserDomains(deps as never, actor as never, {
      ownsStoredTeamHome: () => false,
      teamBrowserProfileName: () => "chromium-bot-0123456789abcdef0123456789abcdef",
      toComputerRef: vi.fn() as never,
      resolveAgentHomePath: vi.fn() as never,
      readLocalCookiesDomains: vi.fn(async () => []),
      readSandboxCookiesDomains: vi.fn(async () => []),
    });

    expect(result).toEqual({
      available: true,
      computerId: "comp-1",
      computerState: "stopped",
      defaultBotId: "bot-1",
      domains: [],
      canClear: false,
    });
  });
});

describe("sweepOrphanedBrowserProfiles", () => {
  const sharedProfile = "chromium-bot-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const activeProfile = "chromium-bot-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const orphanProfile = "chromium-bot-cccccccccccccccccccccccccccccccc";

  const makeSweepProfileName = (id: string) => {
    if (id === sharedTeamScreenId("space-1")) return sharedProfile;
    if (id === "bot-1") return activeProfile;
    return null;
  };

  it("returns zero swept when no Team Computer exists", async () => {
    const deps = {
      prisma: {
        computer: { findFirst: vi.fn(async () => null) },
        bot: { findMany: vi.fn() },
      },
      sandbox: { execute: vi.fn() },
      home: {},
      dataDir: "/tmp/rakazo-test",
    };

    const result = await sweepOrphanedBrowserProfiles(deps as never, actor as never);
    expect(result).toEqual({ swept: 0, removed: [] });
    expect(deps.prisma.bot.findMany).not.toHaveBeenCalled();
  });

  it("removes only orphaned chromium-bot-* profiles and preserves shared, active, and non-bot directories", async () => {
    const removeComputerWorkspaceDirectories = vi.fn(async () => undefined);
    const removeAgentHomeFolders = vi.fn(async () => undefined);
    const deps = {
      prisma: {
        computer: {
          findFirst: vi.fn(async () => ({
            id: "comp-1",
            kind: "docker",
            state: "running",
            providerRef: "ref-1",
            homeKey: "home-1",
          })),
        },
        bot: {
          findMany: vi.fn(async () => [{ id: "bot-1" }]),
        },
      },
      sandbox: { execute: vi.fn() },
      home: { kind: "home" },
      dataDir: "/tmp/rakazo-test",
    };

    const result = await sweepOrphanedBrowserProfiles(deps as never, actor as never, {
      ownsStoredTeamHome: () => true,
      teamBrowserProfileName: makeSweepProfileName,
      toComputerRef: (computer) => ({ id: "comp-1", providerRef: computer.providerRef }) as never,
      resolveAgentHomePath: () => "/tmp/rakazo-home",
      removeComputerWorkspaceDirectories,
      removeAgentHomeFolders,
      listSandboxBrowserProfiles: vi.fn(async () => [
        "bots/bot-1",
        ".browser-profiles/chromium",
        `.browser-profiles/${sharedProfile}`,
        `.browser-profiles/${activeProfile}`,
        `.browser-profiles/${orphanProfile}`,
        ".browser-profiles/chromium-screen-2",
      ]),
      listLocalBrowserProfiles: vi.fn(async () => [
        "chromium",
        sharedProfile,
        activeProfile,
        orphanProfile,
        "not-a-bot-dir",
      ]),
    });

    expect(result).toEqual({ swept: 1, removed: [orphanProfile] });
    expect(removeComputerWorkspaceDirectories).toHaveBeenCalledWith(
      deps.sandbox,
      { id: "comp-1", providerRef: "ref-1" },
      ".browser-profiles",
      [orphanProfile],
      expect.objectContaining({ botId: "comp-1" }),
    );
    expect(removeAgentHomeFolders).toHaveBeenCalledWith(
      deps.home,
      "home-1",
      ".browser-profiles",
      [orphanProfile],
      "/tmp/rakazo-test",
    );
  });

  it("sweeps stored home directly when the computer is stopped and server owns the home", async () => {
    const removeComputerWorkspaceDirectories = vi.fn(async () => undefined);
    const removeAgentHomeFolders = vi.fn(async () => undefined);
    const listSandboxBrowserProfiles = vi.fn(async () => []);
    const tempDir = mkdtempSync(path.join(tmpdir(), "rakazo-sweep-test-"));
    try {
      const profilesDir = path.join(tempDir, ".browser-profiles");
      mkdirSync(path.join(profilesDir, sharedProfile), { recursive: true });
      mkdirSync(path.join(profilesDir, activeProfile), { recursive: true });
      mkdirSync(path.join(profilesDir, orphanProfile), { recursive: true });
      mkdirSync(path.join(profilesDir, "chromium"), { recursive: true });

      const deps = {
        prisma: {
          computer: {
            findFirst: vi.fn(async () => ({
              id: "comp-1",
              kind: "docker",
              state: "stopped",
              providerRef: null,
              homeKey: "home-1",
            })),
          },
          bot: {
            findMany: vi.fn(async () => [{ id: "bot-1" }]),
          },
        },
        sandbox: { execute: vi.fn() },
        home: { kind: "home" },
        dataDir: tempDir,
      };

      const result = await sweepOrphanedBrowserProfiles(deps as never, actor as never, {
        ownsStoredTeamHome: () => true,
        teamBrowserProfileName: makeSweepProfileName,
        resolveAgentHomePath: () => tempDir,
        removeComputerWorkspaceDirectories,
        removeAgentHomeFolders,
        listSandboxBrowserProfiles,
      });

      expect(result).toEqual({ swept: 1, removed: [orphanProfile] });
      expect(listSandboxBrowserProfiles).not.toHaveBeenCalled();
      expect(removeComputerWorkspaceDirectories).not.toHaveBeenCalled();
      expect(removeAgentHomeFolders).toHaveBeenCalledWith(
        deps.home,
        "home-1",
        ".browser-profiles",
        [orphanProfile],
        tempDir,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("sweepAllOrphanedBrowserProfiles", () => {
  it("sweeps each space with a team computer and isolates per-space errors", async () => {
    const seenSpaces: string[] = [];
    const onError = vi.fn();
    const deps = {
      prisma: {
        computer: {
          findMany: vi.fn(async () => [
            { spaceId: "space-fail", userId: "user-1" },
            { spaceId: "space-ok", userId: "user-2" },
          ]),
          findFirst: vi.fn(async ({ where }: { where: { spaceId: string } }) => {
            seenSpaces.push(where.spaceId);
            if (where.spaceId === "space-fail") throw new Error("sandbox unreachable");
            return null;
          }),
        },
        bot: { findMany: vi.fn(async () => []) },
      },
      sandbox: { execute: vi.fn() },
      home: {},
      dataDir: "/tmp/rakazo-test",
    };

    await sweepAllOrphanedBrowserProfiles(deps as never, { onError })(new AbortController().signal);
    expect(deps.prisma.computer.findMany).toHaveBeenCalledWith({
      where: { scope: "team" },
      select: { spaceId: true, userId: true },
      distinct: ["spaceId"],
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(seenSpaces).toEqual(["space-fail", "space-ok"]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "sandbox unreachable" }),
    );
  });

  it("stops iterating spaces when the abort signal is already aborted", async () => {
    const findFirst = vi.fn(async () => null);
    const deps = {
      prisma: {
        computer: {
          findMany: vi.fn(async () => [
            { spaceId: "space-1", userId: "user-1" },
            { spaceId: "space-2", userId: "user-2" },
          ]),
          findFirst,
        },
        bot: { findMany: vi.fn(async () => []) },
      },
      sandbox: { execute: vi.fn() },
      home: {},
      dataDir: "/tmp/rakazo-test",
    };

    const controller = new AbortController();
    controller.abort();
    await sweepAllOrphanedBrowserProfiles(deps as never)(controller.signal);
    expect(findFirst).not.toHaveBeenCalled();
  });
});
