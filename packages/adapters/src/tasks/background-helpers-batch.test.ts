import { describe, expect, it, vi } from "vitest";
import { resolveHelperBatchWakeup, resolveSubagentTemplate } from "./background-helpers-batch.js";
import { batchResultPrompt, resultPrompt } from "./background-helpers.prompt.js";

describe("batchResultPrompt", () => {
  it("wraps multiple helper results in a single helper_batch_results envelope", () => {
    const prompt = batchResultPrompt("run:parent-1", [
      { name: "photo-1", status: "completed", result: "SPF 50 sunscreen" },
      { name: "photo-2", status: "failed", result: "blurry label" },
    ]);
    expect(prompt).toContain('<helper_batch_results batch_id="run:parent-1">');
    expect(prompt).toContain('<helper_result from="photo-1" status="completed">');
    expect(prompt).toContain("SPF 50 sunscreen");
    expect(prompt).toContain('<helper_result from="photo-2" status="failed">');
    expect(prompt).toContain("blurry label");
    expect(prompt).toContain("</helper_batch_results>");
  });
});

describe("resolveHelperBatchWakeup", () => {
  function mockTx(opts: {
    siblings: Array<{
      id: string;
      status: string;
      sourceMessageId: string;
      botOutcomeReturnedAt: Date | null;
      card: {
        kind: "subagent";
        agentId: string;
        name: string;
        task: string;
        status: "running" | "completed" | "failed";
        batchId: string;
        waitMode: "all" | "any" | "each";
        result?: string;
      };
    }>;
    existingWakeId?: string;
  }) {
    return {
      run: {
        findUnique: vi.fn(async () => ({ delegatedFromRunId: "parent-run" })),
        findMany: vi.fn(async () =>
          opts.siblings.map(({ id, status, sourceMessageId, botOutcomeReturnedAt }) => ({
            id,
            status,
            sourceMessageId,
            botOutcomeReturnedAt,
          })),
        ),
        findFirst: vi.fn(async () => (opts.existingWakeId ? { id: opts.existingWakeId } : null)),
      },
      message: {
        findMany: vi.fn(async () =>
          opts.siblings.map((s) => ({ id: s.sourceMessageId, blocks: [s.card] })),
        ),
      },
    };
  }

  it("holds wakeup until all siblings settle when waitMode=all", async () => {
    const first = {
      kind: "subagent" as const,
      agentId: "a1",
      name: "h1",
      task: "t1",
      status: "completed" as const,
      batchId: "b1",
      waitMode: "all" as const,
      result: "res1",
    };
    const second = {
      kind: "subagent" as const,
      agentId: "a2",
      name: "h2",
      task: "t2",
      status: "running" as const,
      batchId: "b1",
      waitMode: "all" as const,
    };
    const tx1 = mockTx({
      siblings: [
        { id: "r1", status: "completed", sourceMessageId: "c1", botOutcomeReturnedAt: new Date(), card: first },
        { id: "r2", status: "running", sourceMessageId: "c2", botOutcomeReturnedAt: null, card: second },
      ],
    });
    const out1 = await resolveHelperBatchWakeup(tx1 as never, {
      runId: "r1",
      spaceId: "sp",
      threadId: "th",
      helper: first,
      outcomeStatus: "completed",
      result: "res1",
      defaultPrompt: resultPrompt("h1", "completed", "res1"),
      defaultClientNonce: "helper-result:r1",
    });
    expect(out1.shouldWake).toBe(false);

    const tx2 = mockTx({
      siblings: [
        { id: "r1", status: "completed", sourceMessageId: "c1", botOutcomeReturnedAt: new Date(), card: first },
        { id: "r2", status: "completed", sourceMessageId: "c2", botOutcomeReturnedAt: new Date(), card: second },
      ],
    });
    const out2 = await resolveHelperBatchWakeup(tx2 as never, {
      runId: "r2",
      spaceId: "sp",
      threadId: "th",
      helper: second,
      outcomeStatus: "completed",
      result: "res2",
      defaultPrompt: resultPrompt("h2", "completed", "res2"),
      defaultClientNonce: "helper-result:r2",
    });
    expect(out2.shouldWake).toBe(true);
    expect(out2.clientNonce).toBe("helper-batch:parent-run:b1");
    expect(out2.prompt).toContain('<helper_batch_results batch_id="b1">');
    expect(out2.prompt).toContain("res1");
    expect(out2.prompt).toContain("res2");
  });

  it("wakes immediately for waitMode=any on first completion and suppresses later ones", async () => {
    const h1 = {
      kind: "subagent" as const,
      agentId: "a1",
      name: "h1",
      task: "t1",
      status: "completed" as const,
      batchId: "b2",
      waitMode: "any" as const,
    };
    const h2 = {
      kind: "subagent" as const,
      agentId: "a2",
      name: "h2",
      task: "t2",
      status: "running" as const,
      batchId: "b2",
      waitMode: "any" as const,
    };
    const firstTx = mockTx({
      siblings: [
        { id: "r1", status: "completed", sourceMessageId: "c1", botOutcomeReturnedAt: new Date(), card: h1 },
        { id: "r2", status: "running", sourceMessageId: "c2", botOutcomeReturnedAt: null, card: h2 },
      ],
    });
    const firstOut = await resolveHelperBatchWakeup(firstTx as never, {
      runId: "r1",
      spaceId: "sp",
      threadId: "th",
      helper: h1,
      outcomeStatus: "completed",
      result: "fast",
      defaultPrompt: "default",
      defaultClientNonce: "helper-result:r1",
    });
    expect(firstOut.shouldWake).toBe(true);
    expect(firstOut.clientNonce).toBe("helper-batch-any:parent-run:b2");

    const secondTx = mockTx({
      existingWakeId: "wake-1",
      siblings: [
        { id: "r1", status: "completed", sourceMessageId: "c1", botOutcomeReturnedAt: new Date(), card: h1 },
        { id: "r2", status: "completed", sourceMessageId: "c2", botOutcomeReturnedAt: new Date(), card: h2 },
      ],
    });
    const secondOut = await resolveHelperBatchWakeup(secondTx as never, {
      runId: "r2",
      spaceId: "sp",
      threadId: "th",
      helper: h2,
      outcomeStatus: "completed",
      result: "slow",
      defaultPrompt: "default",
      defaultClientNonce: "helper-result:r2",
    });
    expect(secondOut.shouldWake).toBe(false);
  });

  it("wakes immediately with default prompt for waitMode=each or single-helper batch", async () => {
    const eachHelper = {
      kind: "subagent" as const,
      agentId: "a1",
      name: "h1",
      task: "t1",
      status: "completed" as const,
      batchId: "b3",
      waitMode: "each" as const,
    };
    const out = await resolveHelperBatchWakeup({} as never, {
      runId: "r1",
      spaceId: "sp",
      threadId: "th",
      helper: eachHelper,
      outcomeStatus: "completed",
      result: "done",
      defaultPrompt: "single-prompt",
      defaultClientNonce: "helper-result:r1",
    });
    expect(out).toEqual({
      shouldWake: true,
      prompt: "single-prompt",
      clientNonce: "helper-result:r1",
    });
  });
});

