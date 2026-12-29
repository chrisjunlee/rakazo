import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { AdapterContext, SandboxProvider } from "@rakazo/adapter-kit";
import {
  releaseComputerExecutionLease,
  removeAgentHomeFolders,
  removeComputerWorkspaceDirectories,
  sandboxKindCapabilities,
  screenLeaseIdForRun,
  teamBrowserProfileName,
  toComputerRef,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { BROWSER_STILL_RUNNING_EXIT, stopBrowserCommand } from "@rakazo/core/node/desktop-runtime";
import { sharedTeamScreenId } from "@rakazo/core/node/shared-browser-profile";
import { IsolationError } from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";
import { computerContext } from "../routes/shared.js";
import {
  acquireBootLease,
  assertNotAnotherPersonsControl,
  getComputerBot,
} from "./computer-control.js";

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
