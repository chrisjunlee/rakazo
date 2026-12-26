import type { MessageBlock } from "@rakazo/contracts";
import { isRetiredImportSetup, isToolActivityBlock } from "@rakazo/core";

/** Number of tool calls behind a steps block: the sum of each row's count. */
export function toolStepCount(steps: readonly { count: number }[]): number {
  return steps.reduce((total, step) => total + step.count, 0);
}

/** Live thinking and tool steps share this many lines while collapsed. Older lines rotate out. */
export const ACTIVITY_RING_LINES = 5;

/** Clicking the live ring expands it to this many lines. */
export const ACTIVITY_RING_EXPANDED_LINES = 20;

/** Chars per line on a wide chat, so the kept tail still fills the ring there. */
const ACTIVITY_RING_WIDE_CHARS = 96;

type ActivityRingItem =
  | { kind: "thinking"; text: string; key: string }
  | { kind: "tool"; label: string; current: boolean; key: string };

/**
 * The tail of a live run's thinking and tool steps. A long thinking sentence is cut to
 * the recent characters so it wraps into the ring instead of staying one endless line.
 */
export function activityRingItems(
  blocks: readonly MessageBlock[],
  live: boolean,
  lineLimit = ACTIVITY_RING_LINES,
  /** Keep one extra line mounted so a clipped window can hide a partial first line. */
  includePartialLine = true,
): ActivityRingItem[] {
  const keepLines = includePartialLine ? lineLimit + 1 : lineLimit;
  const items: ActivityRingItem[] = [];
  blocks.forEach((block, blockIndex) => {
    if (block.kind === "thinking" && block.text.trim()) {
      items.push({ kind: "thinking", text: block.text, key: `t-${blockIndex}` });
    }
    if (block.kind === "steps") {
      block.steps.forEach((step, stepIndex) => {
        items.push({
          kind: "tool",
          label: step.count > 1 ? `${step.label} ×${step.count}` : step.label,
          current: false,
          key: `s-${blockIndex}-${stepIndex}`,
        });
      });
    }
  });
  if (items.length === 0) return [];

  let start = items.length;
  let lines = 0;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    const itemLines = item.kind === "tool" ? 1 : wideLineCount(item.text);
    start = index;
    lines += itemLines;
    if (lines < keepLines) continue;
    if (item.kind === "thinking" && itemLines > keepLines) {
      items[index] = {
        ...item,
        text: tailThinking(item.text, keepLines, ACTIVITY_RING_WIDE_CHARS),
      };
    }
    break;
  }

  const shown = items.slice(start);
  const last = shown[shown.length - 1];
  if (live && last?.kind === "tool") last.current = true;
  return shown;
}

function wideLineCount(text: string): number {
  if (!text.trim()) return 0;
  return text.split("\n").reduce((total, part) => {
    if (!part.trim()) return total + 1;
    return total + Math.max(1, Math.ceil(part.trim().length / ACTIVITY_RING_WIDE_CHARS));
  }, 0);
}

function tailThinking(text: string, maxLines: number, charsPerLine: number): string {
  const maxChars = maxLines * charsPerLine;
  const sliced = text.length > maxChars ? tailText(text, maxChars) : text;
  const lines = sliced.split("\n");
  return lines.length <= maxLines ? sliced : lines.slice(-maxLines).join("\n");
}

function tailText(text: string, maxChars: number): string {
  const cut = text.slice(-maxChars);
  const space = cut.search(/\s/);
  return (space === -1 ? cut : cut.slice(space + 1)).trimStart();
}

/**
 * `steps` and live `thinking` blocks become cards when the preference is on.
 * A `progress` block marked `activity: true` never renders, in either mode.
 */
export function shouldRenderToolCard(block: MessageBlock, showToolActivity: boolean): boolean {
  return showToolActivity && (block.kind === "steps" || block.kind === "thinking");
}

/** Blocks that survive into a message render. */
export function renderableMessageBlocks(
  blocks: readonly MessageBlock[],
  showToolActivity: boolean,
): MessageBlock[] {
  return blocks.filter((block) => isShown(block, showToolActivity));
}

function isShown(block: MessageBlock, showToolActivity: boolean): boolean {
  if (isRetiredImportSetup(block)) return false;
  return !isToolActivityBlock(block) || shouldRenderToolCard(block, showToolActivity);
}

/**
 * True when a bot message's only visible blocks are tool cards, such as a live run that
 * has called tools but not written anything yet. Such a message renders as slim lines
 * between messages instead of inside a chat bubble.
 */
export function isToolOnlyNarration(
  blocks: readonly MessageBlock[],
  showToolActivity: boolean,
): boolean {
  const visible = renderableMessageBlocks(blocks, showToolActivity);
  return (
    visible.length > 0 &&
    visible.every((block) => block.kind === "steps" || block.kind === "thinking")
  );
}

/** True when a message still has at least one block to show under the preference. */
export function messageHasVisibleBlocks(
  blocks: readonly MessageBlock[],
  showToolActivity: boolean,
): boolean {
  return blocks.some((block) => isShown(block, showToolActivity));
}
