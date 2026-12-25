import type { SecretStore } from "@rakazo/adapter-kit";
import { serializeModelSecret } from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminContext } from "./admin-command.js";
import {
  getModelSettings,
  mergeModelSettings,
  parseModelSettingsPatch,
  setModelSettings,
} from "./model-settings.js";

const credential = {
  id: "cred_1",
  userId: "user_1",
  provider: "openai-compatible",
  label: "Local LLM",
  secretId: "sec_1",
  supportsImages: false,
  userPreferences: [{ userId: "user_1", modelId: "qwen3" }],
};

const storedPlaintext = serializeModelSecret({
  kind: "openai_compatible",
  baseUrl: "http://127.0.0.1:8080/v1",
  apiKey: "sk-test",
  enabledModelIds: ["qwen3", "qwen3-vl"],
  models: {
    qwen3: { contextWindow: 32768, maxTokens: 4096 },
  },
});

const findCredential = vi.fn();
const findSecret = vi.fn();
const loadSecret = vi.fn();

const context = {
  prisma: {
    userModelCredential: { findFirst: findCredential },
    secret: { findFirst: findSecret },
  } as unknown as PrismaClient,
  secrets: { load: loadSecret } as unknown as SecretStore,
  apiUrl: "https://app.example.test",
  signal: new AbortController().signal,
} as AdminContext;

beforeEach(() => {
  vi.clearAllMocks();
  findCredential.mockResolvedValue(credential);
  findSecret.mockResolvedValue({ ciphertext: "cipher" });
  loadSecret.mockResolvedValue(storedPlaintext);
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

describe("mergeModelSettings", () => {
  it("merges overrides into existing model settings", () => {
    const merged = mergeModelSettings(
      { contextWindow: 32768, maxTokens: 4096 },
      parseModelSettingsPatch({ contextWindow: 65536, images: true, thinking: true, maxImages: 6 }),
      false,
    );
    expect(merged).toEqual({
      contextWindow: 65536,
      maxTokens: 4096,
      images: true,
      reasoning: true,
      maxImagesPerPrompt: 6,
    });
  });

  it("replaces existing overrides when replace is true", () => {
    const merged = mergeModelSettings(
      { contextWindow: 32768, maxTokens: 4096 },
      parseModelSettingsPatch({ images: true }),
      true,
    );
    expect(merged).toEqual({ images: true });
  });

  it("unsets keys set to null", () => {
    const merged = mergeModelSettings(
      { contextWindow: 65536, maxTokens: 4096, reasoning: true },
      parseModelSettingsPatch({ thinking: null }),
      false,
    );
    expect(merged).toEqual({ contextWindow: 65536, maxTokens: 4096 });
  });

  it("rejects maxTokens >= contextWindow", () => {
    expect(() =>
      mergeModelSettings(
        undefined,
        parseModelSettingsPatch({ contextWindow: 4096, maxTokens: 4096 }),
        false,
      ),
    ).toThrow("Invalid model settings");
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

describe("setModelSettings input validation", () => {
  it("rejects empty or invalid JSON before touching the database", async () => {
    await expect(setModelSettings(context, "cred_1", "qwen3", "   ")).rejects.toThrow(
      "Model settings JSON is required",
    );
    await expect(setModelSettings(context, "cred_1", "qwen3", "{not-json")).rejects.toThrow(
      "not valid JSON",
    );
    expect(findCredential).not.toHaveBeenCalled();
  });

  it("rejects maxTokens >= contextWindow before persisting", async () => {
    await expect(
      setModelSettings(
        context,
        "cred_1",
        "qwen3",
        JSON.stringify({ contextWindow: 4096, maxTokens: 4096 }),
      ),
    ).rejects.toThrow("Invalid model settings");
  });
});
