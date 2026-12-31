import { runContinueJob } from "@rakazo/adapter-kit";
import { settleRunSubagents } from "@rakazo/core";
import type * as Db from "@rakazo/db";
import { appendEventInTransaction, createThreadMessageInTransaction } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { aiRecipient } from "../models/ai-consent.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { selectBuiltinToolsForRun } from "../runs/tools/run-tool-selection.js";
import { messagingTools } from "../runs/tools/run-tools-messaging.js";
import { fleetTools } from "../tools/builtin-fleet.tool-definition.js";
import {
  backgroundHelpersAllowed,
  helperToolAllowed,
  resolveHelperDepth,
  returnHelperOutcome,
  returnParentHelperOutcomeForResultWake,
  startBackgroundHelper,
} from "./background-helpers.js";
import {
  HELPER_MODEL_DECLINED,
  helperPrompt,
  SUBAGENT_DELEGATION_UNAVAILABLE,
  startedNote,
} from "./background-helpers.prompt.js";

vi.mock("@rakazo/db", async (original) => ({
  ...(await original<typeof Db>()),
  assertRunCanWriteHistory: vi.fn(async () => undefined),
  createThreadMessageInTransaction: vi.fn(async () => ({ id: "card" })),
  appendEventInTransaction: vi.fn(async () => ({ seq: 7 })),
}));

const START = {
  name: "scout",
  task: "compare the venues",
  instructions: "",
  modelProvider: "",
  modelId: "",
  executionId: "call-1",
  effectKey: "effect-1",
};

function providerIds(provider: unknown): string[] | null {
  if (typeof provider === "string") return [provider];
  if (provider && typeof provider === "object" && "in" in provider) {
    const ids = provider.in;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : null;
  }
  return null;
}

function harness(
  overrides: {
    trigger?: string;
    threadBotId?: string | null;
    providers?: string[];
    helperStatuses?: string[];
    maxParallelSubagents?: number | null;
    secretPlaintext?: string;
  } = {},
) {
  const createRun = vi.fn(async (_args: unknown) => ({ id: "helper-run" }));
  const credentials = (overrides.providers ?? []).map((provider) => ({
    id: `credential-${provider}`,
    userId: "user",
    provider,
    label: provider,
    secretId: `secret-${provider}`,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    defaultModel: null,
    thinkingLevel: null,
    userPreferences: [],
  }));
  const secrets = credentials.map((credential) => ({
    id: credential.secretId,
    ciphertext: credential.secretId,
  }));
  const tx = {
    $queryRaw: vi.fn(async () => []),
    steeringMessage: {
      findMany: vi.fn(async (_args: unknown): Promise<{ messageId: string }[]> => []),
    },
    message: {
      findMany: vi.fn(async (_args: unknown): Promise<{ id: string; blocks: unknown[] }[]> => []),
    },
    thread: { create: vi.fn(async () => ({ id: "helper-thread" })) },
    task: { create: vi.fn(async () => ({ id: "helper-task" })) },
    run: {
      findFirst: vi.fn(async () => null),
      count: vi.fn(
        async ({ where }: { where: { status: { in: string[] } } }) =>
          (overrides.helperStatuses ?? []).filter((status) => where.status.in.includes(status))
            .length,
      ),
      create: createRun,
    },
  };
  const prisma = {
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    userModelCredential: {
      findMany: vi.fn(async (args?: { where?: { provider?: unknown } }) => {
        const ids = providerIds(args?.where?.provider);
        if (!ids) return credentials;
        return credentials.filter((row) => ids.includes(row.provider));
      }),
      findFirst: vi.fn(async (args?: { where?: { provider?: unknown } }) => {
        const ids = providerIds(args?.where?.provider);
        if (!ids) return credentials[0] ?? null;
        return credentials.find((row) => ids.includes(row.provider)) ?? null;
      }),
    },
    userModelPreference: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    aiDataDecline: {
      findMany: vi.fn(async (): Promise<{ recipientKey: string }[]> => []),
    },
    secret: {
      findMany: vi.fn(async () => secrets),
      findFirst: vi.fn(async (args?: { where?: { id?: string } }) => {
        return secrets.find((secret) => secret.id === args?.where?.id) ?? null;
      }),
    },
  };
  const enqueue = vi.fn(async () => undefined);
  const ctx = {
    deps: {
      prisma,
      events: { notify: vi.fn(async () => undefined) },
      jobs: { enqueue },
      secretStore: { load: vi.fn(async () => overrides.secretPlaintext ?? "fake-api-key") },
      billingEnabled: false,
    },
    run: { id: "run-1", spaceId: "space", userId: "user", trigger: overrides.trigger ?? "user" },
    runId: "run-1",
    bot: { id: "bot", maxParallelSubagents: overrides.maxParallelSubagents },
    secrets: [],
    thread: {
      id: "chat",
      botId: overrides.threadBotId === undefined ? "bot" : overrides.threadBotId,
    },
  } as unknown as RunContext;
  return { ctx, prisma, createRun, enqueue, tx };
}

