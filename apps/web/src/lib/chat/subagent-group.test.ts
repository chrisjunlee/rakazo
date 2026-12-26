import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  formatSubagentModel,
  formatTokenCount,
  groupSubagentItems,
  subagentDurationMs,
  subagentTotalTokens,
  summarizeSubagentBlocks,
} from "./subagent-group";

type TestMessage = { id: string; blocks: MessageBlock[] };

const subagent = (
  agentId: string,
  overrides: Partial<Extract<MessageBlock, { kind: "subagent" }>> = {},
): TestMessage => ({
  id: `msg-${agentId}`,
  blocks: [
    {
      kind: "subagent",
      agentId,
      name: `worker-${agentId}`,
      task: `Task for ${agentId}`,
      status: "completed",
      ...overrides,
    },
  ],
});

const text = (id: string): TestMessage => ({
  id,
  blocks: [{ kind: "text", text: id }],
});

describe("groupSubagentItems", () => {
  it("leaves a single subagent message ungrouped", () => {
    const items = [
      { kind: "message" as const, message: text("a") },
      { kind: "message" as const, message: subagent("1") },
      { kind: "message" as const, message: text("b") },
    ];
    expect(groupSubagentItems(items).map((item) => item.kind)).toEqual([
      "message",
      "message",
      "message",
    ]);
  });

  it("groups consecutive runs of 2+ pure-subagent messages", () => {
    const items = [
      { kind: "message" as const, message: text("intro") },
      { kind: "message" as const, message: subagent("1") },
      { kind: "message" as const, message: subagent("2") },
      { kind: "message" as const, message: subagent("3") },
      { kind: "message" as const, message: text("outro") },
    ];
    const grouped = groupSubagentItems(items);
    expect(grouped.map((item) => item.kind)).toEqual(["message", "subagentGroup", "message"]);
    const group = grouped[1];
    expect(group?.kind).toBe("subagentGroup");
    if (group?.kind === "subagentGroup") {
      expect(group.key).toBe("subagents:msg-1");
      expect(group.messages.map((m) => m.id)).toEqual(["msg-1", "msg-2", "msg-3"]);
    }
  });

  it("breaks groups on text or mixed-block messages", () => {
    const mixed: TestMessage = {
      id: "mixed",
      blocks: [
        { kind: "text", text: "note" },
        { kind: "subagent", agentId: "x", name: "x", task: "t", status: "running" },
      ],
    };
    const items = [
      { kind: "message" as const, message: subagent("1") },
      { kind: "message" as const, message: mixed },
      { kind: "message" as const, message: subagent("2") },
    ];
    expect(groupSubagentItems(items).map((item) => item.kind)).toEqual([
      "message",
      "message",
      "message",
    ]);
  });
});

describe("subagent formatting helpers", () => {
  it("formats model labels concisely without duplicating provider prefixes", () => {
    expect(formatSubagentModel("anthropic", "claude-sonnet-4")).toBe("anthropic/claude-sonnet-4");
    expect(formatSubagentModel("openrouter", "anthropic/claude-sonnet-4")).toBe(
      "anthropic/claude-sonnet-4",
    );
    expect(formatSubagentModel(undefined, "gpt-5")).toBe("gpt-5");
    expect(formatSubagentModel("anthropic", undefined)).toBe("anthropic");
    expect(formatSubagentModel(undefined, undefined)).toBeNull();
  });

  it("computes and formats token counts", () => {
    expect(subagentTotalTokens({ inputTokens: 120, outputTokens: 80 })).toBe(200);
    expect(subagentTotalTokens({ inputTokens: 120, outputTokens: 80, totalTokens: 250 })).toBe(250);
    expect(subagentTotalTokens(undefined)).toBeNull();
    expect(formatTokenCount(450)).toBe("450");
    expect(formatTokenCount(1240)).toBe("1.2k");
    expect(formatTokenCount(15_400)).toBe("15k");
    expect(formatTokenCount(1_500_000)).toBe("1.5M");
    expect(formatTokenCount(-1)).toBeNull();
  });

  it("computes elapsed duration for running blocks and final duration for settled blocks", () => {
    const start = "2026-12-26T10:00:00.000Z";
    const end = "2026-12-26T10:00:12.500Z";
    expect(
      subagentDurationMs(
        {
          kind: "subagent",
          agentId: "1",
          name: "a",
          task: "t",
          status: "running",
          startedAt: start,
        },
        Date.parse(end),
      ),
    ).toBe(12_500);
    expect(
      subagentDurationMs(
        {
          kind: "subagent",
          agentId: "2",
          name: "b",
          task: "t",
          status: "completed",
          startedAt: start,
          finishedAt: end,
          durationMs: 9_000,
        },
        Date.parse(end) + 50_000,
      ),
    ).toBe(9_000);
  });

  it("summarizes counts, total tokens, and max duration across workers", () => {
    const summary = summarizeSubagentBlocks(
      [
        {
          kind: "subagent",
          agentId: "1",
          name: "a",
          task: "t",
          status: "running",
          startedAt: "2026-12-26T10:00:00.000Z",
          usage: { totalTokens: 1000 },
        },
        {
          kind: "subagent",
          agentId: "2",
          name: "b",
          task: "t",
          status: "completed",
          durationMs: 4200,
          usage: { inputTokens: 200, outputTokens: 300 },
        },
        {
          kind: "subagent",
          agentId: "3",
          name: "c",
          task: "t",
          status: "failed",
          result: "stopped",
        },
        {
          kind: "subagent",
          agentId: "4",
          name: "d",
          task: "t",
          status: "failed",
          result: "boom",
        },
      ],
      Date.parse("2026-12-26T10:00:08.000Z"),
    );
    expect(summary).toEqual({
      total: 4,
      running: 1,
      completed: 1,
      failed: 1,
      stopped: 1,
      totalTokens: 1500,
      durationMs: 8000,
    });
  });
});
