import { ORPCError } from "@orpc/server";
import { BROWSER_STILL_RUNNING_EXIT } from "@rakazo/core/node/desktop-runtime";
import { sharedTeamScreenId } from "@rakazo/core/node/shared-browser-profile";
import { describe, expect, it, vi } from "vitest";
import type { SharedBrowserSessionDeps } from "./shared-browser-sessions.js";
import { clearSharedBrowserSessions } from "./shared-browser-sessions.js";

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
