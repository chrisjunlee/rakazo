import type { MessageBlock } from "@rakazo/contracts";
import { ThinkingLevelSchema } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, parseSkillMd, STOPPED_HELPER_RESULT } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { skillReadFromTool } from "../tools/skill-tools.js";
import { batchResultPrompt } from "./background-helpers.prompt.js";

type HelperBlock = Extract<MessageBlock, { kind: "subagent" }>;

interface ResolvedSubagentTemplate {
  templateName: string;
  modelProvider: string;
  modelId: string;
  thinkingLevel?: string;
  readOnly?: boolean;
  maxToolCalls?: number;
  instructions: string;
}

export async function resolveSubagentTemplate(
  prisma: PrismaClient,
  owner: { spaceId: string; userId: string },
  template: string,
  callerInstructions: string,
): Promise<ResolvedSubagentTemplate | { error: string }> {
  const requested = template.trim();
  const skill = await skillReadFromTool(prisma, owner, { name: requested });
  if (typeof skill.error === "string") {
    return { error: `Subagent template "${requested}" not found.` };
  }
  if (typeof skill.content !== "string") {
    return { error: `Subagent template "${requested}" has no SKILL.md content.` };
  }
  const parsed = parseSkillMd(skill.content);
  if ("error" in parsed) {
    return { error: `Subagent template "${requested}" is invalid: ${parsed.error}` };
  }
  if (parsed.frontmatter.subagent_template !== true) {
    return {
      error: `Skill "${requested}" is not a subagent template (missing subagent_template: true in frontmatter).`,
    };
  }
  const modelProvider =
    typeof parsed.frontmatter.model_provider === "string"
      ? parsed.frontmatter.model_provider.trim()
      : "";
  const modelId =
    typeof parsed.frontmatter.model_id === "string" ? parsed.frontmatter.model_id.trim() : "";
  let thinkingLevel: string | undefined;
  if (typeof parsed.frontmatter.thinking_level === "string") {
    const checked = ThinkingLevelSchema.safeParse(parsed.frontmatter.thinking_level.trim());
    if (checked.success) thinkingLevel = checked.data;
  }
  const readOnly =
    typeof parsed.frontmatter.read_only === "boolean" ? parsed.frontmatter.read_only : undefined;
  const maxToolCalls =
    typeof parsed.frontmatter.max_tool_calls === "number" &&
    Number.isFinite(parsed.frontmatter.max_tool_calls)
      ? Math.min(120, Math.max(1, Math.round(parsed.frontmatter.max_tool_calls)))
      : undefined;
  const parts = [parsed.body.trim()];
  if (readOnly) {
    parts.push(
      "Read-only subagent: inspect, search, and analyze only. Do not modify files, send messages, or make state changes.",
    );
  }
  if (callerInstructions.trim()) parts.push(callerInstructions.trim());
  return {
    templateName: parsed.name,
    modelProvider,
    modelId,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(readOnly !== undefined ? { readOnly } : {}),
    ...(maxToolCalls !== undefined ? { maxToolCalls } : {}),
    instructions: parts.filter(Boolean).join("\n\n"),
  };
}

export async function resolveHelperBatchWakeup(
  tx: Prisma.TransactionClient,
  input: {
    runId: string;
    spaceId: string;
    threadId: string;
    helper: HelperBlock;
    outcomeStatus: "completed" | "failed";
    result: string;
    defaultPrompt: string;
    defaultClientNonce: string;
  },
): Promise<{ shouldWake: boolean; prompt: string; clientNonce: string }> {
  const { runId, spaceId, threadId, helper, outcomeStatus, result } = input;
  const waitMode = helper.waitMode ?? "each";
  const batchId = helper.batchId;
  if (!batchId || waitMode === "each") {
    return {
      shouldWake: true,
      prompt: input.defaultPrompt,
      clientNonce: input.defaultClientNonce,
    };
  }
  const currentMeta = await tx.run.findUnique({
    where: { id: runId },
    select: { delegatedFromRunId: true },
  });
  const delegatedFromRunId = currentMeta?.delegatedFromRunId;
  if (!delegatedFromRunId) {
    return {
      shouldWake: true,
      prompt: input.defaultPrompt,
      clientNonce: input.defaultClientNonce,
    };
  }
  const siblingRuns = await tx.run.findMany({
    where: {
      spaceId,
      delegatedFromRunId,
      trigger: BACKGROUND_HELPER_TRIGGER,
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, status: true, sourceMessageId: true, botOutcomeReturnedAt: true },
  });
  const siblingCardIds = siblingRuns
    .map((row) => row.sourceMessageId)
    .filter((id): id is string => Boolean(id));
  const siblingCards = siblingCardIds.length
    ? await tx.message.findMany({
        where: { id: { in: siblingCardIds }, threadId },
        select: { id: true, blocks: true },
      })
    : [];
  const cardById = new Map(
    siblingCards.map((row) => [
      row.id,
      storedMessageBlocks(row).find((block): block is HelperBlock => block.kind === "subagent"),
    ]),
  );
  const batchSiblings = siblingRuns
    .map((row) => ({
      row,
      block: row.sourceMessageId ? cardById.get(row.sourceMessageId) : undefined,
    }))
    .filter((entry) => entry.block && entry.block.batchId === batchId);
  if (batchSiblings.length < 2) {
    return {
      shouldWake: true,
      prompt: input.defaultPrompt,
      clientNonce: input.defaultClientNonce,
    };
  }
  if (waitMode === "any") {
    const clientNonce = `helper-batch-any:${delegatedFromRunId}:${batchId}`;
    const existingWake = await tx.run.findFirst({
      where: { spaceId, clientNonce },
      select: { id: true },
    });
    if (existingWake) {
      return { shouldWake: false, prompt: "", clientNonce };
    }
    return {
      shouldWake: true,
      prompt: batchResultPrompt(batchId, [{ name: helper.name, status: outcomeStatus, result }]),
      clientNonce,
    };
  }
  const allSettled = batchSiblings.every(
    ({ row }) =>
      row.id === runId ||
      ((row.status === "completed" || row.status === "failed" || row.status === "cancelled") &&
        row.botOutcomeReturnedAt != null),
  );
  if (!allSettled) {
    return { shouldWake: false, prompt: "", clientNonce: "" };
  }
  const clientNonce = `helper-batch:${delegatedFromRunId}:${batchId}`;
  const existingWake = await tx.run.findFirst({
    where: { spaceId, clientNonce },
    select: { id: true },
  });
  if (existingWake) {
    return { shouldWake: false, prompt: "", clientNonce };
  }
  const items = batchSiblings.flatMap(({ row, block }) => {
    if (!block) return [];
    if (row.id === runId) {
      return [{ name: helper.name, status: outcomeStatus, result }];
    }
    if (block.result === STOPPED_HELPER_RESULT) return [];
    return [
      {
        name: block.name,
        status: block.status === "failed" ? ("failed" as const) : ("completed" as const),
        result: block.result ?? "done.",
      },
    ];
  });
  return {
    shouldWake: true,
    prompt: batchResultPrompt(batchId, items),
    clientNonce,
  };
}
