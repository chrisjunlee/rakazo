import {
  SandboxUnavailableError,
  WorkspaceTooLargeError,
} from "@rakazo/adapter-kit";
import { ComputerBusyError } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import {
  COMPUTER_BUSY_ERROR,
  COMPUTER_TEAM_REQUIRES_DEDICATED_ERROR,
} from "@rakazo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { prepareComputerBootForTargetDrift } from "./computer-control.js";
import { switchBotComputerMachine } from "./computer-machine-switch.js";

const mocks = {
  acquireComputerExecutionLease: vi.fn(),
  releaseComputerExecutionLease: vi.fn(),
  checkpointAndStopComputer: vi.fn(),
  provisionComputer: vi.fn(),
  scheduleComputerSleep: vi.fn(),
  refreshComputerProvider: vi.fn(),
  getBot: vi.fn(),
  assertCanChangeBot: vi.fn(),
  assertCanChangeLockedBot: vi.fn(),
  ensureComputerRecord: vi.fn(),
  recordComputerRunEnd: vi.fn(),
  computerStatus: vi.fn(),
  otherActiveRunOnComputer: vi.fn(),
  assertNotAnotherPersonsControl: vi.fn(),
};

const testOps = {
  getBot: mocks.getBot,
  assertCanChangeBot: mocks.assertCanChangeBot,
  assertCanChangeLockedBot: mocks.assertCanChangeLockedBot,
  ensureComputerRecord: mocks.ensureComputerRecord,
  recordComputerRunEnd: mocks.recordComputerRunEnd,
  acquireLease: mocks.acquireComputerExecutionLease,
  releaseLease: mocks.releaseComputerExecutionLease,
  checkpointAndStop: mocks.checkpointAndStopComputer,
  provision: mocks.provisionComputer,
  refreshProvider: mocks.refreshComputerProvider,
  scheduleSleep: mocks.scheduleComputerSleep,
  status: mocks.computerStatus,
  otherActiveRun: mocks.otherActiveRunOnComputer,
  assertControl: mocks.assertNotAnotherPersonsControl,
};

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "owner@example.test",
  isDeploymentOwner: true,
};

interface MockMachine {
  id: string;
  providerKind: string;
  isDefault: boolean;
}

interface MockBotState {
  id: string;
  spaceId: string;
  userId: string;
  name: string;
  computerId: string | null;
  computerMachineId: string | null;
  computerOverrides: Record<string, string> | null;
}

interface MockComputerState {
  id: string;
  spaceId: string;
  userId: string;
  scope: string;
  homeKey: string;
  homeRevision: string;
  homeRevisionAt: Date | null;
  kind: string;
  machineId: string | null;
  appliedOverridesDigest: string | null;
  providerRef: string | null;
  state: string;
  controlHolder: string;
  controlLeaseId: string | null;
  controlLeaseExpiresAt: Date | null;
  controlBotId: string | null;
  controlUserId: string | null;
  ownConnection: boolean;
}

