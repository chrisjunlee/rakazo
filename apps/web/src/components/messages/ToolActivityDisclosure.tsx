import { Plural, Trans } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type { ThreadMessage } from "@rakazo/contracts";
import { formatCompactDuration } from "@rakazo/core";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@rakazo/ui-web/components/ui/collapsible";
import { AlertTriangle, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Fragment, useState } from "react";
import {
  ACTIVITY_RING_EXPANDED_LINES,
  ACTIVITY_RING_LINES,
  activityRingItems,
  toolStepCount,
} from "../../lib/chat/tool-activity-view";

type StepsBlock = Extract<ThreadMessage["blocks"][number], { kind: "steps" }>;
type ToolStep = StepsBlock["steps"][number];
type RunMeta = StepsBlock["runMeta"];
type LoopGuard = StepsBlock["loopGuard"];

const LOOP_GUARD_REASON_LABELS: Record<NonNullable<LoopGuard>["reason"], string> = {
  repeated_calls: "Repeated calls",
  repeated_results: "Repeated results",
  over_limit_actions: "Over action limit",
  distinct_call_fan_out: "Call fan-out limit",
};

function runMetaParts(runMeta: NonNullable<RunMeta>): string[] {
  const parts: string[] = [];
  if (runMeta.modelId) parts.push(runMeta.modelId);
  if (runMeta.thinkingLevel) parts.push(`thinking: ${runMeta.thinkingLevel}`);
  if (runMeta.routineName) parts.push(runMeta.routineName);
  else if (runMeta.trigger) parts.push(runMeta.trigger);
  if (runMeta.toolCount !== undefined) {
    parts.push(`${runMeta.toolCount} ${runMeta.toolCount === 1 ? "call" : "calls"}`);
  }
  if (runMeta.errorCount !== undefined && runMeta.errorCount > 0) {
    parts.push(`${runMeta.errorCount} ${runMeta.errorCount === 1 ? "error" : "errors"}`);
  }
  return parts;
}

/** While a run is live, only the most recent steps are listed so a long run does not push the chat down. */
export const LIVE_TOOL_STEP_WINDOW = 6;

