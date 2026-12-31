import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  HELPER_RESULT_TRIGGER,
  isConversationalRun,
} from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";

/** Strict delegation cap: root (0) -> level-1 helper (1) -> level-2 leaf helper (2). */
export const MAX_HELPER_DEPTH = 2;

/**
 * Compute a run's subagent depth by following `delegatedFromRunId` (bounded to `MAX_HELPER_DEPTH`).
 * - Non-helper runs have depth 0.
 * - A helper spawned by a non-helper run has depth 1.
 * - A helper spawned by a depth-1 helper (or missing parent link) is capped at depth 2.
 */
export async function resolveHelperDepth(
  prisma: Pick<ExecutorDeps["prisma"], "run">,
  run: { trigger: string; delegatedFromRunId?: string | null },
): Promise<number> {
  if (run.trigger !== BACKGROUND_HELPER_TRIGGER) return 0;
  let parentId = run.delegatedFromRunId ?? null;
  if (!parentId) return MAX_HELPER_DEPTH;
  let depth = 1;
  while (parentId && depth < MAX_HELPER_DEPTH) {
    const parent: { trigger: string; delegatedFromRunId: string | null } | null =
      await prisma.run.findUnique({
        where: { id: parentId },
        select: { trigger: true, delegatedFromRunId: true },
      });
    if (!parent) return MAX_HELPER_DEPTH;
    if (parent.trigger !== BACKGROUND_HELPER_TRIGGER) return depth;
    depth += 1;
    parentId = parent.delegatedFromRunId ?? null;
  }
  return MAX_HELPER_DEPTH;
}

/**
 * Delegation is allowed for conversational root runs (depth 0) and level-1 background helpers
 * (depth 1), strictly capped at `MAX_HELPER_DEPTH` (2). Level-2 helpers and result wakes cannot
 * spawn further helpers.
 */
export function backgroundHelpersAllowed(turn: { trigger: string; helperDepth?: number }): boolean {
  if (turn.trigger === HELPER_RESULT_TRIGGER) return false;
  if (turn.trigger === BACKGROUND_HELPER_TRIGGER) {
    return (turn.helperDepth ?? MAX_HELPER_DEPTH) < MAX_HELPER_DEPTH;
  }
  return isConversationalRun(turn.trigger);
}

/** A run that cannot start helpers is not offered them, and only delegating runs can stop them. */
export function helperToolAllowed(tool: string, trigger: string, helperDepth?: number): boolean {
  if (tool === "run_subagent") return backgroundHelpersAllowed({ trigger, helperDepth });
  if (tool === "stop_subagent") {
    return (
      isConversationalRun(trigger) ||
      (trigger === BACKGROUND_HELPER_TRIGGER &&
        (helperDepth ?? MAX_HELPER_DEPTH) < MAX_HELPER_DEPTH)
    );
  }
  return true;
}

/**
 * Walk from a background helper's card thread up to the visible root conversation thread
 * (bounded to `MAX_HELPER_DEPTH` hops). Level-1 helpers already have their card in the root
 * thread; level-2 helpers have their card in their parent level-1 helper's hidden thread.
 */
export async function resolveHelperConversationThreadId(
  prisma: Pick<ExecutorDeps["prisma"], "message" | "run">,
  run: { botId: string; spaceId: string; sourceMessageId?: string | null },
): Promise<string | undefined> {
  if (!run.sourceMessageId) return undefined;
  let sourceMessageId: string | null | undefined = run.sourceMessageId;
  for (let hop = 0; sourceMessageId && hop < MAX_HELPER_DEPTH; hop += 1) {
    const card: { threadId: string; thread: { helperBotId: string | null } } | null =
      await prisma.message.findFirst({
        where: { id: sourceMessageId, botId: run.botId, thread: { spaceId: run.spaceId } },
        select: { threadId: true, thread: { select: { helperBotId: true } } },
      });
    if (!card) return undefined;
    if (!card.thread.helperBotId) return card.threadId;
    const parentHelper: { sourceMessageId: string | null } | null = await prisma.run.findFirst({
      where: {
        spaceId: run.spaceId,
        botId: run.botId,
        threadId: card.threadId,
        trigger: BACKGROUND_HELPER_TRIGGER,
        sourceMessageId: { not: null },
      },
      orderBy: { createdAt: "desc" },
      select: { sourceMessageId: true },
    });
    sourceMessageId = parentHelper?.sourceMessageId ?? null;
  }
  return undefined;
}

/** True when a level-1 helper still has active/unreturned child helpers or active result wakes. */
export async function hasPendingHelperChildren(
  tx: Pick<Prisma.TransactionClient, "run">,
  parentRunId: string,
  parentThreadId: string | null | undefined,
  ignoreWakeRunId?: string,
): Promise<boolean> {
  const pendingChild = await tx.run.findFirst({
    where: {
      delegatedFromRunId: parentRunId,
      trigger: BACKGROUND_HELPER_TRIGGER,
      OR: [{ status: { in: [...ACTIVE_RUN_STATUSES] } }, { botOutcomeReturnedAt: null }],
    },
    select: { id: true },
  });
  if (pendingChild) return true;
  if (!parentThreadId) return false;
  const pendingWake = await tx.run.findFirst({
    where: {
      threadId: parentThreadId,
      trigger: HELPER_RESULT_TRIGGER,
      status: { in: [...ACTIVE_RUN_STATUSES] },
      ...(ignoreWakeRunId ? { id: { not: ignoreWakeRunId } } : {}),
    },
    select: { id: true },
  });
  return Boolean(pendingWake);
}
