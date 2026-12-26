import type { MessageBlock } from "@rakazo/contracts";
import { helperCardState } from "@rakazo/core";

export type SubagentBlock = Extract<MessageBlock, { kind: "subagent" }>;
type SubagentUsage = NonNullable<SubagentBlock["usage"]>;

type SubagentMessageLike = {
  id: string;
  blocks: MessageBlock[];
};

type SubagentGroup<T extends SubagentMessageLike> = {
  kind: "subagentGroup";
  key: string;
  messages: T[];
};

function isPureSubagentMessage(message: SubagentMessageLike): boolean {
  return message.blocks.length > 0 && message.blocks.every((block) => block.kind === "subagent");
}

/**
 * Collapses consecutive runs of 2+ pure-subagent messages into a single delegation group.
 * Single subagent messages stay untouched so standalone cards keep their compact layout.
 */
export function groupSubagentItems<
  T extends SubagentMessageLike,
  Item extends { kind: "message"; message: T } | { kind: string },
>(
  items: readonly Item[],
  keyFor: (message: T) => string = (message) => message.id,
): Array<Item | SubagentGroup<T>> {
  const result: Array<Item | SubagentGroup<T>> = [];
  let buffer: Array<{ item: Item; message: T }> = [];

  const flush = () => {
    if (buffer.length >= 2) {
      result.push({
        kind: "subagentGroup",
        key: `subagents:${keyFor(buffer[0]!.message)}`,
        messages: buffer.map((entry) => entry.message),
      });
    } else if (buffer.length === 1) {
      result.push(buffer[0]!.item);
    }
    buffer = [];
  };

  for (const item of items) {
    if (item.kind === "message" && "message" in item) {
      const message = item.message as T;
      if (isPureSubagentMessage(message)) {
        buffer.push({ item, message });
        continue;
      }
    }
    flush();
    result.push(item);
  }
  flush();
  return result;
}

/** Concise model identifier for compact cards and delegation rows. */
export function formatSubagentModel(modelProvider?: string, modelId?: string): string | null {
  const id = modelId?.trim();
  const provider = modelProvider?.trim();
  if (id) {
    if (id.includes("/") || !provider) return id;
    return `${provider}/${id}`;
  }
  return provider || null;
}

export function subagentTotalTokens(usage?: SubagentUsage): number | null {
  if (!usage) return null;
  if (typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)) {
    return Math.max(0, Math.round(usage.totalTokens));
  }
  const hasInput = typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens);
  const hasOutput = typeof usage.outputTokens === "number" && Number.isFinite(usage.outputTokens);
  if (!hasInput && !hasOutput) return null;
  return Math.max(0, Math.round((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)));
}

export function formatTokenCount(count: number | null | undefined): string | null {
  if (count == null || !Number.isFinite(count) || count < 0) return null;
  const rounded = Math.round(count);
  if (rounded < 1000) return `${rounded}`;
  if (rounded < 10_000) return `${(rounded / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (rounded < 1_000_000) return `${Math.round(rounded / 1000)}k`;
  return `${(rounded / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function subagentDurationMs(block: SubagentBlock, nowMs: number): number | undefined {
  if (block.status !== "running" && typeof block.durationMs === "number") {
    return Math.max(0, block.durationMs);
  }
  if (!block.startedAt) return block.durationMs;
  const startedMs = Date.parse(block.startedAt);
  if (!Number.isFinite(startedMs)) return block.durationMs;
  if (block.status !== "running") {
    const finishedMs = block.finishedAt ? Date.parse(block.finishedAt) : Number.NaN;
    if (Number.isFinite(finishedMs)) return Math.max(0, Math.round(finishedMs - startedMs));
    return block.durationMs;
  }
  return Math.max(0, Math.round(nowMs - startedMs));
}

export function summarizeSubagentBlocks(blocks: readonly SubagentBlock[], nowMs: number) {
  let running = 0;
  let completed = 0;
  let failed = 0;
  let stopped = 0;
  let totalTokens = 0;
  let hasTokens = false;
  let maxDurationMs: number | undefined;

  for (const block of blocks) {
    if (block.status === "running") {
      running += 1;
    } else {
      const state = helperCardState(block);
      if (state.stopped) stopped += 1;
      else if (state.failed) failed += 1;
      else completed += 1;
    }
    const tokens = subagentTotalTokens(block.usage);
    if (tokens !== null) {
      totalTokens += tokens;
      hasTokens = true;
    }
    const duration = subagentDurationMs(block, nowMs);
    if (duration !== undefined && (maxDurationMs === undefined || duration > maxDurationMs)) {
      maxDurationMs = duration;
    }
  }

  return {
    total: blocks.length,
    running,
    completed,
    failed,
    stopped,
    totalTokens: hasTokens ? totalTokens : null,
    durationMs: maxDurationMs,
  };
}
