import type { SecretStore } from "@rakazo/adapter-kit";
import { ORPCError } from "@orpc/server";
import type { PrismaClient } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminContext } from "./admin-command.js";

const mocks = vi.hoisted(() => ({
  saveConnectionModelSettings: vi.fn(),
  readModelCredential: vi.fn(),
  parseModelSecret: vi.fn(),
  connectionModelSettings: vi.fn(),
  enabledOpenAiCompatibleModelIds: vi.fn(),
  listPiCatalog: vi.fn(() => []),
  liveCatalogEntry: vi.fn(() => undefined),
  recordSecurityEvent: vi.fn(),
}));

vi.mock("../../models/model-credentials.js", () => ({
  saveConnectionModelSettings: mocks.saveConnectionModelSettings,
}));
vi.mock("@rakazo/adapters", () => ({
  connectionModelSettings: mocks.connectionModelSettings,
  enabledOpenAiCompatibleModelIds: mocks.enabledOpenAiCompatibleModelIds,
  listPiCatalog: mocks.listPiCatalog,
  liveCatalogEntry: mocks.liveCatalogEntry,
  parseModelSecret: mocks.parseModelSecret,
  readModelCredential: mocks.readModelCredential,
}));
vi.mock("@rakazo/db", () => ({
  accountPreferencesChangesScope: (userId: string) => `prefs:${userId}`,
  recordSecurityEvent: mocks.recordSecurityEvent,
  spaceChangesTopic: (scope: string) => `topic:${scope}`,
}));

const {
  getModelSettings,
  parseModelSettingsPatch,
  resetModelSettings,
  setModelSettings,
} = await import("./model-settings.js");

const credential = {
  id: "cred_1",
  userId: "user_1",
  provider: "openai-compatible",
  label: "Local LLM",
  secretId: "sec_1",
  supportsImages: false,
  userPreferences: [{ userId: "user_1", modelId: "qwen3" }],
};

const findCredential = vi.fn();
const findSecret = vi.fn();
const findSpaceMember = vi.fn();
const publish = vi.fn();

const context = {
  prisma: {
    userModelCredential: { findFirst: findCredential },
    secret: { findFirst: findSecret },
    spaceMember: { findFirst: findSpaceMember },
  } as unknown as PrismaClient,
  secrets: {} as SecretStore,
  realtime: { publish } as unknown as AdminContext["realtime"],
  apiUrl: "https://app.example.test",
  signal: new AbortController().signal,
} as AdminContext;

beforeEach(() => {
  vi.clearAllMocks();
  findCredential.mockResolvedValue(credential);
  findSecret.mockResolvedValue({ ciphertext: "cipher" });
  findSpaceMember.mockResolvedValue({ spaceId: "space_1" });
  mocks.readModelCredential.mockResolvedValue("plaintext");
  mocks.parseModelSecret.mockReturnValue({
    kind: "openai_compatible",
    baseUrl: "http://127.0.0.1:8080/v1",
    apiKey: "sk-test",
    enabledModelIds: ["qwen3", "qwen3-vl"],
    models: {
      qwen3: { contextWindow: 32768, maxTokens: 4096 },
    },
  });
  mocks.enabledOpenAiCompatibleModelIds.mockReturnValue(["qwen3", "qwen3-vl"]);
  mocks.connectionModelSettings.mockReturnValue({
    contextWindow: 32768,
    maxTokens: 4096,
  });
  mocks.saveConnectionModelSettings.mockResolvedValue(undefined);
  mocks.recordSecurityEvent.mockResolvedValue(undefined);
  publish.mockResolvedValue(undefined);
});

describe("parseModelSettingsPatch", () => {
  it("maps thinking and maxImages aliases to ModelSettingsSchema fields", () => {
    const patch = parseModelSettingsPatch({
      contextWindow: 65536,
      maxTokens: 8192,
      images: true,
      thinking: true,
      maxImages: 4,
    });
    expect(patch.set).toEqual({
      contextWindow: 65536,
      maxTokens: 8192,
      images: true,
      reasoning: true,
      maxImagesPerPrompt: 4,
    });
    expect(patch.unset.size).toBe(0);
  });

  it("tracks null fields as unsets", () => {
    const patch = parseModelSettingsPatch({ thinking: null, maxImages: null });
    expect(patch.set).toEqual({});
    expect([...patch.unset].sort()).toEqual(["maxImagesPerPrompt", "reasoning"]);
  });

  it("rejects non-objects, unknown keys, and conflicting aliases", () => {
    expect(() => parseModelSettingsPatch([])).toThrow("must be an object");
    expect(() => parseModelSettingsPatch({ nope: true })).toThrow('Unknown model setting "nope"');
    expect(() => parseModelSettingsPatch({ thinking: true, reasoning: false })).toThrow(
      "Conflicting values",
    );
  });
});

