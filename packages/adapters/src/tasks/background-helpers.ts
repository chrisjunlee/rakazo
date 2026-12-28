import type { MessageBlock } from "@rakazo/contracts";
import { canonicalPiProviderId, MCP_APP_MIME_TYPE, ThinkingLevelSchema } from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  HELPER_RESULT_TRIGGER,
  isApprovalAskBlock,
  isConversationalRun,
  MODEL_CONTEXT_TOO_SMALL_ERROR,
  parseSkillMd,
  QUEUE_HOLDING_RUN_STATUSES,
  STOPPED_HELPER_RESULT,
} from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  appendEventInTransaction,
  assertRunCanWriteHistory,
  changeMessageBlocks,
  createThreadMessageInTransaction,
  loadRunSourceAttachmentMessages,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { withoutDeclinedModels } from "../models/model-ai-recipient.js";
import { resolveModelChoice } from "../models/model-choice.js";
import { parseModelSecret } from "../models/model-secret.js";
import {
  findConnectedModelCredential,
  loadStoredModelSecret,
  PINNED_PROVIDER_NOT_CONNECTED,
  validateBotModelChange,
} from "../models/model-selection.js";
import { connectionModelSettings } from "../models/model-settings.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { chatResourceScope } from "../runs/assembly/run-context.js";
import { runLeaseFor } from "../runs/assembly/run-messages.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { fleetPrepareDeps } from "../runs/turn/run-model.js";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import { estimateTextTokens } from "../runtime/context/context-selection.js";
import { listPiCatalog } from "../runtime/pi/models/pi-models.js";
import {
  effectiveOutputReserve,
  resolveCompletionMaxTokens,
} from "../runtime/pi/pi-runtime-limits.js";
import { resolveRuntimeModel } from "../runtime/pi/pi-runtime-models.js";
import { helperResultText, maxParallelSubagents } from "../runtime/pi/tools/pi-runtime-subagent.js";
import { skillReadFromTool } from "../tools/skill-tools.js";
import {
  backgroundHelperLimitNote,
  batchResultPrompt,
  HELPER_MODEL_DECLINED,
  helperPrompt,
  resultPrompt,
  SUBAGENT_DELEGATION_UNAVAILABLE,
  startedNote,
} from "./background-helpers.prompt.js";

const RESULT_LIMIT = 12_000;
/**
 * A helper works unattended through one long turn, so nothing else bounds it: no person ends it,
 * and a model with a large window would carry every tool result whole until that window fills.
 */
export const HELPER_RUN_LIMITS = { contextBudgetTokens: 128_000, wrapUpAfterToolCalls: 60 };
/** Models below this context window skip inherited user images so image tokens do not exhaust room. */
const MIN_HELPER_IMAGE_CONTEXT_WINDOW = 16_384;
/** Conservative reserve for helper system instructions and tool definitions during preflight. */
const HELPER_CONTEXT_PREFLIGHT_TOOL_OVERHEAD_TOKENS = 4_096;
/** Fixed planning estimate per copied image when artifact dimensions are not loaded. */
const HELPER_IMAGE_TOKEN_ESTIMATE = 1_600;
/** Framing cost per copied file metadata block (file bytes stay out of message history). */
const HELPER_FILE_TOKEN_ESTIMATE = 64;

interface SubagentContextWindowError {
  error: string;
  code: "context_window_too_small";
  model: { provider: string; id: string; contextWindow: number };
  estimatedTokens: number;
  availableTokens: number;
  outputReserve: number;
  suggestedAction: string;
}

interface HelperModelCapabilities {
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  acceptsImages?: boolean;
}

// Stop only settles a card, so it brings no job queue.
type HelperDeps = Pick<ExecutorDeps, "prisma"> & {
  events: Pick<ExecutorDeps["events"], "notify">;
  jobs?: ExecutorDeps["jobs"];
};
type HelperBlock = Extract<MessageBlock, { kind: "subagent" }>;