function createHarness(initial: {
  bot: MockBotState;
  computer: MockComputerState | null;
  machines?: MockMachine[];
  primaryProvider?: string;
}) {
  const botState: MockBotState = { ...initial.bot };
  const computerState: MockComputerState | null = initial.computer
    ? { ...initial.computer }
    : null;
  const machines = new Map<string, MockMachine>(
    (initial.machines ?? []).map((m) => [m.id, m]),
  );
  const events: string[] = [];

  const sandbox = {
    describe: () => ({ id: initial.primaryProvider ?? "docker" }),
    destroy: vi.fn(async () => {
      events.push("destroy");
    }),
    releaseScreen: vi.fn(async () => {
      events.push("releaseScreen");
    }),
  };

  const prisma = {
    deploymentComputerMachine: {
      findFirst: vi.fn(async () => {
        for (const m of machines.values()) if (m.isDefault) return m;
        return null;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        return machines.get(where.id) ?? null;
      }),
    },
    bot: {
      update: vi.fn(
        async ({
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          events.push("bot.update");
          if ("computerId" in data) botState.computerId = data.computerId as string;
          if ("computerMachineId" in data) {
            botState.computerMachineId = data.computerMachineId as string | null;
          }
          if ("computerOverrides" in data) {
            const raw = data.computerOverrides;
            botState.computerOverrides =
              raw && typeof raw === "object" && !("toJSON" in raw)
                ? (raw as Record<string, string>)
                : null;
          }
          return { ...botState };
        },
      ),
    },
    computer: {
      findUnique: vi.fn(async () => (computerState ? { ...computerState } : null)),
      update: vi.fn(
        async ({
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          events.push("computer.update");
          if (!computerState) throw new Error("missing computer");
          Object.assign(computerState, data);
          return { ...computerState };
        },
      ),
    },
    $transaction: vi.fn(async (arg: unknown) => {
      if (typeof arg === "function") {
        return arg(prisma);
      }
      if (Array.isArray(arg)) {
        return Promise.all(arg);
      }
      throw new Error("unexpected $transaction arg");
    }),
  };

  mocks.getBot.mockImplementation(async () => ({
    ...botState,
    computer: computerState ? { ...computerState } : null,
  }));

  const publishSpaceChange = vi.fn(async () => undefined);
  const deps = {
    prisma,
    sandbox,
    home: {},
    jobs: { enqueue: vi.fn(async () => undefined) },
    events: { publishSpaceChange },
    env: {
      sandboxProvider: initial.primaryProvider ?? "docker",
      envSandboxMachines: [
        {
          kind: "docker",
          name: "Local Docker",
          displayName: "Docker",
          locality: "local",
          hostAddress: null,
          defaults: {},
          supportsResourceOverrides: false,
          supportsVpn: true,
        },
      ],
    },
  } as unknown as RouterDeps;

  return { deps, botState, computerState, sandbox, events, publishSpaceChange };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertCanChangeBot.mockResolvedValue(undefined);
  mocks.assertCanChangeLockedBot.mockResolvedValue({});
  mocks.assertNotAnotherPersonsControl.mockReturnValue(undefined);
  mocks.otherActiveRunOnComputer.mockResolvedValue(null);
  mocks.acquireComputerExecutionLease.mockResolvedValue({
    computerId: "cmp-1",
    botId: "bot-1",
    runId: "switch:1",
    fence: 1,
  });
  mocks.releaseComputerExecutionLease.mockResolvedValue(undefined);
  mocks.checkpointAndStopComputer.mockResolvedValue("stopped");
  mocks.provisionComputer.mockResolvedValue({
    kind: "incus",
    botId: "home-1",
    providerRef: "new-ref",
  });
  mocks.refreshComputerProvider.mockResolvedValue(undefined);
  mocks.recordComputerRunEnd.mockResolvedValue(undefined);
  mocks.computerStatus.mockResolvedValue({
    botId: "bot-1",
    kind: "incus",
    state: "running",
    scope: "dedicated",
    controlHolder: "none",
    homeRevision: "rev-2",
    controlledByOther: false,
    takeoverRequested: false,
    busyBotName: null,
  });
  mocks.ensureComputerRecord.mockResolvedValue({ id: "cmp-dedicated" });
});

describe("switchBotComputerMachine", () => {
  it("saves immediately without migration for a never-booted bot", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: null,
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "empty",
        homeRevisionAt: null,
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: null,
        providerRef: null,
        state: "stopped",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4", memoryLimit: "8GiB" },
      mode: "switch_now",
    }, testOps);

    expect(result).toEqual({
      status: "saved",
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4", memoryLimit: "8GiB" },
    });
    expect(h.botState.computerMachineId).toBe("cm_m4");
    expect(h.botState.computerOverrides).toEqual({ cpuLimit: "4", memoryLimit: "8GiB" });
    expect(h.computerState?.kind).toBe("incus");
    expect(h.computerState?.machineId).toBe("cm_m4");
    expect(mocks.checkpointAndStopComputer).not.toHaveBeenCalled();
    expect(mocks.provisionComputer).not.toHaveBeenCalled();
  });

  it("saves immediately when bot has no computer record yet", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: null,
        computerMachineId: null,
        computerOverrides: null,
      },
      computer: null,
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "2" },
      mode: "next_start",
    }, testOps);

    expect(result).toEqual({
      status: "saved",
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "2" },
    });
    expect(h.botState.computerMachineId).toBe("cm_m4");
  });

  it("rejects team-mode bot picking a specific machine without enableDedicatedIfTeam", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "TeamBot",
        computerId: "cmp-team",
        computerMachineId: null,
        computerOverrides: null,
      },
      computer: {
        id: "cmp-team",
        spaceId: "space-1",
        userId: "user-1",
        scope: "team",
        homeKey: "home-team",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: null,
        providerRef: "team-ctr",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    await expect(
      switchBotComputerMachine(h.deps, actor, {
        botId: "bot-1",
        machineId: "cm_m4",
        mode: "switch_now",
      }, testOps),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { code: COMPUTER_TEAM_REQUIRES_DEDICATED_ERROR },
    });

    expect(h.botState.computerMachineId).toBeNull();
    expect(h.botState.computerId).toBe("cmp-team");
    expect(mocks.ensureComputerRecord).not.toHaveBeenCalled();
  });

  it("atomically promotes team-mode bot to dedicated when enableDedicatedIfTeam is true", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "TeamBot",
        computerId: "cmp-team",
        computerMachineId: null,
        computerOverrides: null,
      },
      computer: {
        id: "cmp-team",
        spaceId: "space-1",
        userId: "user-1",
        scope: "team",
        homeKey: "home-team",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: null,
        providerRef: "team-ctr",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4" },
      mode: "switch_now",
      enableDedicatedIfTeam: true,
    }, testOps);

    expect(result).toEqual({
      status: "saved",
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4" },
      promotedToDedicated: true,
    });
    expect(mocks.ensureComputerRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        mode: "dedicated",
        botId: "bot-1",
        kind: "incus",
      }),
    );
    expect(h.botState.computerId).toBe("cmp-dedicated");
    expect(h.botState.computerMachineId).toBe("cm_m4");
    expect(h.publishSpaceChange).toHaveBeenCalledWith("space-1", "browserRouting");
    expect(mocks.checkpointAndStopComputer).not.toHaveBeenCalled();
  });

  it("rejects unsupported resource overrides for the target provider", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: null,
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "empty",
        homeRevisionAt: null,
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: null,
        providerRef: null,
        state: "stopped",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
    });

    await expect(
      switchBotComputerMachine(h.deps, actor, {
        botId: "bot-1",
        machineId: "env:docker",
        overrides: { cpuLimit: "4" },
        mode: "next_start",
      }, testOps),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("defers target change without clearing providerRef in next_start mode", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "env:docker",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: "none",
        providerRef: "docker-ctr-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4" },
      mode: "next_start",
    }, testOps);

    expect(result).toEqual({
      status: "pending_restart",
      botId: "bot-1",
      computerId: "cmp-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4" },
    });
    expect(h.botState.computerMachineId).toBe("cm_m4");
    expect(h.computerState?.providerRef).toBe("docker-ctr-1");
    expect(h.computerState?.machineId).toBe("env:docker");
  });

  it("switches Docker -> Incus now by saving, resetting providerRef, destroying old, and provisioning new", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "env:docker",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: "none",
        providerRef: "docker-ctr-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    mocks.checkpointAndStopComputer.mockImplementation(async () => {
      h.events.push("checkpointAndStop");
      return "stopped";
    });
    mocks.provisionComputer.mockImplementation(async () => {
      h.events.push("provision");
      return { kind: "incus", botId: "home-1", providerRef: "incus-ctr-1" };
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4", memoryLimit: "8GiB" },
      mode: "switch_now",
    }, testOps);

    expect(result.status).toBe("switched");
    if (result.status === "switched") {
      expect(result.machineId).toBe("cm_m4");
      expect(result.overrides).toEqual({ cpuLimit: "4", memoryLimit: "8GiB" });
      expect(result.usedLastSavedFallback).toBeUndefined();
    }
    expect(h.botState.computerMachineId).toBe("cm_m4");
    expect(h.computerState?.kind).toBe("incus");
    expect(h.computerState?.machineId).toBe("cm_m4");
    expect(h.computerState?.providerRef).toBeNull();
    expect(h.events.indexOf("checkpointAndStop")).toBeLessThan(
      h.events.indexOf("bot.update"),
    );
    expect(h.events.indexOf("bot.update")).toBeLessThan(h.events.indexOf("destroy"));
    expect(h.events.indexOf("destroy")).toBeLessThan(h.events.indexOf("provision"));
    expect(mocks.refreshComputerProvider).toHaveBeenCalledWith(h.sandbox);
    expect(mocks.releaseComputerExecutionLease).toHaveBeenCalledOnce();
    expect(mocks.scheduleComputerSleep).toHaveBeenCalledWith(h.deps.jobs, "cmp-1");
  });

  it("switches Incus -> Incus with new resource overrides", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: { cpuLimit: "2" },
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-3",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "incus",
        machineId: "cm_m4",
        appliedOverridesDigest: "old-digest",
        providerRef: "incus-m4-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [
        { id: "cm_m4", providerKind: "incus", isDefault: false },
        { id: "cm_linux", providerKind: "incus", isDefault: false },
      ],
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "cm_linux",
      overrides: { cpuLimit: "8", memoryLimit: "16GiB" },
      mode: "switch_now",
    }, testOps);

    expect(result.status).toBe("switched");
    expect(h.botState.computerMachineId).toBe("cm_linux");
    expect(h.botState.computerOverrides).toEqual({ cpuLimit: "8", memoryLimit: "16GiB" });
    expect(h.computerState?.machineId).toBe("cm_linux");
    expect(h.sandbox.destroy).toHaveBeenCalledOnce();
  });

  it("rejects with COMPUTER_BUSY when execution lease is held by an active run", async () => {
    mocks.acquireComputerExecutionLease.mockRejectedValueOnce(new ComputerBusyError());
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "env:docker",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: "none",
        providerRef: "docker-ctr-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    await expect(
      switchBotComputerMachine(h.deps, actor, {
        botId: "bot-1",
        machineId: "cm_m4",
        mode: "switch_now",
      }, testOps),
    ).rejects.toMatchObject({ code: COMPUTER_BUSY_ERROR });
    expect(h.botState.computerMachineId).toBe("env:docker");
    expect(h.computerState?.providerRef).toBe("docker-ctr-1");
  });

  it("aborts without mutating bot when old host is unreachable and returns save_failed", async () => {
    const savedAt = new Date("2026-12-29T10:30:00.000Z");
    mocks.checkpointAndStopComputer.mockRejectedValueOnce(
      new SandboxUnavailableError({ cause: new Error("M4 offline") }),
    );
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-7",
        homeRevisionAt: savedAt,
        kind: "incus",
        machineId: "cm_m4",
        appliedOverridesDigest: "none",
        providerRef: "incus-m4-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "env:docker",
      overrides: null,
      mode: "switch_now",
    }, testOps);

    expect(result).toEqual({
      status: "save_failed",
      botId: "bot-1",
      computerId: "cmp-1",
      reason: "unavailable",
      lastSavedAt: savedAt.toISOString(),
      canFallbackToLastSaved: true,
    });
    expect(h.botState.computerMachineId).toBe("cm_m4");
    expect(h.computerState?.providerRef).toBe("incus-m4-1");
    expect(mocks.provisionComputer).not.toHaveBeenCalled();
    expect(h.sandbox.destroy).not.toHaveBeenCalled();
    expect(mocks.releaseComputerExecutionLease).toHaveBeenCalledOnce();
  });

  it("aborts with reason too_large when workspace exceeds save limit", async () => {
    mocks.checkpointAndStopComputer.mockRejectedValueOnce(new WorkspaceTooLargeError("bytes"));
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-2",
        homeRevisionAt: new Date("2026-12-29T11:00:00.000Z"),
        kind: "incus",
        machineId: "cm_m4",
        appliedOverridesDigest: "none",
        providerRef: "incus-m4-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "env:docker",
      mode: "switch_now",
    }, testOps);

    expect(result).toMatchObject({
      status: "save_failed",
      reason: "too_large",
      canFallbackToLastSaved: true,
    });
    expect(h.botState.computerMachineId).toBe("cm_m4");
  });

  it("proceeds on explicit allowLastSavedFallback=true without blocking on unreachable old host", async () => {
    mocks.checkpointAndStopComputer.mockRejectedValueOnce(
      new SandboxUnavailableError({ cause: new Error("M4 offline") }),
    );
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-7",
        homeRevisionAt: new Date("2026-12-29T10:30:00.000Z"),
        kind: "incus",
        machineId: "cm_m4",
        appliedOverridesDigest: "none",
        providerRef: "incus-m4-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "env:docker",
      overrides: null,
      mode: "switch_now",
      allowLastSavedFallback: true,
    }, testOps);

    expect(result.status).toBe("switched");
    if (result.status === "switched") {
      expect(result.usedLastSavedFallback).toBe(true);
      expect(result.machineId).toBe("env:docker");
    }
    expect(h.botState.computerMachineId).toBe("env:docker");
    expect(h.computerState?.kind).toBe("docker");
    expect(h.computerState?.providerRef).toBeNull();
    expect(h.sandbox.destroy).not.toHaveBeenCalled();
    expect(mocks.provisionComputer).toHaveBeenCalledOnce();
  });

  it("refuses allowLastSavedFallback=true when homeRevision is empty", async () => {
    mocks.checkpointAndStopComputer.mockRejectedValueOnce(
      new SandboxUnavailableError({ cause: new Error("M4 offline") }),
    );
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "empty",
        homeRevisionAt: null,
        kind: "incus",
        machineId: "cm_m4",
        appliedOverridesDigest: "none",
        providerRef: "incus-m4-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
    });

    const result = await switchBotComputerMachine(h.deps, actor, {
      botId: "bot-1",
      machineId: "env:docker",
      mode: "switch_now",
      allowLastSavedFallback: true,
    }, testOps);

    expect(result).toMatchObject({
      status: "save_failed",
      canFallbackToLastSaved: false,
      lastSavedAt: null,
    });
    expect(h.botState.computerMachineId).toBe("cm_m4");
    expect(mocks.provisionComputer).not.toHaveBeenCalled();
  });
});

