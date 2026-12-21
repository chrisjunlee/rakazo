import { describe, expect, it } from "vitest";
import {
  isDeepSeekPeakUtc,
  isVeniceEndpoint,
  resolveEffectiveModelPricing,
  resolveVeniceModelPricing,
  VENICE_PRICING_VERSION,
} from "./pi-pricing.js";

describe("isDeepSeekPeakUtc", () => {
  it("treats Mon-Fri 01:00-04:00 and 06:00-10:00 UTC as peak", () => {
    // 2026-12-21 is a Monday
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T01:00:00Z"))).toBe(true);
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T03:59:59Z"))).toBe(true);
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T06:00:00Z"))).toBe(true);
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T09:59:59Z"))).toBe(true);
  });

  it("treats the 04:00-06:00 UTC gap and outer weekday hours as off-peak", () => {
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T00:59:59Z"))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T04:00:00Z"))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T05:59:59Z"))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T10:00:00Z"))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date("2026-12-21T23:59:59Z"))).toBe(false);
  });

  it("treats weekends as off-peak even during weekday peak hours", () => {
    // 2026-12-19 is Saturday, 2026-12-20 is Sunday
    expect(isDeepSeekPeakUtc(new Date("2026-12-19T02:00:00Z"))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date("2026-12-19T07:00:00Z"))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date("2026-12-20T02:00:00Z"))).toBe(false);
    expect(isDeepSeekPeakUtc(new Date("2026-12-20T07:00:00Z"))).toBe(false);
  });
});

describe("isVeniceEndpoint & resolveVeniceModelPricing", () => {
  it("detects Venice provider and api.venice.ai baseUrl", () => {
    expect(isVeniceEndpoint("venice")).toBe(true);
    expect(isVeniceEndpoint("openai-compatible", "https://api.venice.ai/api/v1")).toBe(true);
    expect(isVeniceEndpoint("openai-compatible", "https://sub.venice.ai/v1")).toBe(true);
    expect(isVeniceEndpoint("openai-compatible", "https://api.openai.com/v1")).toBe(false);
  });

  it("resolves live Venice rates for known DeepSeek/uncensored models and ignores unknown ones", () => {
    expect(
      resolveVeniceModelPricing(
        "deepseek-v4-1-flash-uncensored",
        "openai-compatible",
        "https://api.venice.ai/api/v1",
      ),
    ).toEqual({
      input: 0.33,
      output: 1.32,
      cacheRead: 0.00825,
      cacheWrite: 0,
    });
    expect(
      resolveVeniceModelPricing(
        "unknown-venice-model",
        "openai-compatible",
        "https://api.venice.ai/api/v1",
      ),
    ).toBeUndefined();
    expect(
      resolveVeniceModelPricing(
        "deepseek-v4-1-flash-uncensored",
        "openai-compatible",
        "https://other.example.com/v1",
      ),
    ).toBeUndefined();
  });
});

describe("resolveEffectiveModelPricing", () => {
  it("applies 50% off-peak discount for deepseek-flash and deepseek-v4-pro outside peak UTC", () => {
    const flash = {
      provider: "deepseek",
      id: "deepseek-flash",
      cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
    };
    const pro = {
      provider: "deepseek",
      id: "deepseek-v4-pro",
      cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0 },
    };

    const offPeakAt = new Date("2026-12-21T05:00:00Z");
    const peakAt = new Date("2026-12-21T02:00:00Z");

    expect(resolveEffectiveModelPricing(flash, offPeakAt)).toEqual({
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
      costSource: "pi-catalog-estimate",
      pricingVersion: "pi-ai-1.3.0+deepseek-off-peak",
      recomputeFromTokens: true,
    });
    expect(resolveEffectiveModelPricing(pro, offPeakAt)).toEqual({
      cost: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0 },
      costSource: "pi-catalog-estimate",
      pricingVersion: "pi-ai-1.3.0+deepseek-off-peak",
      recomputeFromTokens: true,
    });

    expect(resolveEffectiveModelPricing(flash, peakAt)).toEqual({
      cost: flash.cost,
      costSource: "pi-catalog-estimate",
      pricingVersion: "pi-ai-1.3.0",
      recomputeFromTokens: false,
    });
  });

  it("applies Venice pricing override for Venice endpoints", () => {
    const veniceModel = {
      provider: "openai-compatible",
      id: "deepseek-v4-pro",
      baseUrl: "https://api.venice.ai/api/v1",
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };

    expect(resolveEffectiveModelPricing(veniceModel, new Date("2026-12-21T02:00:00Z"))).toEqual({
      cost: { input: 1.65, output: 3.301, cacheRead: 0.33, cacheWrite: 0 },
      costSource: "provider-pricing-override",
      pricingVersion: VENICE_PRICING_VERSION,
      recomputeFromTokens: true,
    });
  });
});