function nonNegativeInt(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

/** Delegation has one behavior in every conversation, without recursive result chains. */
export function backgroundHelpersAllowed(turn: { trigger: string }): boolean {
  return turn.trigger !== HELPER_RESULT_TRIGGER && isConversationalRun(turn.trigger);
}

/** A run that cannot start helpers is not offered them, and only one that talks can stop them. */
export function helperToolAllowed(tool: string, trigger: string): boolean {
  if (tool === "run_subagent") return backgroundHelpersAllowed({ trigger });
  return tool !== "stop_subagent" || isConversationalRun(trigger);
}

/** A catalog provider id, including the stored Azure alias. Display labels are not ids. */
function isCatalogProviderId(provider: string): boolean {
  const canonical = canonicalPiProviderId(provider);
  return listPiCatalog().some((entry) => entry.provider === canonical);
}

/**
 * Resolve a caller-supplied pair before a helper exists. The model id is the query, and a
 * `provider/id` string matches the catalog. The provider filter is only a catalog id: a display
 * label would match no connection and then be returned unchanged.
 */
async function resolveHelperModelPin(
  ctx: RunContext,
  modelProvider: string,
  modelId: string,
): Promise<{ provider: string; model: string } | { error: string }> {
  const prepared = await fleetPrepareDeps(ctx.deps, {
    userId: ctx.run.userId,
    spaceId: ctx.run.spaceId,
  });
  const deps = { prisma: prepared.prisma, ...prepared.modelChange };
  const scope = { userId: ctx.run.userId, spaceId: ctx.run.spaceId };
  const chosen = await resolveModelChoice(deps, scope, {
    model: modelId,
    ...(isCatalogProviderId(modelProvider) ? { provider: modelProvider } : {}),
  });
  if (!chosen.ok) return { error: chosen.error };
  const validated = await validateBotModelChange(deps, {
    ...scope,
    provider: chosen.provider,
    model: chosen.model,
  });
  if (!validated.ok) return { error: validated.error };
  if (!validated.provider || !validated.model) return { error: PINNED_PROVIDER_NOT_CONNECTED };
  const choice = { provider: validated.provider, modelId: validated.model };
  if (!(await withoutDeclinedModels(ctx.deps, scope, [choice])).length)
    return { error: HELPER_MODEL_DECLINED };
  return { provider: validated.provider, model: validated.model };
}

async function resolveHelperModelCapabilities(
  ctx: RunContext,
  provider: string,
  modelId: string,
): Promise<HelperModelCapabilities> {
  const canonical = canonicalPiProviderId(provider);
  const runtime = resolveRuntimeModel({ provider: canonical, id: modelId }).model;
  let settings: ReturnType<typeof connectionModelSettings> = {};
  if (ctx.deps.secretStore && ctx.deps.prisma.userModelCredential) {
    const scope = { userId: ctx.run.userId, spaceId: ctx.run.spaceId };
    const credential = await findConnectedModelCredential(
      ctx.deps.prisma,
      ctx.deps.secretStore,
      scope,
      canonical,
      modelId,
    );
    if (credential) {
      const loaded = await loadStoredModelSecret(
        ctx.deps.prisma,
        ctx.deps.secretStore,
        scope.userId,
        credential.secretId,
      );
      if (loaded.status === "loaded") {
        try {
          settings = connectionModelSettings(
            parseModelSecret(loaded.plaintext),
            canonical,
            modelId,
            credential,
          );
        } catch {
          settings = {};
        }
      }
    }
  }
  return {
    contextWindow: settings.contextWindow ?? runtime?.contextWindow,
    maxTokens: settings.maxTokens ?? runtime?.maxTokens,
    reasoning: settings.reasoning ?? runtime?.reasoning,
    acceptsImages: settings.images ?? (runtime ? runtime.input.includes("image") : undefined),
  };
}

function shouldSkipHelperImages(capabilities: HelperModelCapabilities): boolean {
  return (
    capabilities.acceptsImages === false ||
    (capabilities.contextWindow !== undefined &&
      capabilities.contextWindow < MIN_HELPER_IMAGE_CONTEXT_WINDOW)
  );
}

function evaluateHelperContextWindow(
  provider: string,
  modelId: string,
  prompt: string,
  capabilities: HelperModelCapabilities,
  attachments: { files: number; images: number } = { files: 0, images: 0 },
): SubagentContextWindowError | undefined {
  const contextWindow = capabilities.contextWindow;
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return undefined;
  }
  const outputReserve = effectiveOutputReserve(
    contextWindow,
    resolveCompletionMaxTokens(
      capabilities.maxTokens,
      undefined,
      undefined,
      capabilities.reasoning,
      contextWindow,
    ),
  );
  const availableTokens = Math.max(0, Math.floor(contextWindow - outputReserve));
  const estimatedTokens =
    HELPER_CONTEXT_PREFLIGHT_TOOL_OVERHEAD_TOKENS +
    estimateTextTokens(prompt) +
    attachments.files * HELPER_FILE_TOKEN_ESTIMATE +
    attachments.images * HELPER_IMAGE_TOKEN_ESTIMATE;
  if (estimatedTokens <= availableTokens) return undefined;
  return {
    error: `${MODEL_CONTEXT_TOO_SMALL_ERROR} (${provider}/${modelId}: ~${estimatedTokens} estimated tokens vs ${availableTokens} available input tokens in a ${contextWindow}-token window.)`,
    code: "context_window_too_small",
    model: { provider, id: modelId, contextWindow },
    estimatedTokens,
    availableTokens,
    outputReserve,
    suggestedAction:
      "Retry with a larger-context model, omit model_provider/model_id (or set fallback_to_parent: true) to use the parent model, or set include_attachments: false.",
  };
}