describe("getModelSettings", () => {
  it("lists all per-model overrides and enabled models when modelId is omitted", async () => {
    const result = await getModelSettings(context, "cred_1");
    expect(result.json).toEqual({
      credentialId: "cred_1",
      provider: "openai-compatible",
      label: "Local LLM",
      defaultModel: "qwen3",
      enabledModelIds: ["qwen3", "qwen3-vl"],
      models: { qwen3: { contextWindow: 32768, maxTokens: 4096 } },
    });
  });

  it("returns saved, effective, and default settings for a single model", async () => {
    const result = await getModelSettings(context, "cred_1", "qwen3");
    expect(result.json).toMatchObject({
      credentialId: "cred_1",
      modelId: "qwen3",
      saved: { contextWindow: 32768, maxTokens: 4096 },
      effective: { contextWindow: 32768, maxTokens: 4096 },
    });
  });

  it("throws AdminCommandError for missing credential", async () => {
    findCredential.mockResolvedValueOnce(null);
    await expect(getModelSettings(context, "missing")).rejects.toThrow(
      "No model connection has that id",
    );
  });
});

describe("setModelSettings", () => {
  it("merges overrides into existing model settings and writes via saveConnectionModelSettings", async () => {
    const result = await setModelSettings(
      context,
      "cred_1",
      "qwen3",
      JSON.stringify({ contextWindow: 65536, images: true, thinking: true, maxImages: 6 }),
    );
    expect(mocks.saveConnectionModelSettings).toHaveBeenCalledWith(
      { prisma: context.prisma, secrets: context.secrets },
      { userId: "user_1", spaceId: "space_1" },
      {
        credentialId: "cred_1",
        modelId: "qwen3",
        settings: {
          contextWindow: 65536,
          maxTokens: 4096,
          images: true,
          reasoning: true,
          maxImagesPerPrompt: 6,
        },
      },
    );
    expect(mocks.recordSecurityEvent).toHaveBeenCalledWith({
      type: "credential.changed",
      userId: "user_1",
      spaceId: "space_1",
      metadata: {
        procedure: "admin.models.saveModelSettings",
        kind: "model",
        credentialId: "cred_1",
        modelId: "qwen3",
        by: "operator",
      },
    });
    expect(publish).toHaveBeenCalledWith("topic:prefs:user_1", "preferences");
    expect(result.json.settings).toEqual({
      contextWindow: 65536,
      maxTokens: 4096,
      images: true,
      reasoning: true,
      maxImagesPerPrompt: 6,
    });
  });

  it("replaces existing overrides when replace is true", async () => {
    await setModelSettings(context, "cred_1", "qwen3", JSON.stringify({ images: true }), {
      replace: true,
    });
    expect(mocks.saveConnectionModelSettings).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      {
        credentialId: "cred_1",
        modelId: "qwen3",
        settings: { images: true },
      },
    );
  });

  it("converts ORPCError from saveConnectionModelSettings into AdminCommandError", async () => {
    mocks.saveConnectionModelSettings.mockRejectedValueOnce(
      new ORPCError("BAD_REQUEST", { message: "Unknown model for that connection" }),
    );
    await expect(
      setModelSettings(context, "cred_1", "unknown-model", JSON.stringify({ images: true })),
    ).rejects.toThrow("Unknown model for that connection");
  });

  it("rejects maxTokens >= contextWindow", async () => {
    await expect(
      setModelSettings(
        context,
        "cred_1",
        "qwen3",
        JSON.stringify({ contextWindow: 4096, maxTokens: 4096 }),
      ),
    ).rejects.toThrow("Invalid model settings");
    expect(mocks.saveConnectionModelSettings).not.toHaveBeenCalled();
  });
});

describe("resetModelSettings", () => {
  it("clears overrides by calling saveConnectionModelSettings with empty settings", async () => {
    const result = await resetModelSettings(context, "cred_1", "qwen3");
    expect(mocks.saveConnectionModelSettings).toHaveBeenCalledWith(
      { prisma: context.prisma, secrets: context.secrets },
      { userId: "user_1", spaceId: "space_1" },
      { credentialId: "cred_1", modelId: "qwen3", settings: {} },
    );
    expect(mocks.recordSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          procedure: "admin.models.resetModelSettings",
          credentialId: "cred_1",
          modelId: "qwen3",
        }),
      }),
    );
    expect(publish).toHaveBeenCalledWith("topic:prefs:user_1", "preferences");
    expect(result.json).toMatchObject({ credentialId: "cred_1", modelId: "qwen3", reset: true });
  });
});
