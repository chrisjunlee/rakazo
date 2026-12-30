import { randomUUID } from "node:crypto";
import type { SandboxProvider } from "@rakazo/adapter-kit";
import { SandboxUnavailableError } from "@rakazo/adapter-kit";
import { COMPUTER_TEAM_REQUIRES_DEDICATED_ERROR } from "@rakazo/contracts";
import { asSystem, bootstrapUserSpace, createDb, runAsSystem, runAsTenant } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { prepareComputerBootForTargetDrift } from "./computer-control.js";
import { switchBotComputerMachine } from "./computer-machine-switch.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;

it.skipIf(!databaseUrl)(
  "persists team promotion, next_start drift, and offline fallback under Postgres",
  async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const userId = randomUUID();
    const email = `cmswitch-${userId.slice(0, 8)}@example.test`;
    let spaceId: string | undefined;
    let botId: string | undefined;
    let machineId: string | undefined;

    try {
      await system.user.create({
        data: {
          id: userId,
          name: "Switch Tester",
          email,
          emailVerified: true,
        },
      });
      const space = await runAsSystem("computer machine switch test fixture", () =>
        bootstrapUserSpace(db.prisma, { id: userId }),
      );
      spaceId = space.spaceId;
      const actor = {
        userId,
        spaceId: space.spaceId,
        email,
        isDeploymentOwner: true,
      };

      const machine = await system.deploymentComputerMachine.create({
        data: {
          name: `M4-Switch-${userId.slice(0, 8)}`,
          providerKind: "incus",
          hostAddress: "100.71.218.115",
          defaults: { cpuLimit: "2" },
          configCipher: "test-cipher",
          isDefault: false,
        },
      });
      machineId = machine.id;

      const teamComputer = await system.computer.create({
        data: {
          spaceId: space.spaceId,
          userId,
          scope: "team",
          scopeKey: `team:${space.spaceId}:${userId}`,
          homeKey: `home-${randomUUID()}`,
          kind: "docker",
          machineId: "env:docker",
          providerRef: "team-ctr-1",
          homeRevision: "rev-1",
          homeRevisionAt: new Date("2026-12-29T12:00:00Z"),
          state: "running",
        },
      });

      const bot = await system.bot.create({
        data: {
          spaceId: space.spaceId,
          userId,
          name: "SwitchBot",
          color: "blue",
          computerId: teamComputer.id,
        },
      });
      botId = bot.id;

      const sandbox: SandboxProvider = {
        describe: () => ({ id: "docker" }),
        provision: vi.fn(),
        prepare: vi.fn(),
        execute: vi.fn() as unknown as SandboxProvider["execute"],
        connectScreen: vi.fn(),
        sendInput: vi.fn(),
        listFiles: vi.fn(),
        readFile: vi.fn(),
        exportWorkspace: vi.fn() as unknown as SandboxProvider["exportWorkspace"],
        importWorkspace: vi.fn(),
        stop: vi.fn(async () => {
          throw new SandboxUnavailableError({ cause: new Error("host offline") });
        }),
        destroy: vi.fn(async () => undefined),
        releaseScreen: vi.fn(async () => undefined),
      } as unknown as SandboxProvider;

      const deps = {
        prisma: db.prisma,
        sandbox,
        home: {},
        jobs: { enqueue: vi.fn(async () => undefined) },
        events: { publishSpaceChange: vi.fn(async () => undefined) },
        env: {
          sandboxProvider: "docker",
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

      await expect(
        runAsTenant(actor, () =>
          switchBotComputerMachine(deps, actor, {
            botId: bot.id,
            machineId: machine.id,
            mode: "switch_now",
          }),
        ),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        data: { code: COMPUTER_TEAM_REQUIRES_DEDICATED_ERROR },
      });

      const promoted = await runAsTenant(actor, () =>
        switchBotComputerMachine(deps, actor, {
          botId: bot.id,
          machineId: machine.id,
          overrides: { cpuLimit: "4" },
          mode: "switch_now",
          enableDedicatedIfTeam: true,
        }),
      );
      expect(promoted).toMatchObject({ status: "saved", promotedToDedicated: true });

      const botAfterPromote = await system.bot.findUniqueOrThrow({
        where: { id: bot.id },
        include: { computer: true },
      });
      expect(botAfterPromote.computer?.scope).toBe("dedicated");
      expect(botAfterPromote.computerMachineId).toBe(machine.id);

      // Simulate an already-running dedicated computer on Incus and defer a switch to Docker.
      await system.computer.update({
        where: { id: botAfterPromote.computerId! },
        data: {
          state: "running",
          providerRef: "incus-ctr-1",
          homeRevision: "rev-2",
          homeRevisionAt: new Date("2026-12-29T13:00:00Z"),
        },
      });

      const deferred = await runAsTenant(actor, () =>
        switchBotComputerMachine(deps, actor, {
          botId: bot.id,
          machineId: "env:docker",
          overrides: null,
          mode: "next_start",
        }),
      );
      expect(deferred.status).toBe("pending_restart");

      // Stop and verify prepareComputerBootForTargetDrift detects drift and resets providerRef.
      const stoppedComputer = await system.computer.update({
        where: { id: botAfterPromote.computerId! },
        data: { state: "stopped" },
      });
      const botBeforeBoot = await system.bot.findUniqueOrThrow({ where: { id: bot.id } });
      const drifted = await runAsSystem("verify drift", () =>
        prepareComputerBootForTargetDrift(deps, actor, {
          id: botBeforeBoot.id,
          computerMachineId: botBeforeBoot.computerMachineId,
          computerOverrides: botBeforeBoot.computerOverrides,
          computer: stoppedComputer,
        }),
      );
      expect(drifted).toBe(true);
      const resetComputer = await system.computer.findUniqueOrThrow({
        where: { id: stoppedComputer.id },
      });
      expect(resetComputer.providerRef).toBeNull();
      expect(resetComputer.kind).toBe("docker");
      expect(resetComputer.machineId).toBe("env:docker");
    } finally {
      if (botId) await system.bot.deleteMany({ where: { id: botId } });
      if (spaceId) await system.space.deleteMany({ where: { id: spaceId } });
      if (machineId) {
        await system.deploymentComputerMachine.deleteMany({ where: { id: machineId } });
      }
      await system.user.deleteMany({ where: { id: userId } });
      await db.prisma.$disconnect();
    }
  },
);