export async function startBackgroundHelper(
  ctx: RunContext,
  input: {
    name: string;
    task: string;
    instructions: string;
    modelProvider: string;
    modelId: string;
    includeAttachments?: boolean;
    attachmentIndices?: number[];
    attachmentIds?: string[];
    fallbackToParent?: boolean;
    batchId?: string;
    waitMode?: "all" | "any" | "each";
    template?: string;
    executionId: string;
    effectKey: string;
  },
) {
  const { deps, run, runId, bot, thread } = ctx;
  if (!backgroundHelpersAllowed(run)) {
    return {
      error: SUBAGENT_DELEGATION_UNAVAILABLE,
    };
  }
  if (
    input.waitMode !== undefined &&
    input.waitMode !== "all" &&
    input.waitMode !== "any" &&
    input.waitMode !== "each"
  ) {
    return { error: "wait_mode must be 'all', 'any', or 'each'" };
  }
  let templateName: string | undefined;
  let templateProvider = "";
  let templateModelId = "";
  let templateThinkingLevel: string | undefined;
  let templateReadOnly: boolean | undefined;
  let templateMaxToolCalls: number | undefined;
  let effectiveInstructions = input.instructions;
  if (input.template?.trim()) {
    const requested = input.template.trim();
    const skill = await skillReadFromTool(
      deps.prisma,
      { spaceId: run.spaceId, userId: run.userId },
      { name: requested },
    );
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
    templateName = parsed.name;
    if (typeof parsed.frontmatter.model_provider === "string") {
      templateProvider = parsed.frontmatter.model_provider.trim();
    }
    if (typeof parsed.frontmatter.model_id === "string") {
      templateModelId = parsed.frontmatter.model_id.trim();
    }
    if (typeof parsed.frontmatter.thinking_level === "string") {
      const checked = ThinkingLevelSchema.safeParse(parsed.frontmatter.thinking_level.trim());
      if (checked.success) templateThinkingLevel = checked.data;
    }
    if (typeof parsed.frontmatter.read_only === "boolean") {
      templateReadOnly = parsed.frontmatter.read_only;
    }
    if (
      typeof parsed.frontmatter.max_tool_calls === "number" &&
      Number.isFinite(parsed.frontmatter.max_tool_calls)
    ) {
      templateMaxToolCalls = Math.min(120, Math.max(1, Math.round(parsed.frontmatter.max_tool_calls)));
    }
    const parts = [parsed.body.trim()];
    if (templateReadOnly) {
      parts.push(
        "Read-only subagent: inspect, search, and analyze only. Do not modify files, send messages, or make state changes.",
      );
    }
    if (input.instructions.trim()) parts.push(input.instructions.trim());
    effectiveInstructions = parts.filter(Boolean).join("\n\n");
  }
  const requestedProvider = input.modelProvider || (input.modelId ? "" : templateProvider);
  const requestedModelId = input.modelId || (input.modelProvider ? "" : templateModelId);
  if (Boolean(requestedProvider) !== Boolean(requestedModelId)) {
    return { error: "model_provider and model_id must both be set" };
  }
  const explicitPin = Boolean(requestedProvider && requestedModelId);
  const parentProvider = (run.modelPinned ? run.modelProvider : "") ?? "";
  const parentModelId = (run.modelPinned ? run.modelId : "") ?? "";
  // An inherited parent pin is already stored and is not checked again.
  let modelProvider = requestedProvider || parentProvider;
  let modelId = requestedModelId || parentModelId;
  if (explicitPin) {
    const resolved = await resolveHelperModelPin(ctx, requestedProvider, requestedModelId);
    if ("error" in resolved) return resolved;
    modelProvider = resolved.provider;
    modelId = resolved.model;
  }
  const promptText = helperPrompt({
    name: input.name,
    task: input.task,
    instructions: effectiveInstructions,
  });
  const batchId = input.batchId?.trim() || `run:${runId}`;
  const waitMode = input.waitMode ?? "all";
  const hasAttachmentFilter =
    (input.attachmentIndices !== undefined && input.attachmentIndices.length > 0) ||
    (input.attachmentIds !== undefined && input.attachmentIds.length > 0);
  if (input.includeAttachments === false && hasAttachmentFilter) {
    return {
      error: "Cannot set include_attachments to false when attachment_indices or attachment_ids is provided.",
    };
  }
  const attachmentIndexSet = input.attachmentIndices?.length
    ? new Set(input.attachmentIndices)
    : undefined;
  const attachmentIdSet = input.attachmentIds?.length ? new Set(input.attachmentIds) : undefined;
  const includeAttachments = input.includeAttachments !== false;
  let fellBackFrom: { provider: string; id: string } | undefined;
  const canFallbackToParent = () =>
    Boolean(
      input.fallbackToParent &&
        explicitPin &&
        !fellBackFrom &&
        !(
          parentProvider &&
          parentModelId &&
          canonicalPiProviderId(parentProvider) === canonicalPiProviderId(modelProvider) &&
          parentModelId === modelId
        ),
    );
  const clientNonce = `background-helper:${input.effectKey}`;
  let capabilities: HelperModelCapabilities =
    modelProvider && modelId
      ? await resolveHelperModelCapabilities(ctx, modelProvider, modelId)
      : {};
  const basePreflight =
    modelProvider && modelId
      ? evaluateHelperContextWindow(modelProvider, modelId, promptText, capabilities)
      : undefined;
  if (basePreflight) {
    if (!canFallbackToParent()) return basePreflight;
    fellBackFrom = { provider: modelProvider, id: modelId };
    modelProvider = parentProvider;
    modelId = parentModelId;
    capabilities =
      modelProvider && modelId
        ? await resolveHelperModelCapabilities(ctx, modelProvider, modelId)
        : {};
    if (modelProvider && modelId) {
      const parentPreflight = evaluateHelperContextWindow(
        modelProvider,
        modelId,
        promptText,
        capabilities,
      );
      if (parentPreflight) return parentPreflight;
    }
  }
  const started = (id: string | null, skippedImages: boolean) => ({
    ok: true as const,
    ...(id ? { id } : {}),
    name: input.name,
    note: skippedImages
      ? `${startedNote(input.name)} Attached images were skipped for this helper model.`
      : startedNote(input.name),
    ...(skippedImages ? { skippedImages: true as const } : {}),
    ...(fellBackFrom
      ? {
          fellBackToParent: true as const,
          requestedModel: fellBackFrom,
          fallbackReason: "context_window_too_small" as const,
        }
      : {}),
  });
  const commitHelper = async () => {
    const skipImages = includeAttachments && shouldSkipHelperImages(capabilities);
    return deps.prisma.$transaction(async (tx) => {
      // Every start goes through this chat, so its lock makes the replay check and the cap exact
      // even when one turn starts several helpers at once.
      if (thread.groupId)
        await tx.$queryRaw`SELECT id FROM chat_groups WHERE id = ${thread.groupId} FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${thread.id} FOR UPDATE`;
      // The cap belongs to the bot, including starts in different conversations. A helper waiting
      // on a question does no work and may wait for days, so it takes no place.
      await tx.$queryRaw`SELECT id FROM bots WHERE id = ${bot.id} FOR UPDATE`;
      const earlier = await tx.run.findFirst({
        where: { spaceId: run.spaceId, clientNonce },
        select: { sourceMessageId: true },
      });
      if (earlier) {
        return {
          status: "started" as const,
          cardId: earlier.sourceMessageId,
          helperRunId: undefined,
          skippedImages: false,
        };
      }
      const running = await tx.run.count({
        where: {
          botId: bot.id,
          trigger: BACKGROUND_HELPER_TRIGGER,
          status: { in: [...QUEUE_HOLDING_RUN_STATUSES] },
        },
      });
      if (running >= maxParallelSubagents()) return { status: "full" as const };
      // Load source attachments before committing any rows so preflight can reject or fall back cleanly.
      const attachmentMessages: MessageBlock[][] = [];
      let fileCount = 0;
      let imageCount = 0;
      let skippedImages = false;
      if (includeAttachments) {
        const sources = await loadRunSourceAttachmentMessages(tx, {
          threadId: thread.id,
          runId,
          sourceMessageId: run.sourceMessageId,
        });
        let attachmentIndex = 0;
        for (const source of sources) {
          const all = storedMessageBlocks(source).filter(
            (block) => block.kind === "file" || block.kind === "image",
          );
          if (!all.length) continue;
          const selected = hasAttachmentFilter
            ? all.filter((block) => {
                attachmentIndex += 1;
                const matchIndex = attachmentIndexSet?.has(attachmentIndex) ?? false;
                const matchId =
                  "artifactId" in block && typeof block.artifactId === "string"
                    ? (attachmentIdSet?.has(block.artifactId) ?? false)
                    : false;
                return matchIndex || matchId;
              })
            : all;
          if (!selected.length) continue;
          const kept = skipImages ? selected.filter((block) => block.kind !== "image") : selected;
          if (kept.length < selected.length) skippedImages = true;
          if (!kept.length) continue;
          for (const block of kept) {
            if (block.kind === "image") imageCount += 1;
            else fileCount += 1;
          }
          attachmentMessages.push(kept);
        }
      }
      if (modelProvider && modelId && (fileCount > 0 || imageCount > 0)) {
        const contextError = evaluateHelperContextWindow(
          modelProvider,
          modelId,
          promptText,
          capabilities,
          { files: fileCount, images: imageCount },
        );
        if (contextError) return { status: "context_too_small" as const, error: contextError };
      }
      // Only this turn's live worker may start one, but the card is not part of the turn: a turn
      // ending settles its own helper cards as stopped, while this helper keeps working.
      await assertRunCanWriteHistory(tx, runId, { lease: runLeaseFor(deps, runId) });
      const card: HelperBlock = {
        kind: "subagent",
        agentId: input.executionId,
        name: input.name,
        task: input.task,
        status: "running",
        startedAt: new Date().toISOString(),
        batchId,
        waitMode,
        ...(templateName ? { template: templateName } : {}),
        ...(templateReadOnly !== undefined ? { readOnly: templateReadOnly } : {}),
        ...(templateMaxToolCalls !== undefined ? { maxToolCalls: templateMaxToolCalls } : {}),
        ...(modelProvider && modelId ? { modelProvider, modelId } : {}),
      };
      const message = await createThreadMessageInTransaction(tx, {
        threadId: thread.id,
        role: "bot",
        blocks: [card],
        botId: bot.id,
        markUnread: false,
      });
      const event = await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: thread.id,
        botId: bot.id,
        type: "thread.message.created",
        payload: { messageId: message.id, role: "bot", blocks: [card] },
      });
      // The helper's own thread: no chat list shows it, nothing sent to the bot waits behind the
      // helper, and it goes when the bot is deleted. A helper started from a private chat keeps that
      // member on its thread so exports, departures and row security keep its content private too.
      const helperThread = await tx.thread.create({
        data: {
          spaceId: run.spaceId,
          userId: run.userId,
          helperBotId: bot.id,
          ...(ctx.privateMemberUserId ? { memberUserId: ctx.privateMemberUserId } : {}),
        },
        select: { id: true },
      });
      const task = await tx.task.create({
        data: {
          spaceId: run.spaceId,
          botId: bot.id,
          threadId: helperThread.id,
          userId: run.userId,
          prompt: promptText,
          status: "queued",
        },
      });
      const helperRun = await tx.run.create({
        data: {
          spaceId: run.spaceId,
          botId: bot.id,
          threadId: helperThread.id,
          taskId: task.id,
          userId: run.userId,
          status: "queued",
          trigger: BACKGROUND_HELPER_TRIGGER,
          sourceMessageId: message.id,
          delegatedFromRunId: runId,
          clientNonce,
          ...(modelProvider && modelId ? { modelProvider, modelId, modelPinned: true } : {}),
          ...(templateThinkingLevel ? { thinkingLevel: templateThinkingLevel } : {}),
        },
        select: { id: true },
      });
      // One message per source message, as they came, so the helper reads the newest one's pictures.
      for (const attachments of attachmentMessages) {
        const input = await createThreadMessageInTransaction(tx, {
          threadId: helperThread.id,
          role: "user",
          authorUserId: run.userId,
          botId: bot.id,
          runId: helperRun.id,
          blocks: attachments,
          markUnread: false,
        });
        await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: helperThread.id,
          botId: bot.id,
          runId: helperRun.id,
          type: "thread.message.created",
          payload: { messageId: input.id, role: "user", blocks: attachments },
        });
      }
      return {
        status: "started" as const,
        cardId: message.id,
        eventSeq: event.seq,
        helperRunId: helperRun.id,
        skippedImages,
      };
    }, THREAD_LOCK_TRANSACTION_OPTIONS);
  };
  let committed = await commitHelper();
  if (committed.status === "context_too_small" && canFallbackToParent()) {
    fellBackFrom = { provider: modelProvider, id: modelId };
    modelProvider = parentProvider;
    modelId = parentModelId;
    capabilities =
      modelProvider && modelId
        ? await resolveHelperModelCapabilities(ctx, modelProvider, modelId)
        : {};
    committed = await commitHelper();
  }
  if (committed.status === "full") {
    return {
      error: backgroundHelperLimitNote(maxParallelSubagents()),
    };
  }
  if (committed.status === "context_too_small") {
    return committed.error;
  }
  if (committed.helperRunId) {
    await deps.events.notify(thread.id, committed.eventSeq);
    await wakeRun(deps.jobs, committed.helperRunId);
  }
  return started(committed.cardId, committed.skippedImages);
}

