import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useNow } from "@rakazo/chat-ui/hooks";
import { ChatMarkdown, LinkifiedText } from "@rakazo/chat-ui/web";
import type { ThreadMessage } from "@rakazo/contracts";
import { formatCompactDuration, helperCardState } from "@rakazo/core";
import { Button, Spinner } from "@rakazo/ui-web";
import { ChevronRight, GitBranch, Square } from "lucide-react";
import { createContext, use, useState } from "react";
import {
  formatSubagentModel,
  formatTokenCount,
  subagentDurationMs,
  subagentTotalTokens,
  summarizeSubagentBlocks,
} from "../../lib/chat/subagent-group";
import { toolActivityPreference } from "../../lib/chat/tool-activity-preference";
import { toolStepCount } from "../../lib/chat/tool-activity-view";
import { IconTooltip } from "../IconTooltip";
import { ChatBubble } from "./ChatBubble";
import { StandaloneToolActivity } from "./ToolActivityDisclosure";

export type SubagentBlock = Extract<ThreadMessage["blocks"][number], { kind: "subagent" }>;

export const HelperDetailsContext = createContext<{
  selected?: SubagentBlock;
  toggle: (message: ThreadMessage, block: SubagentBlock) => void;
} | null>(null);

function useElapsedNow(active: boolean): number {
  return useNow(active ? 1000 : null);
}

export function HelperStatus({ block }: { block: SubagentBlock }) {
  const { stopped, failed } = helperCardState(block);
  return (
    <span className="shrink-0 text-body-sm text-muted-foreground">
      {block.status === "running" ? (
        <Trans>Running</Trans>
      ) : stopped ? (
        <Trans>Stopped</Trans>
      ) : failed ? (
        <Trans>Failed</Trans>
      ) : (
        <Trans>Completed</Trans>
      )}
    </span>
  );
}

