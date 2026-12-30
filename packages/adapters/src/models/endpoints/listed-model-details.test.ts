import { describe, expect, it } from "vitest";
import { listedModelDetails, listedModelPricing } from "./listed-model-details.js";

describe("listedModelDetails", () => {
  it("prefers a display name and ignores invalid labels without losing capabilities", () => {
    expect(listedModelDetails({ display_name: "  Fast Chat ", name: "Other" })).toEqual({
      displayName: "Fast Chat",
    });
    expect(listedModelDetails({ display_name: " ", name: "Local Chat" })).toEqual({
      displayName: "Local Chat",
    });
    expect(
      listedModelDetails({ display_name: 42, name: "x".repeat(600), max_tokens: 1000 }),
    ).toEqual({ maxTokens: 1000 });
  });

  it.each(["\ud800", "\u200b", "Local\u202eChat"])("ignores unsafe names: %j", (name) => {
    expect(listedModelDetails({ name, max_tokens: 1000 })).toEqual({ maxTokens: 1000 });
  });

  it("reads capabilities and token limits from an Anthropic-style list", () => {
    expect(
      listedModelDetails({
        id: "fixture",
        max_input_tokens: 1_000_000,
        max_tokens: 128_000,
        capabilities: { image_input: { supported: false }, thinking: { supported: true } },
      }),
    ).toEqual({ contextWindow: 1_000_000, maxTokens: 128_000, images: false, reasoning: true });
  });

  it("reads modalities and parameters from an OpenRouter-style list", () => {
    expect(
      listedModelDetails({
        id: "fixture",
        context_length: 200_000,
        top_provider: { max_completion_tokens: 64_000 },
        architecture: { input_modalities: ["text", "image"] },
        supported_parameters: ["tools"],
      }),
    ).toEqual({ contextWindow: 200_000, maxTokens: 64_000, images: true, reasoning: false });
  });

  it("keeps the context window when the output limit leaves no room for input", () => {
    expect(
      listedModelDetails({
        max_input_tokens: 8_000,
        max_tokens: 8_000,
        capabilities: { image_input: { supported: true } },
      }),
    ).toEqual({ contextWindow: 8_000, images: true });
  });

  it("reads LiteLLM model_info and prefers max_output_tokens over max_tokens", () => {
    expect(
      listedModelDetails({
        model_name: "M4-qwen4-35b-a3b-heretic-v3-gsq-rco-q2-k-xl",
        model_info: {
          display_name: "Qwen4-M4-Q2-Uncensored",
          max_input_tokens: 65_536,
          max_output_tokens: 16_384,
          max_tokens: 65_536,
          supports_vision: true,
          supports_reasoning: true,
        },
      }),
    ).toEqual({
      displayName: "Qwen4-M4-Q2-Uncensored",
      contextWindow: 65_536,
      maxTokens: 16_384,
      images: true,
      reasoning: true,
    });
  });

  it("uses display_name precedence [model.display_name, model_info.display_name, model.name] and ignores null/invalid values", () => {
    expect(
      listedModelDetails({
        display_name: "Top Level Label",
        name: "Fallback Name",
        model_info: { display_name: "Model Info Label" },
      }),
    ).toEqual({ displayName: "Top Level Label" });
    expect(
      listedModelDetails({
        name: "Fallback Name",
        model_info: { display_name: "  dsFlash-Direct  " },
      }),
    ).toEqual({ displayName: "dsFlash-Direct" });
    expect(
      listedModelDetails({
        name: "Fallback Name",
        model_info: { display_name: null },
      }),
    ).toEqual({ displayName: "Fallback Name" });
    expect(
      listedModelDetails({
        name: "Fallback Name",
        model_info: { display_name: "   " },
      }),
    ).toEqual({ displayName: "Fallback Name" });
    expect(
      listedModelDetails({
        model_info: { display_name: 123, max_output_tokens: 1000 },
      }),
    ).toEqual({ maxTokens: 1000 });
    expect(
      listedModelDetails({
        name: "Fallback Name",
        model_info: { display_name: "Bad\u202eLabel" },
      }),
    ).toEqual({ displayName: "Fallback Name" });
    expect(
      listedModelDetails({
        model_info: { display_name: "x".repeat(300), max_output_tokens: 1000 },
      }),
    ).toEqual({ maxTokens: 1000 });
  });

  it("ignores null LiteLLM model_info fields and drops equal input/output limits", () => {
    expect(
      listedModelDetails({
        model_name: "qwen-apex",
        model_info: {
          max_input_tokens: null,
          max_output_tokens: null,
          supports_vision: null,
          supports_reasoning: null,
        },
      }),
    ).toEqual({});
    expect(
      listedModelDetails({
        model_name: "grok-4.7",
        model_info: {
          max_input_tokens: 500_000,
          max_output_tokens: 500_000,
          max_tokens: 500_000,
          supports_vision: true,
          supports_reasoning: true,
        },
      }),
    ).toEqual({
      contextWindow: 500_000,
      images: true,
      reasoning: true,
    });
  });
});

describe("listedModelPricing", () => {
  it.each(["", "  ", "1e308"])("ignores invalid completion prices (%j)", (completion) => {
    expect(listedModelPricing({ pricing: { prompt: "0.000001", completion } })).toBeUndefined();
  });

  it("keeps an explicit zero completion price", () => {
    expect(listedModelPricing({ pricing: { prompt: "0.000001", completion: "0" } })).toMatchObject({
      input: 1,
      output: 0,
    });
  });

  it("ignores a tier whose unit conversion overflows", () => {
    const input = { price: { USD: 1 }, units: 1e-305 };
    const output = { price: { USD: 1 }, units: 1 };
    const providers = { example: { pricing: [{ tokens: { input, output } }] } };
    expect(listedModelPricing({ providers })).toBeUndefined();
  });
});