export function ToolSteps({
  steps,
  currentIndex,
  limit,
}: {
  steps: readonly ToolStep[];
  currentIndex?: number;
  /** Show only the last `limit` steps, with a count of the earlier ones above them. */
  limit?: number;
}) {
  const hidden = limit !== undefined && steps.length > limit ? steps.length - limit : 0;
  const shown = hidden > 0 ? steps.slice(hidden) : steps;
  return (
    <div className="space-y-0.5" data-testid="tool-rows">
      {hidden > 0 ? (
        <div className="text-label leading-5 text-muted-foreground" data-testid="tool-rows-hidden">
          <Plural value={hidden} one="+# earlier step" other="+# earlier steps" />
        </div>
      ) : null}
      {shown.map((step, offset) => {
        const index = hidden + offset;
        const isCurrent = index === currentIndex;
        return (
          <Fragment key={index}>
            {step.note ? (
              <div className="py-1 text-body-sm text-foreground/75" data-testid="tool-step-note">
                <ChatMarkdown>{step.note}</ChatMarkdown>
              </div>
            ) : null}
            <div className="flex min-w-0 items-center gap-2 leading-5">
              <span
                className={`text-label ${
                  isCurrent
                    ? "text-warning motion-safe:animate-[rkPulse_1.2s_ease-in-out_infinite]"
                    : "text-success"
                }`}
              >
                {isCurrent ? "◷" : "✓"}
              </span>
              <span
                className={`min-w-0 flex-1 truncate text-body-sm ${
                  isCurrent ? "text-foreground" : "text-muted-foreground"
                }`}
                title={step.label}
              >
                {step.label}
                {step.count > 1 ? ` ×${step.count}` : ""}
              </span>
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * The tool-activity card. It starts open while the run is live and folds when the run
 * ends. The keyed default keeps manual toggles until the run changes phase.
 */
export function ToolActivityDisclosure({
  live,
  stepCount,
  durationMs,
  runMeta,
  loopGuard,
  children,
}: {
  live: boolean;
  stepCount: number;
  durationMs?: number;
  runMeta?: RunMeta;
  loopGuard?: LoopGuard;
  children: ReactNode;
}) {
  const duration = formatCompactDuration(durationMs);
  const toolCount = stepCount;
  const stoppedByGuard = !live && loopGuard !== undefined;
  const metaParts = runMeta ? runMetaParts(runMeta) : [];
  return (
    <Collapsible
      key={live ? "working" : "actions"}
      defaultOpen={live}
      data-testid="tool-activity"
      data-live={live || undefined}
      data-loop-guard={stoppedByGuard ? loopGuard.reason : undefined}
      className="group"
    >
      <CollapsibleTrigger
        className={`flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-md py-0.5 pe-1.5 text-body-sm font-medium outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
          stoppedByGuard ? "text-warning" : live ? "text-foreground/75" : "text-muted-foreground"
        }`}
      >
        <ChevronRight
          aria-hidden
          size={14}
          strokeWidth={1.8}
          className="transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
        <span className="flex items-center gap-2">
          {stoppedByGuard ? (
            <span className="inline-flex items-center gap-1">
              <AlertTriangle aria-hidden size={13} strokeWidth={2} />
              <span>
                <Trans>Stopped</Trans>
              </span>
              <span className="text-muted-foreground">
                {LOOP_GUARD_REASON_LABELS[loopGuard.reason]}
              </span>
            </span>
          ) : (
            <span>{live ? <Trans>Working…</Trans> : <Trans>Done</Trans>}</span>
          )}
          <span>
            <Plural value={toolCount} one="# tool" other="# tools" />
          </span>
          {!live && duration ? <span>{duration}</span> : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent hiddenUntilFound>
        <div className="ms-[7px] mt-0.5 space-y-1.5 border-s border-border ps-3">
          {metaParts.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-label text-muted-foreground"
              data-testid="tool-run-meta"
              dir="ltr"
            >
              {metaParts.map((part, index) => (
                <span key={index}>{part}</span>
              ))}
            </div>
          ) : null}
          {loopGuard ? (
            <div
              className="space-y-1 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-label text-foreground/85"
              data-testid="loop-guard-diagnostics"
              dir="ltr"
            >
              <div className="flex flex-wrap items-center gap-x-2 font-medium text-warning">
                <span>{LOOP_GUARD_REASON_LABELS[loopGuard.reason]}</span>
                <span className="text-muted-foreground">
                  {loopGuard.tool} ({loopGuard.count}
                  {loopGuard.failures > 0
                    ? `, ${loopGuard.failures} ${loopGuard.failures === 1 ? "failure" : "failures"}`
                    : ""}
                  )
                </span>
              </div>
              {loopGuard.errorSummary?.length ? (
                <ul className="space-y-0.5 text-muted-foreground">
                  {loopGuard.errorSummary.map((line, index) => (
                    <li key={index} className="truncate" title={line}>
                      {line}
                    </li>
                  ))}
                </ul>
              ) : null}
              {loopGuard.recentCommands?.length ? (
                <div className="space-y-0.5 font-mono text-caption text-muted-foreground">
                  {loopGuard.recentCommands.map((cmd, index) => (
                    <div key={index} className="truncate" title={cmd}>
                      $ {cmd}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A tools-only message: a plain muted line between messages, not a chat bubble.
 */
export function StandaloneToolActivity({
  live,
  steps,
  stepCount,
  durationMs,
  runMeta,
  loopGuard,
}: {
  live: boolean;
  steps: readonly ToolStep[];
  stepCount: number;
  durationMs?: number;
  runMeta?: RunMeta;
  loopGuard?: LoopGuard;
}) {
  return (
    <div className="flex justify-start" dir="ltr" data-testid="tool-activity-line">
      <div className="max-w-full min-w-0 ps-1">
        <ToolActivityDisclosure
          live={live}
          stepCount={stepCount}
          durationMs={durationMs}
          runMeta={runMeta}
          loopGuard={loopGuard}
        >
          <ToolSteps
            steps={steps}
            currentIndex={live ? steps.length - 1 : undefined}
            limit={live ? LIVE_TOOL_STEP_WINDOW : undefined}
          />
        </ToolActivityDisclosure>
      </div>
    </div>
  );
}

/**
 * Live reasoning text for the current turn, collapsed by default so the chat stays calm.
 * Expanding it reveals the model's reasoning stream along the same trace rail as tool steps.
 */
export function ThinkingDisclosure({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid="thinking-activity"
      data-live={live || undefined}
      className="group"
    >
      <CollapsibleTrigger
        className={`flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-md py-0.5 pe-1.5 text-body-sm font-medium outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
          live ? "text-foreground/75" : "text-muted-foreground"
        }`}
      >
        <ChevronRight
          aria-hidden
          size={14}
          strokeWidth={1.8}
          className="transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
        <span>{live ? <Trans>Thinking…</Trans> : <Trans>Thought</Trans>}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open ? (
          <div
            className="ms-[7px] mt-0.5 max-h-64 overflow-y-auto border-s border-border ps-3 text-body-sm text-muted-foreground"
            data-testid="thinking-content"
          >
            <ChatMarkdown streaming={live}>{text}</ChatMarkdown>
          </div>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A live thinking row outside a chat bubble, matching standalone tool activity. */
export function StandaloneThinkingActivity({ text, live }: { text: string; live: boolean }) {
  return (
    <div className="flex justify-start" dir="ltr" data-testid="thinking-activity-line">
      <div className="max-w-full min-w-0 ps-1">
        <ThinkingDisclosure text={text} live={live} />
      </div>
    </div>
  );
}

const RING_LINE_HEIGHT = "1.25rem";
// off-scale: 13px pairs with the ring's fixed 1.25rem line height, which the type scale cannot express.
const RING_TEXT_SIZE = "text-[13px]";

/**
 * Live thinking and tool steps, collapsed to five lines by default. Clicking expands the
 * window to twenty lines so recent reasoning and steps are readable without filling the chat.
 */
export function ActivityRing({
  blocks,
  live,
}: {
  blocks: readonly ThreadMessage["blocks"][number][];
  live: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const lineLimit = expanded ? ACTIVITY_RING_EXPANDED_LINES : ACTIVITY_RING_LINES;
  const items = activityRingItems(blocks, live, lineLimit, !expanded);
  if (items.length === 0) return null;
  return (
    <div
      className="ms-[7px] max-w-full min-w-0 border-s border-border ps-3 transition-colors hover:border-foreground/30"
      data-testid="activity-ring"
      data-line-limit={lineLimit}
    >
      <button
        type="button"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        className={`flex w-full max-w-full cursor-pointer flex-col items-stretch rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
          expanded ? "overflow-y-auto" : "justify-end overflow-hidden"
        } ${RING_TEXT_SIZE} text-muted-foreground`}
        style={{
          maxHeight: `calc(${lineLimit} * ${RING_LINE_HEIGHT})`,
          lineHeight: RING_LINE_HEIGHT,
        }}
      >
        {items.map((item) =>
          item.kind === "thinking" ? (
            <div
              key={item.key}
              className="max-w-full shrink-0 whitespace-pre-wrap break-words text-foreground/75"
              data-testid="activity-ring-thinking"
              dir="auto"
            >
              {item.text}
            </div>
          ) : (
            <div
              key={item.key}
              className="flex h-5 shrink-0 min-w-0 items-center gap-2"
              data-testid="activity-ring-tool"
              data-current={item.current || undefined}
            >
              <span
                className={`text-label ${
                  item.current
                    ? "text-warning motion-safe:animate-[rkPulse_1.2s_ease-in-out_infinite]"
                    : "text-success"
                }`}
              >
                {item.current ? "\u25f7" : "\u2713"}
              </span>
              <span className="min-w-0 flex-1 truncate" title={item.label}>
                {item.label}
              </span>
            </div>
          ),
        )}
      </button>
    </div>
  );
}

/** A bot message whose only visible blocks are tool or thinking cards: slim lines, no bubble. */
export function ToolOnlyNarration({
  blocks,
  live,
}: {
  blocks: readonly ThreadMessage["blocks"][number][];
  live: boolean;
}) {
  if (live) {
    return (
      <div className="flex max-w-full justify-start" dir="ltr" data-testid="activity-ring-line">
        <div className="max-w-full min-w-0 ps-1">
          <ActivityRing blocks={blocks} live />
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      {blocks.map((block, i) =>
        block.kind === "steps" ? (
          <StandaloneToolActivity
            key={i}
            live={false}
            steps={block.steps}
            stepCount={toolStepCount(block.steps)}
            durationMs={block.durationMs}
            runMeta={block.runMeta}
            loopGuard={block.loopGuard}
          />
        ) : block.kind === "thinking" ? (
          <StandaloneThinkingActivity key={i} text={block.text} live={false} />
        ) : null,
      )}
    </div>
  );
}

/**
 * Live narration that has started a reply: one five-line ring for each run of thinking
 * and tools, with written text left in place between them.
 */
export function LiveNarration({
  blocks,
  renderText,
}: {
  blocks: readonly ThreadMessage["blocks"][number][];
  renderText: (
    block: Extract<ThreadMessage["blocks"][number], { kind: "text" | "progress" }>,
    index: number,
  ) => ReactNode;
}) {
  const nodes: ReactNode[] = [];
  let activity: ThreadMessage["blocks"][number][] = [];
  let activityStart = 0;
  const flush = () => {
    if (activity.length === 0) return;
    nodes.push(<ActivityRing key={`activity-${activityStart}`} blocks={activity} live />);
    activity = [];
  };
  blocks.forEach((block, index) => {
    if (block.kind === "thinking" || block.kind === "steps") {
      if (activity.length === 0) activityStart = index;
      activity.push(block);
      return;
    }
    flush();
    if (block.kind === "text" || block.kind === "progress") {
      nodes.push(<Fragment key={`text-${index}`}>{renderText(block, index)}</Fragment>);
    }
  });
  flush();
  return <>{nodes}</>;
}