describe("resolveSubagentTemplate", () => {
  function fakePrismaForSkill(name: string, content: string) {
    return {
      spaceMember: { findFirst: vi.fn(async () => ({ spaceId: "sp", organizationId: null })) },
      space: {
        findUnique: vi.fn(async () => ({ organizationId: null })),
        findFirst: vi.fn(async () => ({
          organizationId: null,
          organization: { members: [], allowPersonalPlugins: true },
        })),
      },
      agentSkill: {
        findMany: vi.fn(async () => [{ id: "sk-1", name }]),
        findFirst: vi.fn(async () => ({
          id: "sk-1",
          name,
          description: "test skill",
          source: "user",
          organizationId: null,
          content,
          files: {},
          install: null,
        })),
      },
      user: { findUnique: vi.fn(async () => ({ hiddenBuiltinSkills: [] })) },
      hiddenBuiltinSkill: { findMany: vi.fn(async () => []) },
    };
  }

  it("allows skills without subagent_template frontmatter by default", async () => {
    const prisma = fakePrismaForSkill(
      "label-scout",
      [
        "---",
        "name: label-scout",
        "description: Extract cosmetic ingredient lists",
        "read_only: true",
        "max_tool_calls: 20",
        "---",
        "Read the attached label carefully and list INCI names.",
      ].join("\n"),
    );
    const resolved = await resolveSubagentTemplate(
      prisma as never,
      { spaceId: "sp", userId: "u1" },
      "label-scout",
      "Focus on UV filters.",
    );
    expect(resolved).toMatchObject({
      templateName: "label-scout",
      readOnly: true,
      maxToolCalls: 20,
    });
    if (!("error" in resolved)) {
      expect(resolved.instructions).toContain("Read the attached label carefully");
      expect(resolved.instructions).toContain("Read-only subagent");
      expect(resolved.instructions).toContain("Focus on UV filters.");
    }
  });

  it("rejects skills that explicitly set subagent_template: false", async () => {
    const prisma = fakePrismaForSkill(
      "no-delegate",
      [
        "---",
        "name: no-delegate",
        "description: Main-thread only skill",
        "subagent_template: false",
        "---",
        "Do not run inside a subagent.",
      ].join("\n"),
    );
    const resolved = await resolveSubagentTemplate(
      prisma as never,
      { spaceId: "sp", userId: "u1" },
      "no-delegate",
      "",
    );
    expect(resolved).toEqual({
      error:
        'Skill "no-delegate" opts out of subagent templates (subagent_template: false in frontmatter).',
    });
  });
});
