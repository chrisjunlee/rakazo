import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { ComputerRef } from "@rakazo/adapter-kit";
import {
  acquireComputerExecutionLease,
  checkpointAndStopComputer,
  computerOverridesToOptions,
  isSandboxDamagedError,
  isSandboxGoneError,
  isSandboxPausedError,
  normalizeComputerOverrides,
  provisionComputer,
  refreshComputerProvider,
  releaseComputerExecutionLease,
  scheduleComputerSleep,
  screenLeaseIdForRun,
  sleepDeferReason,
  toComputerRef,
} from "@rakazo/adapters";
import type {
  Actor,
  ComputerResourceOverrides,
  SwitchBotComputerMachineInput,
  SwitchBotComputerMachineResult,
} from "@rakazo/contracts";
import {
  COMPUTER_TEAM_REQUIRES_DEDICATED_ERROR,
  ComputerResourceOverridesSchema,
} from "@rakazo/contracts";
import { stoppedComputer } from "@rakazo/core";
import {
  assertCanChangeBot,
  assertCanChangeLockedBot,
  createRepos,
  ensureComputerRecord,
  Prisma,
  recordComputerRunEnd,
  runAsSystem,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import type { RouterDeps } from "../router.js";
import { computerContext } from "../routes/shared.js";
import {
  assertNotAnotherPersonsControl,
  computerStatus,
  otherActiveRunOnComputer,
} from "./computer-control.js";

const ENV_MACHINE_PREFIX = "env:";

interface ResolvedComputerMachineTarget {
  /** Value stored on `bot.computerMachineId` (`null` means follow deployment default). */
  machineId: string | null;
  /** Concrete machine id written to `computer.machineId` (e.g. CUID or `env:<provider>`). */
  resolvedMachineId: string;
  providerKind: string;
}

function envProviderKinds(deps: Pick<RouterDeps, "env" | "sandbox">): Set<string> {
  const kinds = new Set<string>();
  const primary = deps.env.sandboxProvider?.trim() || deps.sandbox.describe().id;
  if (primary) kinds.add(primary);
  for (const entry of deps.env.envSandboxMachines ?? []) {
    if (entry.kind) kinds.add(entry.kind);
  }
  for (const kind of Object.keys(deps.env.sandboxHostAddresses ?? {})) {
    if (kind) kinds.add(kind);
  }
  return kinds;
}

/**
 * Resolves a bot's target `machineId` (`null`, `"env:<kind>"`, or DB pool machine ID)
 * to its concrete `resolvedMachineId` and `providerKind`.
 */
async function resolveTargetMachineForSwitch(
  deps: Pick<RouterDeps, "prisma" | "env" | "sandbox">,
  machineId: string | null,
): Promise<ResolvedComputerMachineTarget> {
  if (machineId === null) {
    const defaultRow = await runAsSystem("read default deployment computer machine", () =>
      deps.prisma.deploymentComputerMachine.findFirst({
        where: { isDefault: true },
        select: { id: true, providerKind: true },
      }),
    );
    if (defaultRow) {
      return {
        machineId: null,
        resolvedMachineId: defaultRow.id,
        providerKind: defaultRow.providerKind,
      };
    }
    const primaryKind = deps.env.sandboxProvider?.trim() || deps.sandbox.describe().id;
    return {
      machineId: null,
      resolvedMachineId: `${ENV_MACHINE_PREFIX}${primaryKind}`,
      providerKind: primaryKind,
    };
  }

  if (machineId.startsWith(ENV_MACHINE_PREFIX)) {
    const envKind = machineId.slice(ENV_MACHINE_PREFIX.length);
    if (!envKind || !envProviderKinds(deps).has(envKind)) {
      throw new ORPCError("NOT_FOUND", {
        message: "Target computer machine is not configured",
      });
    }
    return {
      machineId,
      resolvedMachineId: machineId,
      providerKind: envKind,
    };
  }

  const row = await runAsSystem("validate target computer machine", () =>
    deps.prisma.deploymentComputerMachine.findUnique({
      where: { id: machineId },
      select: { id: true, providerKind: true },
    }),
  );
  if (!row) {
    throw new ORPCError("NOT_FOUND", {
      message: "Target computer machine was not found",
    });
  }
  return {
    machineId: row.id,
    resolvedMachineId: row.id,
    providerKind: row.providerKind,
  };
}

function parseStoredOverrides(raw: unknown): ComputerResourceOverrides | null {
  if (!raw) return null;
  const parsed = ComputerResourceOverridesSchema.safeParse(raw);
  return parsed.success ? normalizeComputerOverrides(parsed.data) : null;
}

function validateOverridesForProvider(
  providerKind: string,
  overrides: ComputerResourceOverrides | null,
): ComputerResourceOverrides | null {
  const nextOverrides = normalizeComputerOverrides(overrides);
  if (nextOverrides !== null) {
    for (const [key, value] of Object.entries(nextOverrides)) {
      if (!value) continue;
      const mapped = computerOverridesToOptions(providerKind, { [key]: value });
      if (Object.keys(mapped).length === 0) {
        throw new ORPCError("BAD_REQUEST", {
          message: `Resource override "${key}" is not supported by provider "${providerKind}"`,
        });
      }
    }
  }
  return nextOverrides;
}

function saveFailureReason(error: unknown): string {
  const defer = sleepDeferReason(error);
  if (defer) return defer;
  if (isSandboxGoneError(error)) return "gone";
  if (isSandboxPausedError(error)) return "paused";
  if (isSandboxDamagedError(error)) return "damaged";
  return error instanceof Error && error.message ? error.message : "save_failed";
}

function overridesDbValue(
  overrides: ComputerResourceOverrides | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return overrides ?? Prisma.DbNull;
}

interface MachineSwitchOps {
  getBot: (
    actor: Actor,
    botId: string,
  ) => Promise<Awaited<ReturnType<ReturnType<typeof createRepos>["getBot"]>>>;
  assertCanChangeBot: typeof assertCanChangeBot;
  assertCanChangeLockedBot: typeof assertCanChangeLockedBot;
  ensureComputerRecord: typeof ensureComputerRecord;
  recordComputerRunEnd: typeof recordComputerRunEnd;
  acquireLease: typeof acquireComputerExecutionLease;
  releaseLease: typeof releaseComputerExecutionLease;
  checkpointAndStop: typeof checkpointAndStopComputer;
  provision: typeof provisionComputer;
  refreshProvider: typeof refreshComputerProvider;
  scheduleSleep: typeof scheduleComputerSleep;
  status: typeof computerStatus;
  otherActiveRun: typeof otherActiveRunOnComputer;
  assertControl: typeof assertNotAnotherPersonsControl;
}

const DEFAULT_MACHINE_SWITCH_OPS: Omit<MachineSwitchOps, "getBot"> = {
  assertCanChangeBot,
  assertCanChangeLockedBot,
  ensureComputerRecord,
  recordComputerRunEnd,
  acquireLease: acquireComputerExecutionLease,
  releaseLease: releaseComputerExecutionLease,
  checkpointAndStop: checkpointAndStopComputer,
  provision: provisionComputer,
  refreshProvider: refreshComputerProvider,
  scheduleSleep: scheduleComputerSleep,
  status: computerStatus,
  otherActiveRun: otherActiveRunOnComputer,
  assertControl: assertNotAnotherPersonsControl,
};

/**
 * Switches a bot's computer machine and/or resource overrides while preserving `/home`
 * through Rakazo's existing AgentHomeStore + checkpoint/restore pipeline.
 */
export async function switchBotComputerMachine(
  deps: RouterDeps,
  actor: Actor,
  input: SwitchBotComputerMachineInput,
  opsOverride?: Partial<MachineSwitchOps>,
): Promise<SwitchBotComputerMachineResult> {
  const ops: MachineSwitchOps = {
    ...DEFAULT_MACHINE_SWITCH_OPS,
    getBot: opsOverride?.getBot ?? ((a, id) => createRepos(deps.prisma).getBot(a, id)),
    ...opsOverride,
  };
  const bot = await ops.getBot(actor, input.botId);
  await ops.assertCanChangeBot(deps.prisma, actor, bot);

  const target = await resolveTargetMachineForSwitch(deps, input.machineId);

  const existingOverrides = parseStoredOverrides(bot.computerOverrides);
  const sameProviderKind = bot.computer ? bot.computer.kind === target.providerKind : false;
  const candidateOverrides =
    input.overrides !== undefined
      ? input.overrides
      : sameProviderKind
        ? existingOverrides
        : null;
  const nextOverrides = validateOverridesForProvider(target.providerKind, candidateOverrides);

  const isTeamBot = bot.computer?.scope === "team";
  const requiresDedicatedPromotion = isTeamBot && input.machineId !== null;
  if (requiresDedicatedPromotion && !input.enableDedicatedIfTeam) {
    throw new ORPCError("CONFLICT", {
      message: "Switching a Team Computer bot to a specific machine requires dedicated mode.",
      data: { code: COMPUTER_TEAM_REQUIRES_DEDICATED_ERROR },
    });
  }

  const computer = bot.computer;
  const neverBooted =
    !computer || (computer.homeRevision === "empty" && !computer.providerRef);

  // Case A: no computer yet, never booted, or promoting a team bot to a fresh dedicated computer.
  if (neverBooted || requiresDedicatedPromotion) {
    await deps.prisma.$transaction(async (tx) => {
      if (requiresDedicatedPromotion) {
        const dedicated = await ops.ensureComputerRecord(tx, {
          mode: "dedicated",
          spaceId: actor.spaceId,
          userId: bot.userId,
          botId: bot.id,
          kind: target.providerKind,
        });
        await ops.assertCanChangeLockedBot(tx, actor, bot.id);
        await tx.computer.update({
          where: { id: dedicated.id },
          data: {
            kind: target.providerKind,
            machineId: target.resolvedMachineId,
            appliedOverridesDigest: null,
          },
        });
        await tx.bot.update({
          where: { id: bot.id },
          data: {
            computerId: dedicated.id,
            computerMachineId: target.machineId,
            computerOverrides: overridesDbValue(nextOverrides),
          },
        });
        return;
      }

      await tx.bot.update({
        where: { id: bot.id },
        data: {
          computerMachineId: target.machineId,
          computerOverrides: overridesDbValue(nextOverrides),
        },
      });
      if (computer) {
        await tx.computer.update({
          where: { id: computer.id },
          data: {
            kind: target.providerKind,
            machineId: target.resolvedMachineId,
            appliedOverridesDigest: null,
          },
        });
      }
    });

    await ops.refreshProvider(deps.sandbox);
    await deps.events.publishSpaceChange?.(actor.spaceId, "computerUpdates");
    if (requiresDedicatedPromotion) {
      await deps.events.publishSpaceChange?.(actor.spaceId, "browserRouting");
    }

    return {
      status: "saved",
      botId: bot.id,
      machineId: target.machineId,
      overrides: nextOverrides,
      ...(requiresDedicatedPromotion ? { promotedToDedicated: true } : {}),
    };
  }

  // Case B: existing computer, defer migration until the next boot after stop.
  if (input.mode === "next_start") {
    await deps.prisma.bot.update({
      where: { id: bot.id },
      data: {
        computerMachineId: target.machineId,
        computerOverrides: overridesDbValue(nextOverrides),
      },
    });
    await ops.refreshProvider(deps.sandbox);
    await deps.events.publishSpaceChange?.(actor.spaceId, "computerUpdates");

    return {
      status: "pending_restart",
      botId: bot.id,
      computerId: computer.id,
      machineId: target.machineId,
      overrides: nextOverrides,
    };
  }

  // Case C: existing computer, lossless switch right now.
  ops.assertControl(computer, actor);
  const otherRun = await ops.otherActiveRun(deps.prisma, computer.id, bot.id);
  if (otherRun) {
    throw new ORPCError("CONFLICT", {
      message: "Other Team bots are still using this computer",
      data: { code: "COMPUTER_BUSY" },
    });
  }

  const switchRunId = `switch:${randomUUID()}`;
  const lease = await ops.acquireLease(deps.prisma, {
    computerId: computer.id,
    runId: switchRunId,
    botId: bot.id,
  });

  const ctx = computerContext(actor, bot.id, "computer.machine_switch");
  const oldRef: ComputerRef | null = computer.providerRef ? toComputerRef(computer) : null;
  const oldActive =
    computer.state === "running" ||
    computer.state === "booting" ||
    computer.state === "suspending";
  let oldHostStopped = false;
  let usedLastSavedFallback = false;

  try {
    // Step 1: stop and save /home from the old host before mutating bot.computerMachineId.
    if (oldRef && oldActive) {
      try {
        await ops.checkpointAndStop(deps, computer, oldRef, ctx);
        oldHostStopped = true;
      } catch (error) {
        const canFallbackToLastSaved = computer.homeRevision !== "empty";
        if (!input.allowLastSavedFallback || !canFallbackToLastSaved) {
          getLogger().warn("computer.machine_switch.save_failed", {
            "computer.id": computer.id,
            "bot.id": bot.id,
            targetMachineId: target.resolvedMachineId,
            canFallbackToLastSaved,
            error,
          });
          return {
            status: "save_failed",
            botId: bot.id,
            computerId: computer.id,
            reason: saveFailureReason(error),
            lastSavedAt: computer.homeRevisionAt?.toISOString() ?? null,
            canFallbackToLastSaved,
          };
        }
        usedLastSavedFallback = true;
        getLogger().warn("computer.machine_switch.fallback_last_saved", {
          "computer.id": computer.id,
          "bot.id": bot.id,
          targetMachineId: target.resolvedMachineId,
          homeRevision: computer.homeRevision,
          homeRevisionAt: computer.homeRevisionAt?.toISOString() ?? null,
          error,
        });
      }
    }

    // Step 2: commit the new target and clear the old providerRef.
    await deps.prisma.$transaction(async (tx) => {
      await tx.bot.update({
        where: { id: bot.id },
        data: {
          computerMachineId: target.machineId,
          computerOverrides: overridesDbValue(nextOverrides),
        },
      });
      await tx.computer.update({
        where: { id: computer.id },
        data: {
          ...stoppedComputer({ machine: "gone", control: "release" }),
          kind: target.providerKind,
          machineId: target.resolvedMachineId,
          appliedOverridesDigest: null,
          autoRecoveredAt: null,
          restoreRetryAt: null,
          diskUsedBytes: null,
          diskFreeBytes: null,
          diskDismissedPercent: null,
        },
      });
    });

    if (oldHostStopped) {
      await ops.recordComputerRunEnd(deps.prisma, computer, "replaced");
    }

    // Best-effort destroy old container only when old host was reachable/stopped.
    if (oldRef && (!usedLastSavedFallback || oldHostStopped)) {
      await bestEffort(
        "release screen before machine switch destroy",
        deps.sandbox.releaseScreen?.(oldRef, ctx),
      );
      await bestEffort(
        "destroy old container after machine switch",
        deps.sandbox.destroy(oldRef, ctx),
      );
    }

    // Clear ConfiguredSandbox's short botTarget cache before provisioning on the new host.
    await ops.refreshProvider(deps.sandbox);

    // Step 3: provision on the new host and hydrate /home via restoreComputerWorkspace.
    await ops.provision(deps, computer.id, {
      ...ctx,
      screenLeaseId: screenLeaseIdForRun(lease, switchRunId),
    });
    ops.scheduleSleep(deps.jobs, computer.id);

    const updatedComputer = await deps.prisma.computer.findUnique({
      where: { id: computer.id },
      select: { homeRevision: true },
    });
    const status = await ops.status(deps, actor, bot.id);

    return {
      status: "switched",
      botId: bot.id,
      computerId: computer.id,
      machineId: target.machineId,
      overrides: nextOverrides,
      homeRevision: updatedComputer?.homeRevision ?? null,
      computerStatus: status,
      ...(usedLastSavedFallback ? { usedLastSavedFallback: true } : {}),
    };
  } finally {
    await ops.releaseLease(deps.prisma, lease);
    await deps.events.publishSpaceChange?.(actor.spaceId, "computerUpdates");
  }
}
