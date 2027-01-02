import { describe, expect, it } from "vitest";
import { modelMark } from "./model-marks.js";

describe("modelMark", () => {
  it("names the maker from the id prefix, then the catalog label, then the provider", () => {
    const claude = modelMark({ provider: "anthropic" });
    expect(claude).toBeDefined();
    expect(modelMark({ provider: "router", modelId: "anthropic/claude-x" })).toBe(claude);
    expect(modelMark({ provider: "router", modelLabel: "Anthropic: Claude X" })).toBe(claude);
    expect(modelMark({ provider: "openai-codex" })).toBe(modelMark({ provider: "openai" }));
    expect(modelMark({ provider: "router", modelId: "meta-llama/llama-x" })).toBe(
      modelMark({ provider: "meta" }),
    );
    expect(modelMark({ provider: "openai-compatible", modelId: "deepseek-v4-1-flash-1017" })).toBe(
      modelMark({ provider: "deepseek" }),
    );
    expect(modelMark({ provider: "openai-compatible", modelId: "gpt-5.4" })).toBe(
      modelMark({ provider: "openai" }),
    );
    const qwen = modelMark({ provider: "qwen" });
    expect(
      modelMark({
        provider: "openai-compatible",
        modelId: "M4-qwen4-35b-a3b-heretic-v3-gsq-rco-q2-k-xl",
        modelLabel: "Qwen4-M4-Q2-XXX",
      }),
    ).toEqual({ ...qwen, uncensored: true });
    expect(modelMark({ provider: "openai-compatible", modelId: "my-org/qwen4-35b" })).toBe(qwen);
  });

  it("transforms maker marks for uncensored models without duplicating icon paths", () => {
    const qwen = modelMark({ provider: "qwen" })!;
    const deepseek = modelMark({ provider: "deepseek" })!;
    const xai = modelMark({ provider: "xai" })!;

    const qwenM4 = modelMark({
      provider: "openai-compatible",
      modelId: "M4-qwen4-35b-a3b-heretic-v3-gsq-rco-q2-k-xl",
      modelLabel: "Qwen4-M4-Q2-XXX",
    });
    const qwenM5 = modelMark({
      provider: "openai-compatible",
      modelId: "qwen4-openuncensored-q8",
      modelLabel: "Qwen4-M5-Q8-XXX",
    });
    expect(qwenM4).toEqual({ ...qwen, uncensored: true });
    expect(qwenM4?.path).toBe(qwen.path);
    expect(qwenM4).toBe(qwenM5);
    expect(qwenM4).not.toBe(qwen);

    const dsVenice = modelMark({
      provider: "openai-compatible",
      modelId: "deepseek-v4-1-flash-1017-uncensored",
      modelLabel: "dsFlash-Venice-XXX",
    });
    expect(dsVenice).toEqual({ ...deepseek, uncensored: true });
    expect(dsVenice?.path).toBe(deepseek.path);

    // -XXX display name suffix works even when the modelId has no uncensored/heretic token.
    expect(
      modelMark({
        provider: "openai-compatible",
        modelId: "qwen4-custom",
        modelLabel: "Qwen4-Custom-XXX (LiteLLM)",
      }),
    ).toBe(qwenM4);

    // Monochrome maker marks transform cleanly as well.
    const grokUncensored = modelMark({
      provider: "openai-compatible",
      modelId: "grok-4.7-uncensored",
    });
    expect(grokUncensored).toEqual({ ...xai, uncensored: true });
    expect(grokUncensored?.path).toBe(xai.path);
    expect(
      modelMark({
        provider: "openai-compatible",
        modelId: "grok-4.7",
        modelLabel: "Grok-4.7-XXX",
      }),
    ).toBe(grokUncensored);

    // Non-uncensored models keep their original mark.
    expect(
      modelMark({
        provider: "openai-compatible",
        modelId: "qwen4-oq4e-mtp",
        modelLabel: "Qwen4-M5-Q4-MTP",
      }),
    ).toBe(qwen);
    expect(
      modelMark({
        provider: "openai-compatible",
        modelId: "deepseek-direct-flash",
        modelLabel: "dsFlash-Direct",
      }),
    ).toBe(deepseek);
    expect(modelMark({ provider: "xai", modelId: "grok-4.7-censored" })).toBe(xai);
  });

  it("does not infer the maker from a custom server display name", () => {
    expect(
      modelMark({ provider: "openai-compatible", modelId: "local", modelLabel: "GPT: Chat" }),
    ).toBeUndefined();
    expect(
      modelMark({ provider: "openai-compatible", modelId: "local", modelLabel: "Qwen-Local-XXX" }),
    ).toBeUndefined();
  });

  it("has no mark for a maker it does not know", () => {
    expect(modelMark({ provider: "my-server", modelId: "local-model" })).toBeUndefined();
  });
});