function SubagentStats({
  block,
  nowMs,
  className,
}: {
  block: SubagentBlock;
  nowMs: number;
  className?: string;
}) {
  const model = formatSubagentModel(block.modelProvider, block.modelId);
  const duration = formatCompactDuration(subagentDurationMs(block, nowMs));
  const tokens = formatTokenCount(subagentTotalTokens(block.usage));
  if (!model && !duration && !tokens) return null;
  return (
    <span
      data-testid="subagent-stats"
      className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground tabular-nums ${className ?? ""}`}
    >
      {model ? (
        <span data-testid="subagent-model" className="min-w-0 truncate">
          {model}
        </span>
      ) : null}
      {duration ? <span data-testid="subagent-duration">{duration}</span> : null}
      {tokens ? (
        <span data-testid="subagent-tokens">
          <Trans>{tokens} tok</Trans>
        </span>
      ) : null}
    </span>
  );
}

export function HelperDetails({ block }: { block: SubagentBlock }) {
  const { body } = helperCardState(block);
  const showActivity = toolActivityPreference.use();
  const nowMs = useElapsedNow(block.status === "running" && Boolean(block.startedAt));
  const model = formatSubagentModel(block.modelProvider, block.modelId);
  const duration = formatCompactDuration(subagentDurationMs(block, nowMs));
  const totalTokens = formatTokenCount(subagentTotalTokens(block.usage));
  const inputTokens = formatTokenCount(block.usage?.inputTokens);
  const outputTokens = formatTokenCount(block.usage?.outputTokens);
  const hasMetadata = Boolean(model || duration || totalTokens);
  return (
    <div className="flex flex-col gap-2">
      {hasMetadata ? (
        <div
          data-testid="subagent-meta"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground tabular-nums"
        >
          {model ? <span>{model}</span> : null}
          {duration ? <span>{duration}</span> : null}
          {inputTokens || outputTokens ? (
            <span>
              <Trans>
                {inputTokens ?? "0"} in / {outputTokens ?? "0"} out
              </Trans>
            </span>
          ) : totalTokens ? (
            <span>
              <Trans>{totalTokens} tok</Trans>
            </span>
          ) : null}
        </div>
      ) : null}
      <div data-testid="subagent-task" className="w-fit max-w-[84%] self-end">
        <ChatBubble speaker="user">
          <LinkifiedText>{block.task}</LinkifiedText>
        </ChatBubble>
      </div>
      {showActivity && block.activity?.length ? (
        <StandaloneToolActivity
          live={false}
          steps={block.activity}
          stepCount={toolStepCount(block.activity)}
        />
      ) : null}
      {body ? (
        <div data-testid="subagent-body" className="w-fit max-w-[88%] self-start wrap-anywhere">
          <ChatBubble speaker="bot">
            <ChatMarkdown streaming={block.status === "running"}>{body}</ChatMarkdown>
          </ChatBubble>
        </div>
      ) : null}
    </div>
  );
}

// A side chat already occupies the panel. Keep its disclosure inside that conversation.
export function SubagentCard({
  block,
  message,
  onStop,
  showTaskLabel = false,
  grouped = false,
}: {
  block: SubagentBlock;
  message?: ThreadMessage;
  onStop?: () => Promise<unknown>;
  showTaskLabel?: boolean;
  grouped?: boolean;
}) {
  const { t } = useLingui();
  const context = use(HelperDetailsContext);
  const panel = message && context;
  const [expanded, setExpanded] = useState(false);
  const open = panel ? panel.selected === block : expanded;
  const [stopping, setStopping] = useState(false);
  const running = block.status === "running";
  const nowMs = useElapsedNow(running && Boolean(block.startedAt));
  const hasStats = Boolean(
    formatSubagentModel(block.modelProvider, block.modelId) ||
      subagentDurationMs(block, nowMs) !== undefined ||
      subagentTotalTokens(block.usage) !== null,
  );
  return (
    <div
      data-testid="subagent-card"
      className={grouped ? "w-full min-w-0" : "w-[420px] max-w-full"}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel && open ? "helper-panel" : undefined}
          onClick={() => (panel && message ? panel.toggle(message, block) : setExpanded(!expanded))}
          className={`flex min-h-9 min-w-0 cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-start text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted ${grouped ? "flex-1" : ""}`}
        >
          {grouped || (showTaskLabel && block.task) || hasStats ? (
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <GitBranch aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
                <span
                  dir="auto"
                  className="min-w-0 truncate text-body-sm font-medium text-foreground"
                >
                  {block.name}
                </span>
                {running ? (
                  <Spinner aria-hidden className="size-3 shrink-0 motion-reduce:animate-none" />
                ) : null}
                <HelperStatus block={block} />
              </span>
              {showTaskLabel && block.task ? (
                <span
                  data-testid="subagent-task-label"
                  dir="auto"
                  className="truncate ps-6 text-caption text-muted-foreground"
                >
                  {block.task}
                </span>
              ) : null}
              {hasStats ? <SubagentStats block={block} nowMs={nowMs} className="ps-6" /> : null}
            </span>
          ) : (
            <>
              <GitBranch aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
              <span
                dir="auto"
                className="min-w-0 truncate text-body-sm font-medium text-foreground"
              >
                {block.name}
              </span>
              {running ? (
                <Spinner aria-hidden className="size-3 shrink-0 motion-reduce:animate-none" />
              ) : null}
              <HelperStatus block={block} />
            </>
          )}
          <ChevronRight
            aria-hidden
            className={`size-3.5 shrink-0 rtl:rotate-180 ${open && !panel ? "rotate-90" : ""}`}
          />
        </button>
        {running && onStop ? (
          <IconTooltip label={t`Stop`}>
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={t`Stop`}
              disabled={stopping}
              onClick={() => {
                setStopping(true);
                onStop().catch(() => setStopping(false));
              }}
            >
              <Square className="size-3 fill-current" aria-hidden />
            </Button>
          </IconTooltip>
        ) : null}
      </div>
      {!panel && open ? (
        <div className="ms-4 border-s ps-4 py-2">
          <HelperDetails block={block} />
        </div>
      ) : null}
    </div>
  );
}

type SubagentDelegationItem = {
  block: SubagentBlock;
  message?: ThreadMessage;
  onStop?: () => Promise<unknown>;
  key: string;
};

/**
 * Visible grouped panel for 2+ delegated subagents, showing aggregate status,
 * elapsed/final duration, token usage, and each worker's subtask and model.
 */
export function SubagentDelegationPanel({ items }: { items: readonly SubagentDelegationItem[] }) {
  const [open, setOpen] = useState(true);
  const blocks = items.map((item) => item.block);
  const hasRunning = blocks.some((block) => block.status === "running" && Boolean(block.startedAt));
  const nowMs = useElapsedNow(hasRunning);
  const summary = summarizeSubagentBlocks(blocks, nowMs);
  const duration = formatCompactDuration(summary.durationMs);
  const totalTokens = formatTokenCount(summary.totalTokens);

  return (
    <section
      data-testid="subagent-delegation-panel"
      className="w-[460px] max-w-full overflow-hidden rounded-2xl border bg-muted/40"
    >
      <button
        type="button"
        data-testid="subagent-delegation-header"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex min-h-10 w-full cursor-pointer items-center gap-2 px-3 py-2 text-start hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <GitBranch
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.75}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-body-sm font-medium text-foreground">
              <Plural
                value={summary.total}
                one="Delegated to # subagent"
                other="Delegated to # subagents"
              />
            </span>
            {summary.running > 0 ? (
              <Spinner
                aria-hidden
                className="size-3 shrink-0 text-muted-foreground motion-reduce:animate-none"
              />
            ) : null}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground tabular-nums">
            {summary.running > 0 ? (
              <span>
                <Trans>{summary.running} running</Trans>
              </span>
            ) : null}
            {summary.completed > 0 ? (
              <span>
                <Trans>{summary.completed} completed</Trans>
              </span>
            ) : null}
            {summary.failed > 0 ? (
              <span>
                <Trans>{summary.failed} failed</Trans>
              </span>
            ) : null}
            {summary.stopped > 0 ? (
              <span>
                <Trans>{summary.stopped} stopped</Trans>
              </span>
            ) : null}
            {duration ? <span data-testid="subagent-group-duration">{duration}</span> : null}
            {totalTokens ? (
              <span data-testid="subagent-group-tokens">
                <Trans>{totalTokens} tok</Trans>
              </span>
            ) : null}
          </span>
        </span>
        <ChevronRight
          aria-hidden
          className={`size-3.5 shrink-0 text-muted-foreground transition-transform rtl:rotate-180 ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open ? (
        <div
          data-testid="subagent-delegation-list"
          className="divide-y divide-border/60 border-t px-1.5 py-1"
        >
          {items.map((item) => (
            <div key={item.key} data-message-id={item.message?.id} className="py-0.5">
              <SubagentCard
                block={item.block}
                message={item.message}
                onStop={item.onStop}
                showTaskLabel
                grouped
              />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
