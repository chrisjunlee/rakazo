import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_RING_EXPANDED_LINES,
  activityRingItems,
  isToolOnlyNarration,
  messageHasVisibleBlocks,
  renderableMessageBlocks,
  shouldRenderToolCard,
  toolStepCount,
} from "./tool-activity-view";

const stepsBlock: MessageBlock = { kind: "steps", steps: [{ label: "Shell", count: 2 }] };
const stepsNoDuration: MessageBlock = { kind: "steps", steps: [{ label: "Shell", count: 2 }] };
const thinkingBlock: MessageBlock = { kind: "thinking", text: "Comparing the two guides." };
const textBlock: MessageBlock = { kind: "text", text: "Here you go." };
const liveActivity: MessageBlock = { kind: "progress", text: "Using shell", activity: true };
const narration: MessageBlock = { kind: "progress", text: "Let me check that." };

describe("activity ring", () => {
  it("keeps a long thinking sentence to the recent tail", () => {
    const text = Array.from({ length: 200 }, (_, index) => `w${index}`).join(" ");
    const [item] = activityRingItems([{ kind: "thinking", text }], true);
    expect(item).toMatchObject({ kind: "thinking" });
    if (item?.kind !== "thinking") return;
    expect(item.text).toContain("w199");
    expect(item.text).not.toContain("w0 ");
    expect(item.text.length).toBeLessThan(text.length);
  });

  it("rotates earlier tool steps out of a five-line window", () => {
    const steps = Array.from({ length: 8 }, (_, index) => ({
      label: `step-${index}`,
      count: 1,
    }));
    const items = activityRingItems(
      [
        { kind: "steps", steps },
        { kind: "thinking", text: "tail thought" },
      ],
      true,
    );
    expect(items.some((item) => item.kind === "tool" && item.label === "step-0")).toBe(false);
    expect(items.at(-1)).toMatchObject({ kind: "thinking", text: "tail thought" });
    expect(items.filter((item) => item.kind === "tool")).toHaveLength(5);
  });

  it("keeps up to twenty lines when expanded without an extra partial line", () => {
    const steps = Array.from({ length: 24 }, (_, index) => ({
      label: `step-${index}`,
      count: 1,
    }));
    const items = activityRingItems(
      [{ kind: "steps", steps }],
      true,
      ACTIVITY_RING_EXPANDED_LINES,
      false,
    );
    expect(items).toHaveLength(20);
    expect(items[0]).toMatchObject({ label: "step-4" });
    expect(items.at(-1)).toMatchObject({ label: "step-23", current: true });
  });

  it("marks only the latest tool current while the run is live", () => {
    const items = activityRingItems(
      [{ kind: "steps", steps: [{ label: "Shell", count: 2 }] }],
      true,
    );
    expect(items).toEqual([{ kind: "tool", label: "Shell \u00d72", current: true, key: "s-0-0" }]);
    expect(
      activityRingItems([{ kind: "steps", steps: [{ label: "Shell", count: 1 }] }], false)[0],
    ).toMatchObject({ current: false });
  });
});

describe("tool step count", () => {
  it("sums each row's count", () => {
    expect(toolStepCount([{ count: 1 }, { count: 3 }])).toBe(4);
    expect(toolStepCount([])).toBe(0);
  });
});

describe("tool card render decisions", () => {
  it("renders only steps and thinking blocks, and only when the preference is on", () => {
    expect(shouldRenderToolCard(stepsBlock, true)).toBe(true);
    expect(shouldRenderToolCard(stepsBlock, false)).toBe(false);
    expect(shouldRenderToolCard(thinkingBlock, true)).toBe(true);
    expect(shouldRenderToolCard(thinkingBlock, false)).toBe(false);
    expect(shouldRenderToolCard(textBlock, true)).toBe(false);
    expect(shouldRenderToolCard(liveActivity, true)).toBe(false);
  });

  it("keeps text order and drops hidden activity per preference", () => {
    const blocks = [textBlock, stepsBlock, liveActivity, narration];
    expect(renderableMessageBlocks(blocks, true)).toEqual([textBlock, stepsBlock, narration]);
    expect(renderableMessageBlocks(blocks, false)).toEqual([textBlock, narration]);
  });

  it("never surfaces a progress block marked as activity", () => {
    expect(messageHasVisibleBlocks([liveActivity], true)).toBe(false);
    expect(messageHasVisibleBlocks([liveActivity], false)).toBe(false);
  });

  it("keeps a steps-only message visible only when the preference is on", () => {
    expect(messageHasVisibleBlocks([stepsNoDuration], true)).toBe(true);
    expect(messageHasVisibleBlocks([stepsNoDuration], false)).toBe(false);
    expect(messageHasVisibleBlocks([textBlock], false)).toBe(true);
  });
});

describe("tool-only narration", () => {
  it("is true for a live run that has only called tools or thought, and for a steps-only message", () => {
    expect(isToolOnlyNarration([liveActivity, stepsBlock], true)).toBe(true);
    expect(isToolOnlyNarration([thinkingBlock, stepsBlock], true)).toBe(true);
    expect(isToolOnlyNarration([thinkingBlock], true)).toBe(true);
    expect(isToolOnlyNarration([stepsBlock], true)).toBe(true);
    expect(isToolOnlyNarration([stepsBlock, stepsNoDuration], true)).toBe(true);
  });

  it("is false once the bot has written something, or when tool cards are hidden", () => {
    expect(isToolOnlyNarration([stepsBlock, textBlock], true)).toBe(false);
    expect(isToolOnlyNarration([narration, liveActivity, stepsBlock], true)).toBe(false);
    expect(isToolOnlyNarration([liveActivity, stepsBlock], false)).toBe(false);
    expect(isToolOnlyNarration([liveActivity], true)).toBe(false);
  });
});

describe("a retired import checklist", () => {
  const item = { kind: "routine" as const, routineId: "routine-1", name: "morning" };
  const retired: MessageBlock[] = [
    // As Undo leaves it now, and as a marked one written before items were emptied.
    { kind: "import_setup", items: [], undone: true },
    { kind: "import_setup", items: [item], undone: true },
    { kind: "import_setup", items: [] },
  ];

  it("gives its message no row, in either tool-activity mode", () => {
    for (const block of retired) {
      for (const showToolActivity of [true, false]) {
        expect(messageHasVisibleBlocks([block], showToolActivity)).toBe(false);
        expect(renderableMessageBlocks([block], showToolActivity)).toEqual([]);
      }
    }
  });

  it("still shows a live checklist and anything beside a retired one", () => {
    const live: MessageBlock = { kind: "import_setup", items: [item] };
    expect(messageHasVisibleBlocks([live], false)).toBe(true);
    expect(renderableMessageBlocks([retired[0]!, textBlock], false)).toEqual([textBlock]);
  });
});