describe("starting a background helper", () => {
  it("starts one from the owner's own chat and queues its run", async () => {
    const h = harness();
    await expect(startBackgroundHelper(h.ctx, START)).resolves.toMatchObject({ ok: true });
    expect(h.createRun).toHaveBeenCalledWith({
      data: expect.objectContaining({
        threadId: "helper-thread",
        trigger: "helper",
        sourceMessageId: "card",
        status: "queued",
      }),
      select: { id: true },
    });
    expect(h.createRun.mock.calls[0]?.[0]).not.toHaveProperty("data.modelPinned");
    expect(h.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob("helper-run"));
    // It takes the chat's lock, which a snapshot read can hold for a while.
    expect(h.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 20_000,
    });
  });

  it("refuses a ninth working helper, but not while the others only wait on questions", async () => {
    const working = harness({
      helperStatuses: [
        "queued",
        "leased",
        "running",
        "waiting_takeover",
        "queued",
        "leased",
        "running",
        "waiting_takeover",
      ],
    });
    await expect(startBackgroundHelper(working.ctx, START)).resolves.toEqual({
      error: expect.stringContaining("8 subagents are already working"),
    });
    expect(working.createRun).not.toHaveBeenCalled();

    const asking = harness({ helperStatuses: Array(8).fill("waiting_input") });
    await expect(startBackgroundHelper(asking.ctx, START)).resolves.toMatchObject({ ok: true });
  });

  it.each([
    ["2", 2],
    [" 50 ", 50],
    ["", 8],
    ["0", 8],
    ["-1", 8],
    ["2.5", 8],
    ["lots", 8],
  ])("with RAKAZO_MAX_PARALLEL_SUBAGENTS=%j allows %i working helpers", async (value, limit) => {
    vi.stubEnv("RAKAZO_MAX_PARALLEL_SUBAGENTS", value);
    const full = harness({ helperStatuses: Array(limit).fill("running") });
    await expect(startBackgroundHelper(full.ctx, START)).resolves.toEqual({
      error: expect.stringContaining(`${limit} subagents are already working`),
    });
    const free = harness({ helperStatuses: Array(limit - 1).fill("running") });
    await expect(startBackgroundHelper(free.ctx, START)).resolves.toMatchObject({ ok: true });
  });

  it.each([
    { label: "null inherits global", env: "5", botOverride: null, limit: 5 },
    { label: "lower than global override", env: "8", botOverride: 2, limit: 2 },
    { label: "higher than global override", env: "3", botOverride: 10, limit: 10 },
    { label: "clamps oversized override to safe ceiling", env: "4", botOverride: 999, limit: 32 },
  ])("enforces per-bot maxParallelSubagents: $label", async ({ env, botOverride, limit }) => {
    vi.stubEnv("RAKAZO_MAX_PARALLEL_SUBAGENTS", env);
    const full = harness({
      helperStatuses: Array(limit).fill("running"),
      maxParallelSubagents: botOverride,
    });
    await expect(startBackgroundHelper(full.ctx, START)).resolves.toEqual({
      error: expect.stringContaining(`${limit} subagents are already working`),
    });
    const free = harness({
      helperStatuses: Array(limit - 1).fill("running"),
      maxParallelSubagents: botOverride,
    });
    await expect(startBackgroundHelper(free.ctx, START)).resolves.toMatchObject({ ok: true });
  });

  it("preserves the source user's attachments on the independent run", async () => {
    const h = harness();
    h.ctx.run.sourceMessageId = "user-message";
    const file = {
      kind: "file",
      artifactId: "artifact-1",
      name: "notes.txt",
      mimeType: "text/plain",
      size: 12,
    };
    h.tx.steeringMessage.findMany.mockResolvedValue([{ messageId: "steering-message" }]);
    h.tx.message.findMany.mockResolvedValue([
      { id: "user-message", blocks: [{ kind: "text", text: "Summarize this" }, file] },
    ]);
    await startBackgroundHelper(h.ctx, START);
    expect(h.tx.steeringMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId: "run-1", claimedAt: { not: null } },
        select: { messageId: true },
      }),
    );
    expect(h.tx.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          threadId: "chat",
          role: "user",
          id: { in: ["user-message", "steering-message"] },
        }),
      }),
    );
    expect(createThreadMessageInTransaction).toHaveBeenCalledWith(
      h.tx,
      expect.objectContaining({
        threadId: "helper-thread",
        runId: "helper-run",
        role: "user",
        blocks: [file],
        markUnread: false,
      }),
    );
  });

  it("shards attachments by 1-based attachmentIndices", async () => {
    const h = harness();
    h.ctx.run.sourceMessageId = "user-message";
    const img1 = { kind: "image", artifactId: "art-1", mimeType: "image/png" };
    const img2 = { kind: "image", artifactId: "art-2", mimeType: "image/png" };
    const img3 = { kind: "image", artifactId: "art-3", mimeType: "image/png" };
    h.tx.message.findMany.mockResolvedValue([
      { id: "user-message", blocks: [{ kind: "text", text: "Check all" }, img1, img2, img3] },
    ]);
    await expect(
      startBackgroundHelper(h.ctx, { ...START, attachmentIndices: [2] }),
    ).resolves.toMatchObject({ ok: true });
    expect(createThreadMessageInTransaction).toHaveBeenCalledWith(
      h.tx,
      expect.objectContaining({
        threadId: "helper-thread",
        runId: "helper-run",
        role: "user",
        blocks: [img2],
      }),
    );
  });

  it("shards attachments by attachmentIds", async () => {
    const h = harness();
    h.ctx.run.sourceMessageId = "user-message";
    const img1 = { kind: "image", artifactId: "art-1", mimeType: "image/png" };
    const img2 = { kind: "image", artifactId: "art-2", mimeType: "image/png" };
    const img3 = { kind: "image", artifactId: "art-3", mimeType: "image/png" };
    h.tx.message.findMany.mockResolvedValue([
      { id: "user-message", blocks: [{ kind: "text", text: "Check all" }, img1, img2, img3] },
    ]);
    await expect(
      startBackgroundHelper(h.ctx, { ...START, attachmentIds: ["art-3"] }),
    ).resolves.toMatchObject({ ok: true });
    expect(createThreadMessageInTransaction).toHaveBeenCalledWith(
      h.tx,
      expect.objectContaining({
        threadId: "helper-thread",
        runId: "helper-run",
        role: "user",
        blocks: [img3],
      }),
    );
  });

  it("rejects includeAttachments=false when attachment selectors are provided", async () => {
    const h = harness();
    await expect(
      startBackgroundHelper(h.ctx, {
        ...START,
        includeAttachments: false,
        attachmentIndices: [1],
      }),
    ).resolves.toEqual({
      error: expect.stringContaining("include_attachments"),
    });
    expect(h.createRun).not.toHaveBeenCalled();
  });

  it("keeps each source message's pictures on a message of its own, so the newest stays last", async () => {
    const h = harness();
    h.ctx.run.sourceMessageId = "user-message";
    const older = { kind: "image", artifactId: "older", mimeType: "image/png" };
    const newer = { kind: "image", artifactId: "newer", mimeType: "image/png" };
    h.tx.steeringMessage.findMany.mockResolvedValue([{ messageId: "steering-message" }]);
    h.tx.message.findMany.mockResolvedValue([
      { id: "user-message", blocks: [older] },
      { id: "steering-message", blocks: [newer] },
    ]);
    await startBackgroundHelper(h.ctx, START);
    const sent = vi
      .mocked(createThreadMessageInTransaction)
      .mock.calls.filter(([, input]) => input.threadId === "helper-thread")
      .map(([, input]) => input.blocks);
    expect(sent).toEqual([[older], [newer]]);
  });

  it("keeps its card running when the turn that started it ends", async () => {
    const h = harness();
    await startBackgroundHelper(h.ctx, START);
    const [, input] = vi.mocked(createThreadMessageInTransaction).mock.lastCall!;
    const [, event] = vi.mocked(appendEventInTransaction).mock.lastCall!;
    // The turn's run.completed settles that turn's helper cards on every live client.
    const card = { id: "card", runId: input.runId, blocks: input.blocks };
    expect(settleRunSubagents([card], h.ctx.runId)).toEqual([card]);
    expect(event.runId).toBeUndefined();
  });

  it.each([{ threadBotId: null }, { trigger: "messaging" }])(
    "delegates from any chat surface",
    async (overrides) => {
      const h = harness(overrides);
      await expect(startBackgroundHelper(h.ctx, START)).resolves.toMatchObject({ ok: true });
      expect(h.createRun).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            delegatedFromRunId: "run-1",
            sourceMessageId: "card",
          }),
        }),
      );
    },
  );

  it.each([
    ["a routine", { trigger: "routine" }],
    ["another bot's request", { trigger: "bot_message" }],
    ["a helper's result coming back", { trigger: "helper_result" }],
  ])("refuses to start one from %s", async (_label, overrides) => {
    const h = harness(overrides);
    await expect(startBackgroundHelper(h.ctx, START)).resolves.toEqual({
      error: expect.stringContaining("cannot delegate further"),
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("inherits a model explicitly pinned on the parent run", async () => {
    const h = harness();
    Object.assign(h.ctx.run, { modelPinned: true, modelProvider: "fixture", modelId: "pinned" });
    await startBackgroundHelper(h.ctx, START);
    expect(h.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          modelProvider: "fixture",
          modelId: "pinned",
          modelPinned: true,
        }),
      }),
    );
  });

  it("runs on the member's own connection even after its service was declined", async () => {
    const h = harness({ providers: ["opencode-go"] });
    const declined = aiRecipient({ provider: "opencode-go", use: "model" })!;
    h.prisma.aiDataDecline.findMany.mockResolvedValue([{ recipientKey: declined.key }]);
    await expect(
      startBackgroundHelper(h.ctx, {
        ...START,
        modelProvider: "opencode-go",
        modelId: "claude-haiku-5-5",
      }),
    ).resolves.not.toEqual({ error: HELPER_MODEL_DECLINED });
    expect(h.createRun).toHaveBeenCalled();
  });

  it("pins the model it was asked for, and needs both halves of it", async () => {
    const h = harness({ providers: ["opencode-go"] });
    await expect(
      startBackgroundHelper(h.ctx, {
        ...START,
        modelProvider: "opencode-go",
        modelId: "claude-haiku-5-5",
      }),
    ).resolves.toEqual({ ok: true, id: "card", name: "scout", note: startedNote("scout") });
    expect(h.createRun).toHaveBeenCalledWith({
      data: expect.objectContaining({
        modelProvider: "opencode-go",
        modelId: "claude-haiku-5-5",
        modelPinned: true,
      }),
      select: { id: true },
    });
    const half = harness();
    await expect(
      startBackgroundHelper(half.ctx, { ...START, modelProvider: "openai" }),
    ).resolves.toEqual({ error: "model_provider and model_id must both be set" });
    expect(half.prisma.$transaction).not.toHaveBeenCalled();
    expect(half.createRun).not.toHaveBeenCalled();
  });

  it("run-subagent-label-prefixed-pair starts pinned to the canonical provider and model", async () => {
    const h = harness({ providers: ["opencode-go"] });
    await expect(
      startBackgroundHelper(h.ctx, {
        ...START,
        modelProvider: "OpenCode Go",
        modelId: "opencode-go/claude-haiku-5-5",
      }),
    ).resolves.toEqual({ ok: true, id: "card", name: "scout", note: startedNote("scout") });
    expect(h.createRun).toHaveBeenCalledWith({
      data: expect.objectContaining({
        modelProvider: "opencode-go",
        modelId: "claude-haiku-5-5",
        modelPinned: true,
      }),
      select: { id: true },
    });
    expect(h.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob("helper-run"));
  });

  it("run-subagent-label-prefixed-pair trims the tool fields before pinning the canonical model", async () => {
    // The same model id is offered by two connected providers. Only the trimmed provider id
    // selects one of them.
    const h = harness({ providers: ["opencode", "opencode-go"] });
    const call = {
      name: "run_subagent",
      args: {
        name: "scout",
        task: "compare the venues",
        model_provider: "  opencode-go  ",
        model_id: "  claude-haiku-5-5  ",
      },
      executionId: "call-1",
      effectKey: "effect-1",
      finish: async (result: unknown) => result,
    } as unknown as ToolCall;
    await expect(messagingTools.run_subagent!(h.ctx, call)).resolves.toEqual({
      ok: true,
      id: "card",
      name: "scout",
      note: startedNote("scout"),
    });
    expect(h.createRun).toHaveBeenCalledWith({
      data: expect.objectContaining({
        modelProvider: "opencode-go",
        modelId: "claude-haiku-5-5",
        modelPinned: true,
      }),
      select: { id: true },
    });
  });

  it("returns an error and starts nothing when the model pair cannot be resolved", async () => {
    const h = harness({ providers: ["opencode-go"] });
    await expect(
      startBackgroundHelper(h.ctx, {
        ...START,
        modelProvider: "not-a-provider",
        modelId: "nope",
      }),
    ).resolves.toEqual({
      error: 'No model matches "nope". The user can connect a model provider in Settings.',
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.createRun).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("returns the connection error and starts nothing when resolve accepts a disconnected provider", async () => {
    const h = harness({ providers: ["opencode-go"] });
    await expect(
      startBackgroundHelper(h.ctx, { ...START, modelProvider: "openai", modelId: "gpt-x" }),
    ).resolves.toEqual({ error: "Connect that model provider first" });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.createRun).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("describes model_provider, model_id, include_attachments, and fallback_to_parent", () => {
    const tool = fleetTools.find((entry) => entry.name === "run_subagent");
    expect(tool?.description).toContain("parallel");
    expect(tool?.inputSchema).toMatchObject({
      properties: {
        model_provider: {
          description: "Provider id (e.g. opencode-go). Set together with model_id.",
        },
        model_id: {
          description: "Model id or provider/id. Set together with model_provider.",
        },
        include_attachments: { type: "boolean" },
        fallback_to_parent: { type: "boolean" },
      },
    });
  });

  it("skips loading and copying source attachments when includeAttachments is false", async () => {
    const h = harness();
    h.ctx.run.sourceMessageId = "user-message";
    h.tx.message.findMany.mockResolvedValue([
      {
        id: "user-message",
        blocks: [
          { kind: "image", artifactId: "img-1", mimeType: "image/png" },
          {
            kind: "file",
            artifactId: "file-1",
            name: "notes.txt",
            mimeType: "text/plain",
            size: 12,
          },
        ],
      },
    ]);
    const call = {
      name: "run_subagent",
      args: {
        name: "scout",
        task: "summarize without attachments",
        include_attachments: false,
      },
      executionId: "call-no-att",
      effectKey: "effect-no-att",
      finish: async (result: unknown) => result,
    } as unknown as ToolCall;
    vi.mocked(createThreadMessageInTransaction).mockClear();
    await expect(messagingTools.run_subagent!(h.ctx, call)).resolves.toEqual({
      ok: true,
      id: "card",
      name: "scout",
      note: startedNote("scout"),
    });
    expect(h.tx.steeringMessage.findMany).not.toHaveBeenCalled();
    expect(h.tx.message.findMany).not.toHaveBeenCalled();
    const helperMessages = vi
      .mocked(createThreadMessageInTransaction)
      .mock.calls.filter(([, input]) => input.threadId === "helper-thread");
    expect(helperMessages).toEqual([]);
  });

  it("skips copied images (while keeping files) for text-only models", async () => {
    const h = harness({
      providers: ["openai-compatible"],
      secretPlaintext: JSON.stringify({
        kind: "openai_compatible",
        baseUrl: "https://example.test/v1",
        models: { "text-only-model": { images: false, contextWindow: 64_000 } },
      }),
    });
    h.ctx.run.sourceMessageId = "user-message";
    const image = { kind: "image", artifactId: "img-1", mimeType: "image/png" };
    const file = {
      kind: "file",
      artifactId: "file-1",
      name: "notes.txt",
      mimeType: "text/plain",
      size: 12,
    };
    h.tx.message.findMany.mockResolvedValue([{ id: "user-message", blocks: [image, file] }]);
    vi.mocked(createThreadMessageInTransaction).mockClear();
    const result = await startBackgroundHelper(h.ctx, {
      ...START,
      modelProvider: "openai-compatible",
      modelId: "text-only-model",
    });
    expect(result).toMatchObject({ ok: true, skippedImages: true });
    const helperMessages = vi
      .mocked(createThreadMessageInTransaction)
      .mock.calls.filter(([, input]) => input.threadId === "helper-thread")
      .map(([, input]) => input.blocks);
    expect(helperMessages).toEqual([[file]]);
  });

  it("skips copied images (while keeping files) for tiny-context models", async () => {
    const h = harness({
      providers: ["openai-compatible"],
      secretPlaintext: JSON.stringify({
        kind: "openai_compatible",
        baseUrl: "https://example.test/v1",
        models: { "tiny-model": { images: true, contextWindow: 12_000 } },
      }),
    });
    h.ctx.run.sourceMessageId = "user-message";
    const image = { kind: "image", artifactId: "img-1", mimeType: "image/png" };
    const file = {
      kind: "file",
      artifactId: "file-1",
      name: "notes.txt",
      mimeType: "text/plain",
      size: 12,
    };
    h.tx.message.findMany.mockResolvedValue([{ id: "user-message", blocks: [image, file] }]);
    vi.mocked(createThreadMessageInTransaction).mockClear();
    const result = await startBackgroundHelper(h.ctx, {
      ...START,
      modelProvider: "openai-compatible",
      modelId: "tiny-model",
    });
    expect(result).toMatchObject({ ok: true, skippedImages: true });
    const helperMessages = vi
      .mocked(createThreadMessageInTransaction)
      .mock.calls.filter(([, input]) => input.threadId === "helper-thread")
      .map(([, input]) => input.blocks);
    expect(helperMessages).toEqual([[file]]);
  });

  it("returns a typed context_window_too_small error before writing when the prompt exceeds contextWindow", async () => {
    const h = harness({
      providers: ["opencode-go"],
      secretPlaintext: JSON.stringify({
        kind: "api_key",
        key: "fake-api-key",
        models: { "claude-haiku-5-5": { contextWindow: 4_096 } },
      }),
    });
    const result = await startBackgroundHelper(h.ctx, {
      ...START,
      modelProvider: "opencode-go",
      modelId: "claude-haiku-5-5",
    });
    expect(result).toMatchObject({
      code: "context_window_too_small",
      model: { provider: "opencode-go", id: "claude-haiku-5-5", contextWindow: 4_096 },
      error: expect.stringContaining("context window is too small"),
      suggestedAction: expect.stringContaining("include_attachments: false"),
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.createRun).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("returns a typed context_window_too_small error when copied attachments push the run over contextWindow", async () => {
    const h = harness({
      providers: ["opencode-go"],
      secretPlaintext: JSON.stringify({
        kind: "api_key",
        key: "fake-api-key",
        models: { "claude-haiku-5-5": { contextWindow: 16_384 } },
      }),
    });
    h.ctx.run.sourceMessageId = "user-message";
    const images = Array.from({ length: 6 }, (_, index) => ({
      kind: "image",
      artifactId: `img-${index}`,
      mimeType: "image/png",
    }));
    h.tx.message.findMany.mockResolvedValue([{ id: "user-message", blocks: images }]);
    const result = await startBackgroundHelper(h.ctx, {
      ...START,
      modelProvider: "opencode-go",
      modelId: "claude-haiku-5-5",
    });
    expect(result).toMatchObject({
      code: "context_window_too_small",
      model: { provider: "opencode-go", id: "claude-haiku-5-5", contextWindow: 16_384 },
    });
    expect(h.createRun).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("falls back to the parent model when fallbackToParent is true and the pinned model is too small", async () => {
    const h = harness({
      providers: ["opencode-go"],
      secretPlaintext: JSON.stringify({
        kind: "api_key",
        key: "fake-api-key",
        models: { "claude-haiku-5-5": { contextWindow: 4_096 } },
      }),
    });
    Object.assign(h.ctx.run, {
      modelPinned: true,
      modelProvider: "fixture",
      modelId: "parent-large",
    });
    const result = await startBackgroundHelper(h.ctx, {
      ...START,
      modelProvider: "opencode-go",
      modelId: "claude-haiku-5-5",
      fallbackToParent: true,
    });
    expect(result).toMatchObject({
      ok: true,
      fellBackToParent: true,
      requestedModel: { provider: "opencode-go", id: "claude-haiku-5-5" },
      fallbackReason: "context_window_too_small",
    });
    expect(h.createRun).toHaveBeenCalledWith({
      data: expect.objectContaining({
        modelProvider: "fixture",
        modelId: "parent-large",
        modelPinned: true,
      }),
      select: { id: true },
    });
    const createdCard = vi.mocked(createThreadMessageInTransaction).mock.calls.at(-1)?.[1]
      ?.blocks[0];
    expect(createdCard).toMatchObject({
      kind: "subagent",
      modelProvider: "fixture",
      modelId: "parent-large",
      startedAt: expect.any(String),
    });
  });

  it("returns the typed error when fallbackToParent is true and the parent model also fails preflight", async () => {
    const h = harness({
      providers: ["opencode-go"],
      secretPlaintext: JSON.stringify({
        kind: "api_key",
        key: "fake-api-key",
        models: { "claude-haiku-5-5": { contextWindow: 4_096 } },
      }),
    });
    Object.assign(h.ctx.run, {
      modelPinned: true,
      modelProvider: "opencode-go",
      modelId: "claude-haiku-5-5",
    });
    const result = await startBackgroundHelper(h.ctx, {
      ...START,
      modelProvider: "opencode-go",
      modelId: "claude-haiku-5-5",
      fallbackToParent: true,
    });
    expect(result).toMatchObject({
      code: "context_window_too_small",
      model: { provider: "opencode-go", id: "claude-haiku-5-5", contextWindow: 4_096 },
    });
    expect(h.createRun).not.toHaveBeenCalled();
  });

  it("falls back to the parent model after attachment preflight fails when fallbackToParent is true", async () => {
    const h = harness({
      providers: ["opencode-go"],
      secretPlaintext: JSON.stringify({
        kind: "api_key",
        key: "fake-api-key",
        models: { "claude-haiku-5-5": { contextWindow: 16_384 } },
      }),
    });
    h.ctx.run.sourceMessageId = "user-message";
    const images = Array.from({ length: 6 }, (_, index) => ({
      kind: "image",
      artifactId: `img-${index}`,
      mimeType: "image/png",
    }));
    h.tx.message.findMany.mockResolvedValue([{ id: "user-message", blocks: images }]);
    const result = await startBackgroundHelper(h.ctx, {
      ...START,
      modelProvider: "opencode-go",
      modelId: "claude-haiku-5-5",
      fallbackToParent: true,
    });
    expect(result).toMatchObject({
      ok: true,
      fellBackToParent: true,
      requestedModel: { provider: "opencode-go", id: "claude-haiku-5-5" },
      fallbackReason: "context_window_too_small",
    });
    expect(h.createRun.mock.calls[0]?.[0]).not.toHaveProperty("data.modelPinned");
    expect(h.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob("helper-run"));
  });
});

describe("returning a helper's outcome", () => {
  it("waits for the chat's lock with the thread-lock budget", async () => {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      run: {
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
    };
    const prisma = {
      message: { findUnique: vi.fn(async () => ({ threadId: "chat" })) },
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const run = { id: "helper-run", spaceId: "space", botId: "bot", userId: "user" };
    await returnHelperOutcome(
      { prisma, events: { notify: vi.fn() } } as never,
      { ...run, sourceMessageId: "card" },
      { status: "completed", text: "done" },
    );
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 20_000 });
  });
});

describe("passing a helper's result back in a shared space", () => {
  // The bot was made by "creator"; "member" shares the space and started the helper.
  it("persists model, startedAt, finishedAt, durationMs, and token usage on helper cards", async () => {
    const startH = harness({ providers: ["anthropic"] });
    startH.ctx.run.modelProvider = "anthropic";
    startH.ctx.run.modelId = "claude-sonnet-4";
    startH.ctx.run.modelPinned = true;
    await startBackgroundHelper(startH.ctx, START);
    const createdCard = vi.mocked(createThreadMessageInTransaction).mock.calls.at(-1)?.[1]
      ?.blocks[0];
    expect(createdCard).toMatchObject({
      kind: "subagent",
      modelProvider: "anthropic",
      modelId: "claude-sonnet-4",
      startedAt: expect.any(String),
      status: "running",
    });

    const startedAt = new Date("2026-12-26T10:00:00.000Z");
    const completedAt = new Date("2026-12-26T10:00:12.345Z");
    const h = shared({
      runStats: {
        modelProvider: "openrouter",
        modelId: "anthropic/claude-sonnet-4",
        startedAt,
        completedAt,
      },
      usageSum: {
        inputTokens: 1200,
        outputTokens: 350,
        totalTokens: 1550,
      },
    });
    await h.returned;
    const updateCall = h.tx.message.update.mock.calls.at(-1)?.[0] as {
      data: { blocks: unknown[] };
    };
    expect(updateCall.data.blocks[0]).toMatchObject({
      kind: "subagent",
      status: "completed",
      modelProvider: "openrouter",
      modelId: "anthropic/claude-sonnet-4",
      startedAt: startedAt.toISOString(),
      finishedAt: completedAt.toISOString(),
      durationMs: 12_345,
      usage: {
        inputTokens: 1200,
        outputTokens: 350,
        totalTokens: 1550,
      },
    });
  });

  function shared(
    overrides: {
      member?: boolean;
      archived?: boolean;
      attachments?: unknown[];
      runStats?: {
        modelProvider: string | null;
        modelId: string | null;
        startedAt: Date | null;
        completedAt: Date | null;
      } | null;
      usageSum?: {
        inputTokens: number | null;
        outputTokens: number | null;
        totalTokens: number | null;
      };
    } = {},
  ) {
    const createRun = vi.fn(async (_args: unknown) => ({ id: "wake" }));
    const updateMessage = vi.fn(async (_args: unknown) => ({}));
    const tx = {
      $queryRaw: vi.fn(async () => []),
      run: {
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
        create: createRun,
        findUnique: vi.fn(async () => overrides.runStats ?? null),
      },
      usageRecord: {
        aggregate: vi.fn(async () => ({
          _sum: overrides.usageSum ?? { inputTokens: null, outputTokens: null, totalTokens: null },
        })),
      },
      message: {
        findMany: vi.fn(async () =>
          overrides.attachments ? [{ id: "helper-file", blocks: overrides.attachments }] : [],
        ),
        findFirst: vi.fn(async () => ({
          id: "card",
          threadId: "chat",
          blocks: [
            { kind: "subagent", agentId: "call-1", name: "scout", task: "t", status: "running" },
          ],
        })),
        update: updateMessage,
      },
      spaceMember: {
        findUnique: vi.fn(async () => (overrides.member === false ? null : { id: "membership" })),
      },
      bot: {
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          overrides.archived ||
          (where.userId !== undefined && where.userId !== "creator") ||
          where.archivedAt !== null
            ? null
            : { id: "bot" },
        ),
      },
      steeringMessage: { updateMany: vi.fn(async () => ({ count: 0 })) },
      task: { create: vi.fn(async () => ({ id: "wake-task" })) },
    };
    const prisma = {
      message: { findUnique: vi.fn(async () => ({ threadId: "chat" })) },
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const enqueue = vi.fn(async () => undefined);
    const run = {
      id: "helper-run",
      spaceId: "space",
      botId: "bot",
      userId: "member",
      sourceMessageId: "card",
    };
    const returned = returnHelperOutcome(
      { prisma, events: { notify: vi.fn(async () => undefined) }, jobs: { enqueue } } as never,
      run,
      { status: "completed", text: "found three venues" },
    );
    return { returned, createRun, enqueue, tx };
  }

  it("returns attached files to the conversation under the result run", async () => {
    const file = {
      kind: "file",
      artifactId: "file-1",
      name: "notes.txt",
      mimeType: "text/plain",
      size: 12,
    };
    const h = shared({ attachments: [file] });
    await h.returned;
    expect(createThreadMessageInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ threadId: "chat", runId: "wake", blocks: [file] }),
    );
  });

  it("brings it back for a member who did not make the bot, as their own turn", async () => {
    const h = shared();
    await h.returned;
    expect(h.createRun).toHaveBeenCalledWith({
      data: expect.objectContaining({
        threadId: "chat",
        userId: "member",
        trigger: "helper_result",
        clientNonce: "helper-result:helper-run",
      }),
      select: { id: true },
    });
    expect(h.enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob("wake"));
  });

  it.each([
    ["the member has left the space", { member: false }],
    ["the bot is archived", { archived: true }],
  ])("only settles the card when %s", async (_label, overrides) => {
    const h = shared(overrides);
    await h.returned;
    expect(h.createRun).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });
});

describe("level-2 subagent helpers (depth capped at 2)", () => {
  it("computes helper depth and enforces delegation permissions", async () => {
    const runMap = new Map<string, { trigger: string; delegatedFromRunId: string | null }>([
      ["root", { trigger: "user", delegatedFromRunId: null }],
      ["l1", { trigger: "helper", delegatedFromRunId: "root" }],
      ["l2", { trigger: "helper", delegatedFromRunId: "l1" }],
    ]);
    const prisma = {
      run: {
        findUnique: vi.fn(
          async ({ where }: { where: { id: string } }) => runMap.get(where.id) ?? null,
        ),
      },
    };

    expect(await resolveHelperDepth(prisma as never, { trigger: "user" })).toBe(0);
    expect(
      await resolveHelperDepth(prisma as never, { trigger: "helper", delegatedFromRunId: "root" }),
    ).toBe(1);
    expect(
      await resolveHelperDepth(prisma as never, { trigger: "helper", delegatedFromRunId: "l1" }),
    ).toBe(2);
    expect(
      await resolveHelperDepth(prisma as never, { trigger: "helper", delegatedFromRunId: null }),
    ).toBe(2);

    expect(backgroundHelpersAllowed({ trigger: "helper", helperDepth: 1 })).toBe(true);
    expect(backgroundHelpersAllowed({ trigger: "helper", helperDepth: 2 })).toBe(false);
    expect(backgroundHelpersAllowed({ trigger: "helper" })).toBe(false);
    expect(backgroundHelpersAllowed({ trigger: "helper_result", helperDepth: 0 })).toBe(false);

    expect(helperToolAllowed("run_subagent", "helper", 1)).toBe(true);
    expect(helperToolAllowed("stop_subagent", "helper", 1)).toBe(true);
    expect(helperToolAllowed("run_subagent", "helper", 2)).toBe(false);
    expect(helperToolAllowed("stop_subagent", "helper", 2)).toBe(false);
  });

  it("offers delegation tools to depth-1 helpers and hides them from depth-2 helpers", () => {
    const l1Tools = selectBuiltinToolsForRun({
      trigger: "helper",
      helperDepth: 1,
      groupId: null,
      graphicalToolsAllowed: false,
      semanticMemoryEnabled: false,
      messagingChannelRun: false,
    }).map((t) => t.name);
    expect(l1Tools).toContain("run_subagent");
    expect(l1Tools).toContain("stop_subagent");

    const l2Tools = selectBuiltinToolsForRun({
      trigger: "helper",
      helperDepth: 2,
      groupId: null,
      graphicalToolsAllowed: false,
      semanticMemoryEnabled: false,
      messagingChannelRun: false,
    }).map((t) => t.name);
    expect(l2Tools).not.toContain("run_subagent");
    expect(l2Tools).not.toContain("stop_subagent");
  });

  it("allows level-1 helpers to spawn level-2 helpers and blocks depth-3 delegation", async () => {
    const runMap = new Map<string, { trigger: string; delegatedFromRunId: string | null }>([
      ["root", { trigger: "user", delegatedFromRunId: null }],
      ["l1", { trigger: "helper", delegatedFromRunId: "root" }],
      ["l2", { trigger: "helper", delegatedFromRunId: "l1" }],
    ]);
    const h = harness({ trigger: "helper" });
    Object.assign(h.ctx.run, { id: "l1", delegatedFromRunId: "root" });
    Object.assign(h.ctx, { runId: "l1" });
    (h.prisma as Record<string, unknown>).run = {
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => runMap.get(where.id) ?? null,
      ),
    };
    (h.tx.run as Record<string, unknown>).findUnique = vi.fn(
      async ({ where }: { where: { id: string } }) => runMap.get(where.id) ?? null,
    );

    await expect(startBackgroundHelper(h.ctx, START)).resolves.toMatchObject({ ok: true });
    expect(h.tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          prompt: expect.stringContaining("You cannot delegate further"),
        }),
      }),
    );

    // Depth-2 helper attempting depth-3 must be refused.
    Object.assign(h.ctx.run, { id: "l2", delegatedFromRunId: "l1" });
    Object.assign(h.ctx, { runId: "l2" });
    await expect(startBackgroundHelper(h.ctx, START)).resolves.toEqual({
      error: SUBAGENT_DELEGATION_UNAVAILABLE,
    });

    // Level-1 prompt explicitly allows optional depth-2 delegation.
    expect(
      helperPrompt({ name: "lead", task: "coordinate", instructions: "", canDelegate: true }),
    ).toContain("capped at depth 2");
  });

  it("defers settling a level-1 helper until its level-2 children and result wake finish", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => []),
      run: {
        findFirst: vi.fn(async ({ where }: { where: { delegatedFromRunId?: string } }) =>
          where.delegatedFromRunId === "l1" ? { id: "l2-still-running" } : null,
        ),
        findUnique: vi.fn(async () => ({
          threadId: "l1-thread",
          modelProvider: "openai",
          modelId: "gpt-4o",
          startedAt: new Date(0),
          completedAt: new Date(1000),
        })),
        updateMany,
      },
    };
    const prisma = {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
      message: {
        findUnique: vi.fn(async () => ({ threadId: "root-thread" })),
      },
    };
    await returnHelperOutcome(
      { prisma: prisma as never, events: { notify: vi.fn(async () => undefined) } },
      {
        id: "l1",
        spaceId: "space",
        botId: "bot",
        userId: "user",
        threadId: "l1-thread",
        sourceMessageId: "l1-card",
      },
      { status: "completed", text: "dispatched leaf helpers" },
    );
    expect(updateMany).not.toHaveBeenCalled();

    // Once the result wake completes with no remaining pending children, parent outcome returns.
    const parentLookup = vi.fn(async () => ({
      id: "l1",
      spaceId: "space",
      botId: "bot",
      userId: "user",
      threadId: "l1-thread",
      sourceMessageId: "l1-card",
    }));
    const settleTx = {
      $queryRaw: vi.fn(async () => []),
      run: {
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async () => ({
          modelProvider: "openai",
          modelId: "gpt-4o",
          startedAt: new Date(0),
          completedAt: new Date(2000),
        })),
        updateMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({ id: "root-wake" })),
      },
      message: {
        findFirst: vi.fn(async () => ({
          id: "l1-card",
          threadId: "root-thread",
          blocks: [
            {
              kind: "subagent",
              agentId: "a1",
              name: "lead",
              task: "coordinate",
              status: "running",
            },
          ],
          thread: { groupId: null, memberUserId: null, group: null },
        })),
        findMany: vi.fn(async () => []),
        update: vi.fn(async () => ({})),
      },
      usageRecord: {
        aggregate: vi.fn(async () => ({
          _sum: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        })),
      },
      spaceMember: { findUnique: vi.fn(async () => ({ id: "m1" })) },
      bot: { findFirst: vi.fn(async () => ({ id: "bot" })) },
      task: { create: vi.fn(async () => ({ id: "wake-task" })) },
      steeringMessage: { updateMany: vi.fn(async () => ({ count: 0 })) },
    };
    const settlePrisma = {
      $transaction: vi.fn(async (work: (client: typeof settleTx) => Promise<unknown>) =>
        work(settleTx),
      ),
      run: { findFirst: parentLookup },
      message: { findUnique: vi.fn(async () => ({ threadId: "root-thread" })) },
    };
    const enqueue = vi.fn(async () => undefined);
    await returnParentHelperOutcomeForResultWake(
      {
        prisma: settlePrisma as never,
        events: { notify: vi.fn(async () => undefined) },
        jobs: { enqueue } as never,
      },
      {
        id: "l1-wake",
        spaceId: "space",
        botId: "bot",
        userId: "user",
        threadId: "l1-thread",
        trigger: "helper_result",
      },
      { status: "completed", text: "final synthesized answer" },
    );
    expect(parentLookup).toHaveBeenCalledTimes(1);
    expect(settleTx.run.updateMany).toHaveBeenCalledTimes(1);
    expect(settleTx.run.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          threadId: "root-thread",
          trigger: "helper_result",
          delegatedFromRunId: "l1",
        }),
      }),
    );
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(runContinueJob("root-wake"));
  });
});
