import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { isModelImageBlock, modelRoleConnectionId } from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  containsMeetingTranscript,
  humanizeToolName,
  isAppConnectionFollowUp,
  redactSecrets,
} from "@rakazo/core";
import {
  isDatabaseUnavailable,
  loadRunTurnCheckpoint,
  recordUsage,
  saveRunTurnCheckpoint,
  storedMessageBlocks,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { isTerminatingReplyResult, isToolPauseResult } from "../../approvals/approval-effect.js";
import { buildAgentMemoryPrompt } from "../../memory/memory-context.prompt.js";
import { prepareRoutineScript } from "../../routines/routine-script.js";
import { isStrategicInitiativeRun } from "../../routines/strategic-initiative.js";
import { personSpeaker } from "../../runtime/context/history-speakers.js";
import { turnMediaLoader } from "../../storage/thread-artifacts.js";
import { backgroundHelpersAllowed, HELPER_RUN_LIMITS } from "../../tasks/background-helpers.js";
import { builtinAgentTools } from "../../tools/builtin.tool-definition.js";
import { promptVersion } from "../assembly/prompt-version.js";
import { snapshotReply } from "../assembly/reply-snapshot.js";
import type { AssembledTurn } from "../assembly/run-assembly.js";
import type { RunContext } from "../assembly/run-context.js";
import { markReadOutsideContent, saveTurnCheckpoint } from "../assembly/run-context.js";
import {
  botEmailInstruction,
  currentTurnDataPrompt,
  runIdentityInstruction,
  userTurnInstructions,
} from "../assembly/run-instructions.prompt.js";
import {
  GROUP_UNADDRESSED_REPLY_GUIDANCE,
  runReplyGuidance,
} from "../assembly/run-replies.prompt.js";
import type { RunExecutorServices, RunHold } from "../lifecycle/run-attempt.js";
import { bindRunShutdown } from "../lifecycle/run-attempt.js";
import { completeRun } from "../lifecycle/run-complete.js";
import { failRun, handoffEndedTurn, requeueRunAfterDatabaseOutage } from "../lifecycle/run-fail.js";
import { searchRunTools } from "../tools/run-tool-search.js";
import {
  COMPUTER_TOOL_NAMES,
  followUpsOffered,
  offeredFleetTools,
} from "../tools/run-tool-selection.js";
import { applyTool } from "../tools/run-tools.js";
import { consumeRunEvents, handbackSaveTarget } from "./run-turn.js";
import { claimRunSteering } from "./run-turn-images.js";
import {
  appendToolCompletionAudit,
  SECRET_TOOL,
  toolCompletionOutcome,
} from "./tool-completion-audit.js";
import {
  FAN_OUT_WARNING_AT,
  fanOutWarningText,
  MAX_DISTINCT_CALLS_PER_TOOL,
  SHELL_ERROR_WARNING_AT,
  shellErrorWarningText,
  toolResultFingerprint,
} from "./tool-loop.js";
import { refusalCode } from "./tool-refusal.js";
import { toolResultError } from "./tool-result-error.js";
import { keepToolStepResult } from "./tool-step-calls.js";

export async function runModelTurn(
  services: RunExecutorServices,
  hold: RunHold,
  turn: AssembledTurn,
) {
  const { deps, runId, workerId, fence } = hold;
  const { checkpointLoadError } = turn.saved;
  const { context } = turn.connected;
  const { resolved } = turn.model;
  const { activeModel } = turn.fallbacks;
  const { ctx } = turn;
  const { state } = turn.ctx;
  const finish = () => {
    const checkpoint = ctx.computer.checkpoint;
    if (
      deps.checkpointShutdownSignal &&
      !deps.shutdownSignal?.aborted &&
      state.lease.valid &&
      (checkpoint.hasLocalChanges() || checkpoint.pendingTarget())
    ) {
      bindRunShutdown(hold, deps.checkpointShutdownSignal);
    }
    return completeRun(ctx);
  };
  // Shutdown must not finalize the attempt. The finally block queues the run
  // when this worker still owns it.
  const interruptedByShutdown = async () => {
    if (!deps.shutdownSignal?.aborted) return false;
    if (!ctx.state.terminalCheckpointComplete) {
      await ctx.computer.checkpoint.flush().catch(() => undefined);
      if (state.lease.valid && ctx.computer.checkpoint.hasLocalChanges())
        await bestEffort("run.save_interrupted_workspace", saveInterruptedWorkspace(ctx));
    }
    return true;
  };
  try {
    if (checkpointLoadError) throw checkpointLoadError;
    // Recorded only once setup is done, so a setup failure is not charged to the prompt.
    // A label for comparing releases: failing to record it never fails the run.
    await Promise.resolve()
      .then(() =>
        deps.prisma.run.updateMany({
          where: { id: runId, status: "running", leaseOwner: workerId, leaseFence: fence },
          data: { promptVersion: promptVersion() },
        }),
      )
      .catch((error: unknown) => getLogger().warn("run.prompt_version_failed", { error }));
    const request = modelTurnRequest(services, hold, turn);
    request.routineScript = await prepareRoutineScript(ctx, request, turn.prompt.basePrompt);
    const runtimeEvents = deps.runtime.run(request, {
      ...context,
      signal: AbortSignal.any([context.signal, ctx.runtimeAbortController.signal]),
    });
    if (await consumeRunEvents(ctx, runtimeEvents)) return;
    if (await interruptedByShutdown()) return;
    await finish();
  } catch (turnError) {
    if (await interruptedByShutdown()) return;
    let caughtError = turnError;
    if (handoffEndedTurn(state, caughtError)) {
      try {
        await finish();
        return;
      } catch (completionError) {
        caughtError = completionError;
      }
    }
    if (isDatabaseUnavailable(caughtError)) {
      await requeueRunAfterDatabaseOutage(ctx);
      return;
    }
    await failRun(ctx, caughtError, {
      ownCredential: resolved.ownCredential,
      active: activeModel,
    });
  }
}

function modelTurnRequest(
  services: RunExecutorServices,
  hold: RunHold,
  turn: AssembledTurn,
): AgentRunRequest {
  const { contextStrategy, resolveConnectedModel } = services;
  const { deps, run, runId, workerId, fence, secrets: runSecrets } = hold;
  const { takeoverResume } = hold.takeover;
  const { checkpointModelResolver } = turn.saved;
  const { agentEnvironmentInstruction, bot, thread } = turn.records;
  const { context } = turn.connected;
  const { people, speakers } = turn.thread;
  const {
    allowSilentEmptyRun,
    currentRunRequiresImageInput,
    currentTurnImages,
    currentTurnMessage,
    emptyResponseText,
    groupReplyOptional,
    memoryDocuments,
    scratchpadContext,
    ticketContext,
    turnBlocks,
  } = turn.turnContext;
  const { scripted } = turn.model;
  const { currentTurnFiles, pendingTurnFiles } = turn.computer;
  const {
    botEmail,
    computerModel,
    disabledBuiltinTools,
    emailInbox,
    groupContext,
    mainRunModel,
    messagingContext,
    ownerStartedRun,
    pageBrowserAllowed,
    replyMode,
    sourceMessage,
    userComputer,
  } = turn.capabilities;
  const { helperDepth, strategicBuiltins, taskCatalogInstruction, tools, unavailableToolReasons } =
    turn.tools;
  const { computerInstruction, workspaceInstruction } = turn.computerInstructions;
  const {
    agentSkillsLine,
    botDirectory,
    hasHistoricalContext,
    pluginLine,
    prompt,
    runtimeHistory,
    resumeHistoryMessageIds,
    resumeAnswerReplyContexts,
    taskPrompt,
    taughtSkillsLine,
    turnCheckpoint,
  } = turn.prompt;
  const {
    activeModel,
    fallbackKey,
    fallbackModelIds,
    fallbackModelKeys,
    fallbackModels,
    verbatimMcpServers,
  } = turn.fallbacks;
  const { ctx } = turn;
  const { script, state } = turn.ctx;
  const { effects } = turn.ctx.state;
  // The scripted runtime interprets the prompt as fixture commands.
  const currentTurnDataInPrompt = !scripted;
  // Each document is hidden whole before it is cut to fit; the rest covers headings.
  const memoryText = buildAgentMemoryPrompt(
    memoryDocuments,
    undefined,
    (content) => redactSecrets(content, runSecrets),
    taskPrompt,
  ).text;
  const redactedMemoryContext = memoryText ? redactSecrets(memoryText, runSecrets) : undefined;
  const redactedScratchpadContext = scratchpadContext
    ? redactSecrets(scratchpadContext, runSecrets)
    : undefined;
  // Keep these snapshots on the live turn. Replayed history comes from stored chat messages.
  const redactedTicketContext = ticketContext
    ? redactSecrets(ticketContext, runSecrets)
    : undefined;
  const turnData = currentTurnDataInPrompt
    ? currentTurnDataPrompt(redactedMemoryContext, redactedScratchpadContext, redactedTicketContext)
    : undefined;
  const helperCard =
    run.trigger === BACKGROUND_HELPER_TRIGGER && sourceMessage
      ? storedMessageBlocks(sourceMessage).find((block) => block.kind === "subagent")
      : undefined;
  const helperLimits =
    run.trigger === BACKGROUND_HELPER_TRIGGER
      ? helperCard?.maxToolCalls
        ? { ...HELPER_RUN_LIMITS, wrapUpAfterToolCalls: helperCard.maxToolCalls }
        : HELPER_RUN_LIMITS
      : undefined;
  return {
    botId: bot.id,
    verbatimMcpServers,
    threadId: thread.id,
    runId,
    userTriggered: run.trigger === "user",
    ...(run.trigger === "user" &&
    !turnCheckpoint &&
    !currentTurnImages?.length &&
    taskPrompt.trim() === "/compact"
      ? { compactSession: true }
      : {}),
    usageOperationKind: run.trigger === BACKGROUND_HELPER_TRIGGER ? "subagent" : "answer",
    routineId: run.routineId,
    // Runtimes replay the original request because the new prompt only announces the connection.
    sourceMessageId: isAppConnectionFollowUp(run) ? null : run.sourceMessageId,
    onUsage: async (event) => {
      await recordUsage(deps.prisma, event, {
        spaceId: run.spaceId,
        botId: bot.id,
        userId: run.userId,
        runId,
        parentRunId: runId,
        operationId: runId,
      });
    },
    prompt: turnData ? `${prompt}\n\n${turnData}` : prompt,
    ...(speakers &&
    (run.trigger === "user" || (run.trigger === "follow_up" && sourceMessage?.role === "user"))
      ? { promptSpeaker: personSpeaker(people, run.userId) }
      : {}),
    // Keep an explicit executor override, but let the runtime select
    // cache-aware context for connections declaring a cache window.
    contextStrategy: deps.contextStrategy,
    ...(helperLimits ?? {}),
    recentRoutineHistory: turn.records.historyReach === "recent",
    instructions: userTurnInstructions({
      botInstructions: [
        runIdentityInstruction(bot, run.trigger),
        botEmail
          ? botEmailInstruction(botEmail, {
              // Only the tools this bot has: its owner may turn any of them off.
              read: emailInbox && !disabledBuiltinTools.has("read_email"),
              send: emailInbox && Boolean(deps.email) && !disabledBuiltinTools.has("send_email"),
              delete: emailInbox && !disabledBuiltinTools.has("delete_email"),
            })
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
      groupContext: groupReplyOptional
        ? [groupContext, GROUP_UNADDRESSED_REPLY_GUIDANCE].filter(Boolean).join("\n")
        : groupContext,
      messagingContext,
      currentTurnDataInPrompt,
      redactedTicketContext: currentTurnDataInPrompt ? undefined : redactedTicketContext,
      hasHistoricalContext,
      // A background helper is not offered the history tools, so it gets no guidance on them.
      historyRetrievalEnabled:
        contextStrategy !== "current" && tools.some((tool) => tool.name === "search_history"),
      historyMyChats: ctx.source.myChatsAllowed,
      computerInstruction,
      pageBrowserAllowed,
      taskCatalogInstruction,
      workspaceInstruction,
      agentEnvironmentInstruction,
      botDirectory,
      pluginLine,
      agentSkillsLine,
      taughtSkillsLine,
      replyGuidance: runReplyGuidance(run.trigger, replyMode),
      // These runs get a narrow tool set, so guidance names only the tools they have.
      disabledBuiltinTools:
        isStrategicInitiativeRun(run) || run.trigger === BACKGROUND_HELPER_TRIGGER
          ? new Set(
              builtinAgentTools
                .map((tool) => tool.name)
                .filter((name) => !strategicBuiltins.some((tool) => tool.name === name)),
            )
          : turn.computer.computerAvailable
            ? disabledBuiltinTools
            : new Set([...disabledBuiltinTools, ...COMPUTER_TOOL_NAMES]),
      offeredFleetTools: offeredFleetTools(strategicBuiltins),
      followUpsOffered: followUpsOffered(strategicBuiltins, ownerStartedRun, run.trigger),
      backgroundHelpersAllowed: backgroundHelpersAllowed({
        trigger: run.trigger,
        helperDepth,
      }),
      memoryRecallOffered: tools.some((tool) => tool.name === "recall_memory"),
      userComputer,
    })
      .filter((instruction): instruction is string => Boolean(instruction))
      .join("\n\n"),
    history: runtimeHistory,
    currentTurnImages,
    loadTurnMedia:
      run.trigger === "user" &&
      ownerStartedRun &&
      !turnCheckpoint &&
      !turn.records.conversationThread.groupId
        ? turnMediaLoader(deps, turnBlocks, context)
        : undefined,
    currentRunRequiresImageInput,
    currentTurnImageFileFallback: Boolean(
      currentTurnImages?.length &&
        currentTurnFiles.length &&
        !turnBlocks?.some((block) => isModelImageBlock(block) && block.imageHandling === "confirm"),
    ),
    tools,
    unavailableToolReasons,
    // The live array: secrets learned later in the run redact too.
    secrets: runSecrets,
    model: mainRunModel,
    computerModel,
    fallbackModels: fallbackModels.map((choice) => ({
      provider: choice.provider,
      id: choice.modelId,
      connectionId: modelRoleConnectionId(choice),
      thinkingLevel: choice.thinkingLevel,
    })),
    resolveFallbackModel:
      checkpointModelResolver || fallbackModelKeys.size
        ? async (provider, modelId, connectionId) => {
            if (checkpointModelResolver?.has(provider, modelId, connectionId))
              return checkpointModelResolver(provider, modelId, connectionId);
            const key = fallbackKey(provider, modelId, connectionId);
            if (!fallbackModelKeys.has(key)) throw new Error("Backup model is not selected");
            return resolveConnectedModel(
              { userId: run.userId, spaceId: run.spaceId },
              provider,
              modelId,
              (values) => runSecrets.push(...values),
              true,
              fallbackModels.find(
                (candidate) =>
                  fallbackKey(
                    candidate.provider,
                    candidate.modelId,
                    modelRoleConnectionId(candidate),
                  ) === key,
              )?.thinkingLevel ?? null,
              connectionId,
            );
          }
        : undefined,
    onModelChange: async (provider, modelId, computerMode) => {
      const roleModel =
        [mainRunModel, computerModel].some(
          (model) => model?.provider === provider && model.id === modelId,
        ) || checkpointModelResolver?.hasModel(provider, modelId);
      if (!roleModel && !fallbackModelIds.has(fallbackKey(provider, modelId))) {
        throw new Error("Model is not selected");
      }
      // The run's model is what retries and pins rerun; computer mode is a detour from it.
      if (!computerMode) {
        const updated = await deps.prisma.run.updateMany({
          where: {
            id: runId,
            status: "running",
            leaseOwner: workerId,
            leaseFence: fence,
          },
          data: { modelProvider: provider, modelId },
        });
        if (updated.count !== 1) {
          throw new Error("Run lease was lost before the backup model could be used");
        }
      }
      activeModel["model.provider"] = provider;
      activeModel["model.id"] = modelId;
      if (!computerMode) {
        const matchedFallback = fallbackModels.find(
          (candidate) => candidate.provider === provider && candidate.modelId === modelId,
        );
        state.runModel = {
          id: modelId,
          thinkingLevel: matchedFallback
            ? (matchedFallback.thinkingLevel ?? null)
            : (state.runModel?.thinkingLevel ?? null),
        };
      }
    },
    resumeFromCheckpoint: takeoverResume?.checkpoint,
    turnCheckpoint,
    yieldSignal: deps.stoppingSignal,
    allowQuotaWait:
      run.trigger === "user" && !run.modelPinned && !turn.records.modelLocked && !thread.groupId,
    onCheckpoint: async (capture, executionId) => {
      effects.pendingTurnCheckpoints.set(executionId, capture);
    },
    resumeToolResult: {
      historyMessageIds: resumeHistoryMessageIds,
      content: [{ type: "text", text: takeoverResume?.promptNote ?? taskPrompt }],
    },
    script,
    allowSilentEmpty: allowSilentEmptyRun,
    emptyResponseText,
    executeTool: scripted
      ? undefined
      : async (name, args, executionId, route, observer) => {
          state.runToolDiagnostics ??= {
            total: 0,
            errors: 0,
            refused: 0,
            shellErrors: 0,
            errorSummary: [],
            recentShellCommands: [],
          };
          const diag = state.runToolDiagnostics;
          diag.total += 1;
          if (name === "shell") {
            const command = (args as { command?: unknown } | null)?.command;
            if (typeof command === "string" && command.trim()) {
              pushBoundedDiagnostic(
                diag.recentShellCommands,
                redactSecrets(command.trim().slice(0, 120), runSecrets),
              );
            }
          }
          try {
            const result = await applyTool(ctx, name, args, executionId, route, observer);
            recordToolResultDiagnostics(diag, name, result, runSecrets);
            return appendToolSoftWarnings(ctx, name, result, diag);
          } catch (error) {
            recordToolErrorDiagnostics(diag, name, error, runSecrets);
            throw error;
          } finally {
            await keepTurnForComputerRetry(ctx, executionId);
          }
        },
    searchTools: scripted ? undefined : (request) => searchRunTools(ctx, request),
    resolveModel: scripted
      ? undefined
      : (provider, modelId) =>
          resolveConnectedModel(run, provider, modelId, (values) => runSecrets.push(...values)),
    onTranscript: (transcript) => {
      state.reply.transcript = transcript;
    },
    onToolCompleted: (completion) => {
      if (effects.restoredPending?.executionId === completion.executionId)
        effects.restoredPending = undefined;
      if (!completion.paused) effects.pendingTurnCheckpoints.delete(completion.executionId);
      const outcome = toolCompletionOutcome(completion);
      if (outcome) state.reply.toolOutcomes.set(completion.executionId, outcome);
      keepToolStepResult(state.reply, completion, runSecrets);
      const audited = appendToolCompletionAudit(
        deps,
        {
          spaceId: run.spaceId,
          threadId: thread.id,
          botId: bot.id,
          runId,
        },
        completion,
        runSecrets,
      );
      state.toolResults.set(
        completion.executionId,
        toolResultFingerprint(completion.result, completion.error),
      );
      return audited;
    },
    claimSteering: async (seenIds) => {
      const messages = await claimRunSteering(
        deps,
        {
          threadId: thread.id,
          botId: bot.id,
          runId,
          leaseOwner: workerId,
          leaseFence: fence,
        },
        seenIds,
        context,
        pendingTurnFiles,
        {
          messageId: currentTurnMessage?.id,
          hasImages: Boolean(currentTurnImages?.length),
          computerAvailable: turn.computer.computerAvailable,
          maxInlineImages: turn.turnContext.currentTurnImageInlineLimit,
          canDelegate: tools.some((tool) => tool.name === "run_subagent"),
          maxParallelSubagents: bot.maxParallelSubagents,
          resumeAnswerReplyContexts,
        },
      );
      for (const message of messages) {
        if (containsMeetingTranscript(message.text))
          await markReadOutsideContent(ctx, message.text);
      }
      return messages;
    },
  };
}

/**
 * The computer failed to start, so setup runs the run again. Save the turn as it stood at this
 * call, so the next attempt resumes here instead of asking the model for the whole turn again,
 * whose new wording would repeat what earlier calls already did under new effect keys.
 */
const MAX_DIAGNOSTIC_ITEMS = 5;

function pushBoundedDiagnostic(items: string[], entry: string) {
  const cleaned = entry.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!cleaned) return;
  items.push(cleaned);
  if (items.length > MAX_DIAGNOSTIC_ITEMS) items.splice(0, items.length - MAX_DIAGNOSTIC_ITEMS);
}

function shellExitCode(result: unknown): number | undefined {
  for (const value of [result, (result as { details?: unknown } | null)?.details]) {
    if (!value || typeof value !== "object") continue;
    const { code, exitCode } = value as { code?: unknown; exitCode?: unknown };
    if (typeof code === "number") return code;
    if (typeof exitCode === "number") return exitCode;
  }
  return undefined;
}

function recordToolErrorDiagnostics(
  diag: NonNullable<RunContext["state"]["runToolDiagnostics"]>,
  name: string,
  error: unknown,
  secrets: string[],
  refused = false,
) {
  diag.errors += 1;
  if (refused) diag.refused += 1;
  if (name === "shell") diag.shellErrors = (diag.shellErrors ?? 0) + 1;
  if (SECRET_TOOL.test(name)) return;
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : JSON.stringify(error);
  if (text) pushBoundedDiagnostic(diag.errorSummary, `${name}: ${redactSecrets(text, secrets)}`);
}

function recordToolResultDiagnostics(
  diag: NonNullable<RunContext["state"]["runToolDiagnostics"]>,
  name: string,
  result: unknown,
  secrets: string[],
) {
  const refused = refusalCode(result) !== undefined;
  const err = toolResultError(result);
  if (refused || err !== undefined) {
    recordToolErrorDiagnostics(
      diag,
      name,
      refused ? `refused (${refusalCode(result)})` : err,
      secrets,
      refused,
    );
    return;
  }
  if (name === "shell") {
    const code = shellExitCode(result);
    if (code !== undefined && code !== 0) {
      recordToolErrorDiagnostics(diag, name, `exit code ${code}`, secrets);
    }
  }
}

function appendToolSoftWarnings<T>(
  ctx: RunContext,
  name: string,
  result: T,
  diag: NonNullable<RunContext["state"]["runToolDiagnostics"]>,
): T {
  if (
    ctx.state.approval.pausePending ||
    !result ||
    typeof result !== "object" ||
    isToolPauseResult(result) ||
    isTerminatingReplyResult(result)
  ) {
    return result;
  }
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return result;
  const warnings: string[] = [];
  const fanOutCount = ctx.state.toolFanOut.get(name)?.size ?? 0;
  if (fanOutCount >= FAN_OUT_WARNING_AT && fanOutCount <= MAX_DISTINCT_CALLS_PER_TOOL) {
    ctx.state.fanOutWarnedTools ??= new Set();
    const warned = ctx.state.fanOutWarnedTools;
    if (!warned.has(name)) {
      warned.add(name);
      warnings.push(fanOutWarningText(humanizeToolName(name), fanOutCount));
    }
  }
  if (name === "shell" && !ctx.state.shellErrorWarned) {
    const shellErrors = diag.shellErrors ?? 0;
    if (shellErrors >= SHELL_ERROR_WARNING_AT) {
      ctx.state.shellErrorWarned = true;
      warnings.push(shellErrorWarningText(shellErrors));
    }
  }
  if (warnings.length === 0) return result;
  return {
    ...result,
    content: [...content, { type: "text", text: warnings.join("\n\n") }],
  } as T;
}

async function keepTurnForComputerRetry(ctx: RunContext, executionId: string) {
  const pending = ctx.state.effects.pendingTurnCheckpoints;
  const capture = pending.get(executionId);
  if (!capture || !ctx.computer.lazy.failed) return;
  // Only the first call to see the failure saves the turn.
  pending.clear();
  await bestEffort(
    "run.computer_failure_checkpoint",
    saveTurnCheckpoint(ctx, capture(), snapshotReply(ctx.state.reply)),
  );
}

// A terminal save can time out without a resumable model step. Preserve any
// existing transcript and never invent one just to carry the disk fingerprint.
async function saveInterruptedWorkspace(ctx: RunContext) {
  const pendingWorkspaceSave = await handbackSaveTarget(ctx);
  if (!pendingWorkspaceSave) return;
  const { deps, run, workerId, fence } = ctx;
  const blob = await loadRunTurnCheckpoint(deps.prisma, run);
  await saveRunTurnCheckpoint(
    deps.prisma,
    run,
    workerId,
    fence,
    blob ? JSON.stringify({ ...JSON.parse(blob), pendingWorkspaceSave }) : { pendingWorkspaceSave },
  );
}