/**
 * Settle a finished helper's card and bring its result back to the chat that started it as a
 * new turn. Each helper returns once; a helper the user stopped only settles its card.
 */
export async function returnHelperOutcome(
  deps: HelperDeps,
  run: {
    id: string;
    spaceId: string;
    botId: string;
    userId: string;
    sourceMessageId?: string | null;
  },
  outcome: { status: "completed" | "failed" | "stopped"; text: string },
) {
  // The card's chat, read first so the lock below can come before any other row.
  const source = run.sourceMessageId
    ? await deps.prisma.message.findUnique({
        where: { id: run.sourceMessageId },
        select: { threadId: true },
      })
    : null;
  const committed = await deps.prisma.$transaction(async (tx) => {
    // Same lock order as clearing chat (and the cloud-agent wake): thread first.
    if (source) await tx.$queryRaw`SELECT id FROM threads WHERE id = ${source.threadId} FOR UPDATE`;
    const claimed = await tx.run.updateMany({
      where: {
        id: run.id,
        trigger: BACKGROUND_HELPER_TRIGGER,
        status: { in: ["completed", "failed", "cancelled"] },
        botOutcomeReturnedAt: null,
      },
      data: { botOutcomeReturnedAt: new Date() },
    });
    if (claimed.count !== 1 || !source || !run.sourceMessageId) return null;
    const card = await tx.message.findFirst({
      where: { id: run.sourceMessageId, threadId: source.threadId },
      select: {
        id: true,
        threadId: true,
        blocks: true,
        thread: {
          select: {
            groupId: true,
            memberUserId: true,
            group: {
              select: {
                archivedAt: true,
                members: { where: { botId: run.botId }, select: { botId: true } },
              },
            },
          },
        },
      },
    });
    const blocks = card ? storedMessageBlocks(card) : [];
    const helper = blocks.find((block): block is HelperBlock => block.kind === "subagent");
    // The chat was cleared since: nothing is left to settle or answer.
    if (!card || !helper) return null;
    if (outcome.status !== "completed") {
      const requests = await tx.message.findMany({
        where: { threadId: card.threadId, runId: run.id, role: "bot" },
        select: { id: true, blocks: true },
      });
      for (const request of requests) {
        const denied = changeMessageBlocks(request, (block) =>
          block.kind === "ask" && isApprovalAskBlock(block) && block.status !== "answered"
            ? { ...block, status: "answered" as const, answer: "deny" }
            : block,
        );
        if (!denied) continue;
        await tx.message.update({
          where: { id: request.id },
          data: { blocks: denied.stored },
        });
        await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: card.threadId,
          botId: run.botId,
          type: "thread.message.updated",
          runId: run.id,
          allowCancelledRun: true,
          payload: { messageId: request.id, role: "bot", blocks: denied.blocks },
        });
      }
    }
    const result =
      outcome.status === "stopped"
        ? STOPPED_HELPER_RESULT
        : helperResultText(outcome.text.trim() || "done.", undefined, RESULT_LIMIT);
    const settle = async (
      detail?: Pick<HelperBlock, "activity" | "filesMessageId">,
      wakeRunId?: string,
    ) => {
      const [runStats, usageAgg] = await Promise.all([
        tx.run.findUnique({
          where: { id: run.id },
          select: { modelProvider: true, modelId: true, startedAt: true, completedAt: true },
        }),
        tx.usageRecord.aggregate({
          where: { runId: run.id },
          _sum: { inputTokens: true, outputTokens: true, totalTokens: true },
        }),
      ]);
      const startedAt = runStats?.startedAt?.toISOString() ?? helper.startedAt;
      const finishedAt = (runStats?.completedAt ?? new Date()).toISOString();
      const startedMs = startedAt ? Date.parse(startedAt) : Number.NaN;
      const finishedMs = Date.parse(finishedAt);
      const durationMs =
        Number.isFinite(startedMs) && Number.isFinite(finishedMs)
          ? Math.max(0, Math.round(finishedMs - startedMs))
          : helper.durationMs;
      const resolvedProvider = runStats?.modelProvider ?? helper.modelProvider;
      const resolvedModelId = runStats?.modelId ?? helper.modelId;
      const inputTokens = nonNegativeInt(usageAgg._sum.inputTokens);
      const outputTokens = nonNegativeInt(usageAgg._sum.outputTokens);
      const totalTokens = nonNegativeInt(usageAgg._sum.totalTokens);
      const usage =
        inputTokens !== undefined || outputTokens !== undefined || totalTokens !== undefined
          ? {
              ...(inputTokens !== undefined ? { inputTokens } : {}),
              ...(outputTokens !== undefined ? { outputTokens } : {}),
              ...(totalTokens !== undefined ? { totalTokens } : {}),
            }
          : helper.usage;
      const settled: HelperBlock = {
        ...helper,
        status: outcome.status === "completed" ? "completed" : "failed",
        ...detail,
        ...(resolvedProvider ? { modelProvider: resolvedProvider } : {}),
        ...(resolvedModelId ? { modelId: resolvedModelId } : {}),
        ...(startedAt ? { startedAt } : {}),
        finishedAt,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(usage ? { usage } : {}),
        progress: undefined,
        result,
      };
      const next = changeMessageBlocks(card, (block) => (block === helper ? settled : block));
      if (!next) return null;
      const nextBlocks = next.blocks;
      await tx.message.update({ where: { id: card.id }, data: { blocks: next.stored } });
      const event = await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: card.threadId,
        botId: run.botId,
        type: "thread.message.updated",
        payload: { messageId: card.id, role: "bot", blocks: nextBlocks },
      });
      return { threadId: card.threadId, eventSeq: event.seq, wakeRunId };
    };
    if (
      outcome.status === "stopped" ||
      (card.thread?.group && (card.thread.group.archivedAt || !card.thread.group.members.length))
    )
      return settle();
    // Like the cloud-agent wake: only for a person still in the space and a bot still active
    // there. In a shared space that bot may be another member's; the turn runs as this person.
    const [member, bot] = await Promise.all([
      tx.spaceMember.findUnique({
        where: { spaceId_userId: { spaceId: run.spaceId, userId: run.userId } },
        select: { id: true },
      }),
      tx.bot.findFirst({
        where: { id: run.botId, spaceId: run.spaceId, archivedAt: null },
        select: { id: true },
      }),
    ]);
    if (!member || !bot) return settle();
    // Only the helper's own thread: whatever it already posted to this chat (an ask) is there.
    const replies = await tx.message.findMany({
      where: { runId: run.id, role: "bot", threadId: { not: card.threadId } },
      orderBy: { seq: "asc" },
      select: { id: true, blocks: true },
    });
    const output = replies.flatMap((reply) => storedMessageBlocks(reply));
    // Only public action labels and counts, never notes, tool arguments or private text.
    const activity = output.flatMap((block) =>
      block.kind === "steps" ? block.steps.map(({ label, count }) => ({ label, count })) : [],
    );
    const attachments = await shownInParentChat(
      tx,
      run,
      {
        groupId: card.thread?.groupId ?? null,
        memberUserId: card.thread?.memberUserId ?? null,
      },
      output,
    );
    let wakePrompt = resultPrompt(helper.name, outcome.status, result);
    let wakeClientNonce = `helper-result:${run.id}`;
    let shouldWake = true;
    const waitMode = helper.waitMode ?? "each";
    const batchId = helper.batchId;
    if (batchId && waitMode !== "each") {
      const currentMeta = await tx.run.findUnique({
        where: { id: run.id },
        select: { delegatedFromRunId: true },
      });
      const delegatedFromRunId = currentMeta?.delegatedFromRunId;
      if (delegatedFromRunId) {
        const siblingRuns = await tx.run.findMany({
          where: {
            spaceId: run.spaceId,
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
              where: { id: { in: siblingCardIds }, threadId: card.threadId },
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
        if (batchSiblings.length >= 2) {
          if (waitMode === "any") {
            wakeClientNonce = `helper-batch-any:${delegatedFromRunId}:${batchId}`;
            const existingWake = await tx.run.findFirst({
              where: { spaceId: run.spaceId, clientNonce: wakeClientNonce },
              select: { id: true },
            });
            if (existingWake) {
              shouldWake = false;
            } else {
              wakePrompt = batchResultPrompt(batchId, [
                { name: helper.name, status: outcome.status, result },
              ]);
            }
          } else {
            const allSettled = batchSiblings.every(
              ({ row }) =>
                row.id === run.id ||
                ((row.status === "completed" ||
                  row.status === "failed" ||
                  row.status === "cancelled") &&
                  row.botOutcomeReturnedAt != null),
            );
            if (!allSettled) {
              shouldWake = false;
            } else {
              wakeClientNonce = `helper-batch:${delegatedFromRunId}:${batchId}`;
              const existingWake = await tx.run.findFirst({
                where: { spaceId: run.spaceId, clientNonce: wakeClientNonce },
                select: { id: true },
              });
              if (existingWake) {
                shouldWake = false;
              } else {
                const items = batchSiblings.flatMap(({ row, block }) => {
                  if (!block) return [];
                  if (row.id === run.id) {
                    return [{ name: helper.name, status: outcome.status, result }];
                  }
                  if (block.result === STOPPED_HELPER_RESULT) return [];
                  return [
                    {
                      name: block.name,
                      status:
                        block.status === "failed" ? ("failed" as const) : ("completed" as const),
                      result: block.result ?? "done.",
                    },
                  ];
                });
                wakePrompt = batchResultPrompt(batchId, items);
              }
            }
          }
        }
      }
    }
    if (!shouldWake) {
      let filesMessageId: string | undefined;
      if (attachments.length) {
        const attached = await createThreadMessageInTransaction(tx, {
          threadId: card.threadId,
          botId: run.botId,
          role: "bot",
          blocks: attachments,
        });
        if (attachments.some((block) => block.kind === "file" || block.kind === "image"))
          filesMessageId = attached.id;
        await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: card.threadId,
          botId: run.botId,
          type: "thread.message.created",
          payload: { messageId: attached.id, role: "bot", blocks: attachments },
        });
      }
      return settle({
        ...(activity.length ? { activity } : {}),
        ...(filesMessageId ? { filesMessageId } : {}),
      });
    }
    const task = await tx.task.create({
      data: {
        spaceId: run.spaceId,
        botId: run.botId,
        threadId: card.threadId,
        userId: run.userId,
        prompt: wakePrompt,
        status: "queued",
      },
    });
    const wake = await tx.run.create({
      data: {
        spaceId: run.spaceId,
        botId: run.botId,
        threadId: card.threadId,
        taskId: task.id,
        userId: run.userId,
        status: "queued",
        trigger: HELPER_RESULT_TRIGGER,
        delegatedFromRunId: run.id,
        clientNonce: wakeClientNonce,
      },
      select: { id: true },
    });
    // The last model turn may already have started when the user replied.
    // Let this helper's result turn take any reply the helper missed.
    await tx.steeringMessage.updateMany({
      where: {
        runId: run.id,
        message: { threadId: card.threadId, replyToMessageId: card.id },
        ...(outcome.status === "completed" ? { claimedAt: null } : {}),
      },
      data: { runId: wake.id, claimedAt: null },
    });
    let filesMessageId: string | undefined;
    if (attachments.length) {
      const attached = await createThreadMessageInTransaction(tx, {
        threadId: card.threadId,
        botId: run.botId,
        role: "bot",
        runId: wake.id,
        blocks: attachments,
      });
      if (attachments.some((block) => block.kind === "file" || block.kind === "image"))
        filesMessageId = attached.id;
      await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: card.threadId,
        botId: run.botId,
        runId: wake.id,
        type: "thread.message.created",
        payload: { messageId: attached.id, role: "bot", blocks: attachments },
      });
    }
    return settle(
      { ...(activity.length ? { activity } : {}), ...(filesMessageId ? { filesMessageId } : {}) },
      wake.id,
    );
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (!committed) return;
  await deps.events.notify(committed.threadId, committed.eventSeq);
  if (committed.wakeRunId && deps.jobs) await wakeRun(deps.jobs, committed.wakeRunId);
}