describe("prepareComputerBootForTargetDrift", () => {
  it("resets stale providerRef on machineId drift for a stopped computer", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: "none",
        providerRef: "docker-ctr-1",
        state: "stopped",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    const drifted = await prepareComputerBootForTargetDrift(h.deps, actor, {
      ...h.botState,
      computer: h.computerState,
    });

    expect(drifted).toBe(true);
    expect(h.sandbox.destroy).toHaveBeenCalledOnce();
    expect(h.computerState?.providerRef).toBeNull();
    expect(h.computerState?.kind).toBe("incus");
    expect(h.computerState?.machineId).toBe("cm_m4");
  });

  it("resets stale providerRef on override-only drift (same machineId)", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: { cpuLimit: "4" },
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "incus",
        machineId: "cm_m4",
        appliedOverridesDigest: "none",
        providerRef: "incus-m4-1",
        state: "stopped",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    const drifted = await prepareComputerBootForTargetDrift(h.deps, actor, {
      ...h.botState,
      computer: h.computerState,
    });

    expect(drifted).toBe(true);
    expect(h.computerState?.providerRef).toBeNull();
    expect(h.computerState?.appliedOverridesDigest).toBeNull();
  });

  it("does not mutate a running computer", async () => {
    const h = createHarness({
      bot: {
        id: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Atlas",
        computerId: "cmp-1",
        computerMachineId: "cm_m4",
        computerOverrides: null,
      },
      computer: {
        id: "cmp-1",
        spaceId: "space-1",
        userId: "user-1",
        scope: "dedicated",
        homeKey: "home-1",
        homeRevision: "rev-1",
        homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
        kind: "docker",
        machineId: "env:docker",
        appliedOverridesDigest: "none",
        providerRef: "docker-ctr-1",
        state: "running",
        controlHolder: "none",
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlUserId: null,
        ownConnection: false,
      },
      machines: [{ id: "cm_m4", providerKind: "incus", isDefault: false }],
    });

    const drifted = await prepareComputerBootForTargetDrift(h.deps, actor, {
      ...h.botState,
      computer: h.computerState,
    });

    expect(drifted).toBe(false);
    expect(h.computerState?.providerRef).toBe("docker-ctr-1");
  });
});