type ShownBlock = Extract<
  MessageBlock,
  { kind: "file" | "image" | "app" | "products" | "chart" | "page" }
>;
const SHOWN_KINDS = new Set<MessageBlock["kind"]>([
  "file",
  "image",
  "app",
  "products",
  "chart",
  "page",
]);

/**
 * What a helper showed that its parent chat shows too: files, images, widgets, product cards,
 * charts and the latest card of each page, never its private text or steps. A widget or page is
 * forwarded only when this bot made it for this chat's group (or no group), in this Space, and a
 * page from a member's private chat only into that chat.
 */
async function shownInParentChat(
  tx: Prisma.TransactionClient,
  run: { spaceId: string; botId: string; userId: string },
  chat: { groupId: string | null; memberUserId: string | null },
  blocks: MessageBlock[],
): Promise<ShownBlock[]> {
  const { groupId, memberUserId } = chat;
  const kept = blocks.filter((block): block is ShownBlock => SHOWN_KINDS.has(block.kind));
  // Each page keeps only its newest version's card, where that card came.
  const latest = new Map<string, ShownBlock & { kind: "page" }>();
  for (const block of kept) {
    if (block.kind !== "page") continue;
    const shown = latest.get(block.pageId);
    if (!shown || block.version >= shown.version) latest.set(block.pageId, block);
  }
  const candidates = kept.filter(
    (block) => block.kind !== "page" || latest.get(block.pageId) === block,
  );
  const appIds = candidates.flatMap((block) => (block.kind === "app" ? [block.artifactId] : []));
  const pageIds = candidates.flatMap((block) => (block.kind === "page" ? [block.pageId] : []));
  // Not by run: identical widget HTML is stored once and reused by later runs.
  const apps = appIds.length
    ? await tx.artifact.findMany({
        where: {
          id: { in: appIds },
          spaceId: run.spaceId,
          botId: run.botId,
          groupId,
          memberUserId,
          mimeType: MCP_APP_MIME_TYPE,
        },
        select: { id: true },
      })
    : [];
  const ownPages = pageIds.length
    ? await tx.page.findMany({
        where: {
          id: { in: pageIds },
          ...chatResourceScope({ ...run, groupId, memberUserId }),
        },
        select: { id: true },
      })
    : [];
  const appOk = new Set(apps.map(({ id }) => id));
  const pageOk = new Set(ownPages.map(({ id }) => id));
  return candidates.filter(
    (block) =>
      (block.kind !== "app" || appOk.has(block.artifactId)) &&
      (block.kind !== "page" || pageOk.has(block.pageId)),
  );
}
